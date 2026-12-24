import { revalidatePath } from "next/cache";
import { resolveZoneCode } from "@/lib/aep-zones";
import { canManageCompensation, canManageCompetitions } from "@/lib/auth/session";
import { isSessionUser, requireApiUser } from "@/lib/api/auth";
import { assertCompetitionInUserZone } from "@/lib/api/referee-scope";
import { jsonError, readOrError, jsonOk, jsonRouteError } from "@/lib/api/route-utils";
import { validateCompetitionFields } from "@/app/api/_lib/validation";
import { geocodeAddress } from "@/lib/judge-compensation/osm-distance";
import type { CompensationClubContact } from "@/lib/judge-compensation/types";
import { normalizeClubEmails } from "@/lib/organizer-clubs";
import { CompetitionHasClaimsError } from "@/lib/competitions/service-types";
import { afterResponse } from "@/lib/after-response";
import { isRosterLockedByApproval, isRosterPendingApproval } from "@/lib/roster-coverage";
import { juecesYaDesignados, notificarCambioDeCampeonato, notificarCampeonatoEliminado } from "@/server/convocatorias";
import { dataService } from "@/server/services";
import type { Competition, EventType } from "@/lib/types";
import { TEXT_MAX, textTooLong } from "@/lib/api/text-limits";

/**
 * `getCompetition` ya no se traga el error de lectura: es la lectura más usada
 * de la aplicación y devolver «no encontrada» ante un corte hacía que el
 * campeonato dejara de existir para todo el mundo a la vez.
 */
const MSG_CARGA = "No se pudo cargar el campeonato";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(_request: Request, context: RouteContext) {
  const user = await requireApiUser();
  if (!isSessionUser(user)) return user;
  const { id } = await context.params;
  const scopeError = await assertCompetitionInUserZone(user, id);
  if (scopeError) return scopeError;
  const competition = await readOrError("competitions.GET", MSG_CARGA, () =>
    dataService.getCompetition(id),
  );
  if (competition instanceof Response) return competition;
  if (!competition) return jsonError("Competición no encontrada", 404);
  return jsonOk(competition);
}

export async function PATCH(request: Request, context: RouteContext) {
  const user = await requireApiUser();
  if (!isSessionUser(user)) return user;

  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return jsonError("Cuerpo de solicitud inválido", 400);
  }
  const tooLong = textTooLong(body as Record<string, unknown>, {
    nombre: { max: TEXT_MAX.nombre, label: "El nombre" },
    sede: { max: TEXT_MAX.nombre, label: "La sede" },
    sedeDireccion: { max: TEXT_MAX.direccion, label: "La dirección de la sede" },
    zona: { max: TEXT_MAX.corto, label: "La zona" },
    tipo: { max: TEXT_MAX.corto, label: "El tipo" },
    fecha: { max: TEXT_MAX.corto, label: "La fecha" },
    fechaFin: { max: TEXT_MAX.corto, label: "La fecha de fin" },
    compensationClubName: { max: TEXT_MAX.nombre, label: "El club organizador" },
    compensationClubEmail: { max: TEXT_MAX.motivo, label: "Los e-mails del club" },
  });
  if (tooLong) return jsonError(tooLong, 400);
  if (Array.isArray(body.compensationClubs) && body.compensationClubs.length > TEXT_MAX.lista) {
    return jsonError(`Como máximo ${TEXT_MAX.lista} clubes organizadores`, 400);
  }

  const competition = await readOrError("competitions.PATCH", MSG_CARGA, () =>
    dataService.getCompetition(id),
  );
  if (competition instanceof Response) return competition;
  if (!competition) return jsonError("Competición no encontrada", 404);

  // Dos permisos distintos sobre el mismo recurso:
  //  - canManage: editar los campos base del campeonato (tarima). Excluye a
  //    `responsable_financiero_jueces` y aplica scoping de zona a delegado_zona.
  //  - canComp:   editar solo los campos de compensación económica.
  const canManage = canManageCompetitions(user, competition.zona);
  const canComp = canManageCompensation(user);
  if (!canManage && !canComp) return jsonError("Sin permiso", 403);

  // Lista blanca: solo campos editables del campeonato. Nunca `aprobacion`,
  // `estado`, `confirmados` ni `template` (los gestiona el flujo de roster/aprobación).
  const patch: Partial<Competition> = {};
  if (canManage) {
    // Un delegado de zona no puede reasignar la competición a otra zona.
    if (user.role === "delegado_zona") {
      const userZone = resolveZoneCode(user.zona ?? "") ?? user.zona;
      if (
        body.zona !== undefined &&
        (resolveZoneCode(String(body.zona)) ?? body.zona) !== userZone
      ) {
        return jsonError("No puedes mover competiciones a otra zona", 403);
      }
    }
    if (typeof body.nombre === "string") patch.nombre = body.nombre.trim();
    if (typeof body.tipo === "string") patch.tipo = body.tipo as EventType;
    if (typeof body.fecha === "string") patch.fecha = body.fecha;
    if (typeof body.fechaFin === "string") patch.fechaFin = body.fechaFin;
    if (typeof body.sede === "string") patch.sede = body.sede.trim();
    if (typeof body.zona === "string") {
      // Una zona no reconocida se normalizaba a null en el servicio y la
      // competición desaparecía para todos los delegados de zona.
      if (body.zona && !resolveZoneCode(body.zona)) return jsonError("Zona no válida", 400);
      patch.zona = body.zona;
    }
    if (typeof body.sesiones === "number") patch.sesiones = Math.round(body.sesiones);
    if (typeof body.requeridos === "number") patch.requeridos = Math.round(body.requeridos);

    // Mismas comprobaciones que el POST de /competitions, aplicadas a los
    // campos presentes en el body. El cruce fecha/fechaFin usa los valores
    // actuales de la competición como base cuando solo se envía uno.
    const validationError = validateCompetitionFields(
      {
        nombre: patch.nombre,
        sede: patch.sede,
        tipo: patch.tipo,
        fecha: patch.fecha,
        fechaFin: patch.fechaFin,
        sesiones: patch.sesiones,
        requeridos: patch.requeridos,
      },
      { fecha: competition.fecha, fechaFin: competition.fechaFin },
    );
    if (validationError) return jsonError(validationError, 400);

    // El tipo decide los niveles mínimos y la zona quién propone: es lo que se
    // revisó al aprobar. Cambiarlos sin reabrir la tarima dejaba un acta
    // aprobada para otro campeonato.
    const cambiaTipo = patch.tipo !== undefined && patch.tipo !== competition.tipo;
    const cambiaZona =
      patch.zona !== undefined &&
      (resolveZoneCode(patch.zona) ?? patch.zona) !== (resolveZoneCode(competition.zona ?? "") ?? competition.zona ?? "");
    if (
      (cambiaTipo || cambiaZona) &&
      (isRosterLockedByApproval(competition.aprobacion) || isRosterPendingApproval(competition.aprobacion))
    ) {
      return jsonError(
        `Para cambiar ${cambiaTipo ? "el tipo" : "la zona"}, reabre antes la tarima desde el campeonato: está aprobada o pendiente de revisión.`,
        409,
      );
    }
  }

  if (canComp) {
    if (
      body.compensationOrganizer === "club" ||
      body.compensationOrganizer === "aep" ||
      body.compensationOrganizer === "custom"
    ) {
      patch.compensationOrganizer = body.compensationOrganizer;
    }
    if (typeof body.compensationClubName === "string") {
      patch.compensationClubName = body.compensationClubName;
    }
    if (typeof body.compensationClubEmail === "string") {
      patch.compensationClubEmail = body.compensationClubEmail;
    }
    if (typeof body.compensationVolunteer === "boolean") {
      patch.compensationVolunteer = body.compensationVolunteer;
    }
    if (Array.isArray(body.compensationClubs)) {
      patch.compensationClubs = body.compensationClubs
        .map((item: unknown) => {
          if (!item || typeof item !== "object") return null;
          const rec = item as Record<string, unknown>;
          const name = typeof rec.name === "string" ? rec.name.trim() : "";
          const emails =
            typeof rec.emails === "string"
              ? normalizeClubEmails(rec.emails)
              : Array.isArray(rec.emails)
                ? rec.emails.map((e) => String(e).trim()).filter((e) => e.includes("@"))
                : [];
          if (!name) return null;
          return { name, emails } satisfies CompensationClubContact;
        })
        .filter(Boolean) as CompensationClubContact[];
    }
    if (typeof body.sedeDireccion === "string") {
      patch.sedeDireccion = body.sedeDireccion;
      const trimmed = body.sedeDireccion.trim();
      if (!trimmed) {
        patch.sedeLat = undefined;
        patch.sedeLng = undefined;
      } else if (
        typeof body.sedeLat === "number" &&
        typeof body.sedeLng === "number" &&
        Number.isFinite(body.sedeLat) &&
        Number.isFinite(body.sedeLng)
      ) {
        patch.sedeLat = body.sedeLat;
        patch.sedeLng = body.sedeLng;
      } else {
        try {
          const geo = await geocodeAddress(trimmed);
          patch.sedeLat = geo.lat;
          patch.sedeLng = geo.lng;
        } catch {
          return jsonError("No se pudo geocodificar la sede. Revisa la dirección o elige una sugerencia de la lista.", 422);
        }
      }
    }
    if (body.ambito === "epf" || body.ambito === "ipf" || body.ambito === null) {
      patch.ambito = body.ambito ?? undefined;
    }
  }

  // Copia: el almacén en memoria modifica el mismo objeto al guardar.
  const antes = { ...competition };
  // Ídem: la competición se cargó al principio; aquí un vacío es un fallo al
  // guardar, no una ausencia.
  const updated = await readOrError("competitions.PATCH.guardar", "No se pudo guardar el campeonato", () =>
    dataService.updateCompetition(id, patch),
  );
  if (updated instanceof Response) return updated;
  if (!updated) return jsonError("Competición no encontrada", 404);
  if (patch.fecha !== undefined || patch.fechaFin !== undefined || patch.sede !== undefined) {
    afterResponse(() => notificarCambioDeCampeonato(user, antes, updated));
  }
  return jsonOk(updated);
}

export async function DELETE(_request: Request, context: RouteContext) {
  const user = await requireApiUser();
  if (!isSessionUser(user)) return user;

  const { id } = await context.params;
  const competition = await readOrError("competitions.DELETE", MSG_CARGA, () =>
    dataService.getCompetition(id),
  );
  if (competition instanceof Response) return competition;
  if (!competition) return jsonError("Competición no encontrada", 404);
  // Solo quien puede gestionar la tarima de esa zona puede eliminarla; excluye
  // a `responsable_financiero_jueces` y normaliza la zona para delegado_zona.
  if (!canManageCompetitions(user, competition.zona))
    return jsonError("Sin permiso", 403);

  // Los designados se leen antes de borrar: después ya no hay a quién avisar.
  const designados = await readOrError("competitions.DELETE.tarima", MSG_CARGA, () =>
    juecesYaDesignados(competition),
  );
  if (designados instanceof Response) return designados;

  let ok: boolean;
  try {
    ok = await dataService.deleteCompetition(id);
  } catch (err) {
    // 409: no es un fallo del servidor, es que hay dinero liquidado colgando.
    if (err instanceof CompetitionHasClaimsError) return jsonError(err.message, 409);
    return jsonRouteError("competitions.DELETE", err, "No se pudo eliminar el campeonato");
  }
  if (!ok) return jsonError("No se pudo eliminar el campeonato en la base de datos", 500);
  afterResponse(() => notificarCampeonatoEliminado(competition, designados));
  revalidatePath("/competitions");
  revalidatePath("/");
  revalidatePath(`/competitions/${id}`);
  return jsonOk({ deleted: true });
}
