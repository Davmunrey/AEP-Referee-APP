import { resolveZoneCode } from "@/lib/aep-zones";
import {
  RefereeAssignedError,
  RefereeHasClaimsError,
  RefereePromotionsError,
} from "@/lib/competitions/service-types";
import { canAdminJudges, canManageJudges } from "@/lib/auth/session";
import { isSessionUser, requireApiUser } from "@/lib/api/auth";
import { assertRefereeInUserZone, stripRefereePII } from "@/lib/api/referee-scope";
import { jsonError, jsonOk, jsonRouteError, readOrError } from "@/lib/api/route-utils";
import {
  REFEREE_LEVELS,
  REFEREE_STATUSES,
  isEmail,
  isRefereeLevel,
  isRefereeStatus,
} from "@/app/api/_lib/validation";
import { geocodeAddress } from "@/lib/judge-compensation/osm-distance";
import { dataService } from "@/server/services";
import { syncJudgeLoginEmail } from "@/server/services/judge-accounts";
import type { Referee } from "@/lib/types";
import { TEXT_MAX, textTooLong } from "@/lib/api/text-limits";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(_request: Request, context: RouteContext) {
  const user = await requireApiUser();
  if (!isSessionUser(user)) return user;
  const { id } = await context.params;
  const scopeErr = await assertRefereeInUserZone(user, id);
  if (scopeErr) return scopeErr;
  const referee = await readOrError("referees.GET", "No se pudo cargar el juez", () =>
    dataService.getReferee(id),
  );
  if (referee instanceof Response) return referee;
  if (!referee) return jsonError("Juez no encontrado", 404);
  return jsonOk(stripRefereePII(referee, user));
}

export async function PATCH(request: Request, context: RouteContext) {
  const user = await requireApiUser();
  if (!isSessionUser(user)) return user;
  // El censo (crear/editar jueces) lo gestionan los roles de jueces, no el
  // financiero ni solo_ver — coherente con el POST de /referees.
  if (!canManageJudges(user)) return jsonError("Sin permiso", 403);

  const { id } = await context.params;
  const existing = await readOrError("referees.PATCH", "No se pudo cargar el juez", () =>
    dataService.getReferee(id),
  );
  if (existing instanceof Response) return existing;
  if (!existing) return jsonError("Juez no encontrado", 404);

  // delegado_zona: solo puede editar jueces de su propia zona y no puede
  // moverlos a otra zona distinta de la suya.
  if (user.role === "delegado_zona") {
    if (!user.zona) return jsonError("Tu cuenta no tiene zona asignada", 403);
    const userZone = resolveZoneCode(user.zona) ?? user.zona;
    const refZone = resolveZoneCode(existing.zona) ?? existing.zona;
    if (refZone !== userZone) {
      return jsonError("Solo puedes editar jueces de tu zona", 403);
    }
  }

  const raw = await request.json().catch(() => null);
  if (!raw || typeof raw !== "object") {
    return jsonError("Cuerpo de solicitud inválido", 400);
  }
  const tooLong = textTooLong(raw as Record<string, unknown>, {
    nombre: { max: TEXT_MAX.nombre, label: "El nombre" },
    email: { max: TEXT_MAX.email, label: "El e-mail" },
    licencia: { max: TEXT_MAX.corto, label: "La licencia" },
    localidad: { max: TEXT_MAX.nombre, label: "La localidad" },
    telefono: { max: TEXT_MAX.corto, label: "El teléfono" },
    genero: { max: TEXT_MAX.corto, label: "El género" },
    antiguedad: { max: TEXT_MAX.corto, label: "La antigüedad" },
    notas: { max: TEXT_MAX.notas, label: "Las notas" },
    domicilio: { max: TEXT_MAX.direccion, label: "El domicilio" },
    ultimo: { max: TEXT_MAX.nombre, label: "El último campeonato" },
    ultimoFecha: { max: TEXT_MAX.corto, label: "La fecha del último campeonato" },
    zona: { max: TEXT_MAX.corto, label: "La zona" },
  });
  if (tooLong) return jsonError(tooLong, 400);
  // Lista blanca de campos editables — nunca `id` ni `iniciales` (derivado).
  const patch: Partial<Referee> = {};
  if (typeof raw.nombre === "string") {
    patch.nombre = raw.nombre.trim().replace(/\s+/g, " ");
    if (!patch.nombre) return jsonError("El nombre es obligatorio", 400);
  }
  if (typeof raw.zona === "string") {
    // Igual que al crear: se guarda el código canónico, y una zona que no
    // existe es un 400 y no un juez invisible (o un 500 por la clave ajena).
    const zonaCanonica = resolveZoneCode(raw.zona);
    if (!zonaCanonica) return jsonError("Zona no válida", 400);
    patch.zona = zonaCanonica;
  }
  if (typeof raw.nivel === "string") {
    if (!isRefereeLevel(raw.nivel)) {
      return jsonError(
        `Nivel no válido. Valores permitidos: ${REFEREE_LEVELS.join(", ")}`,
        400,
      );
    }
    patch.nivel = raw.nivel;
  }
  if (typeof raw.estado === "string") {
    if (raw.estado === "Sancionado") {
      return jsonError(
        "Para sancionar usa el panel «Sanciones» en la ficha del juez",
        400,
      );
    }
    if (!isRefereeStatus(raw.estado)) {
      return jsonError(
        `Estado no válido. Valores permitidos: ${REFEREE_STATUSES.join(", ")}`,
        400,
      );
    }
    patch.estado = raw.estado;
  }
  if (typeof raw.eventos === "number") patch.eventos = raw.eventos;
  if (typeof raw.ultimo === "string") patch.ultimo = raw.ultimo;
  if (typeof raw.disp === "boolean") patch.disp = raw.disp;
  if (typeof raw.email === "string") {
    patch.email = raw.email.trim();
    // Solo al cambiarlo: una ficha importada con un e-mail mal escrito tiene
    // que poder guardar sus otros campos.
    if (patch.email && patch.email !== existing.email?.trim() && !isEmail(patch.email)) {
      return jsonError("El e-mail no es válido", 400);
    }
  }
  if (typeof raw.licencia === "string") patch.licencia = raw.licencia;
  if (typeof raw.localidad === "string") patch.localidad = raw.localidad;
  if (typeof raw.telefono === "string") patch.telefono = raw.telefono;
  if (typeof raw.genero === "string") patch.genero = raw.genero;
  if (typeof raw.antiguedad === "string") patch.antiguedad = raw.antiguedad;
  if (typeof raw.notas === "string") patch.notas = raw.notas;
  if (typeof raw.ultimoFecha === "string") patch.ultimoFecha = raw.ultimoFecha;
  if (typeof raw.domicilio === "string") {
    const trimmed = raw.domicilio.trim();
    patch.domicilio = trimmed;
    if (trimmed) {
      if (
        typeof raw.domicilioLat === "number" &&
        typeof raw.domicilioLng === "number" &&
        Number.isFinite(raw.domicilioLat) &&
        Number.isFinite(raw.domicilioLng)
      ) {
        patch.domicilioLat = raw.domicilioLat;
        patch.domicilioLng = raw.domicilioLng;
      } else {
        try {
          const geo = await geocodeAddress(trimmed);
          patch.domicilioLat = geo.lat;
          patch.domicilioLng = geo.lng;
        } catch {
          return jsonError("No se pudo geocodificar el domicilio. Revisa la dirección o elige una sugerencia de la lista.", 422);
        }
      }
    }
  }

  if (user.role === "delegado_zona" && typeof patch.zona === "string") {
    const userZone = resolveZoneCode(user.zona) ?? user.zona;
    const targetZone = resolveZoneCode(patch.zona) ?? patch.zona;
    if (targetZone !== userZone) {
      return jsonError("No puedes mover jueces a otra zona", 403);
    }
  }

  // Una sanción activa no se puede levantar con este PATCH (ponerlo Activo o
  // disponible): hay que revocarla desde el panel de sanciones.
  if (patch.estado === "Activo" || patch.disp === true) {
    const activeSanction = await readOrError(
      "referees.PATCH.sancion",
      "No se pudo comprobar si el juez tiene una sanción activa",
      () => dataService.getActiveSanction(id),
    );
    if (activeSanction instanceof Response) return activeSanction;
    if (activeSanction) {
      return jsonError(
        "El juez tiene una sanción activa. Revócala desde el panel «Sanciones» para reactivarlo",
        409,
      );
    }
  }

  // El juez se cargó al principio de la ruta: si esto no devuelve nada, lo que
  // ha pasado es que no se pudo guardar, no que haya desaparecido.
  const updated = await readOrError("referees.PATCH.guardar", "No se pudo guardar la ficha del juez", () =>
    dataService.updateReferee(id, patch),
  );
  if (updated instanceof Response) return updated;
  if (!updated) return jsonError("Juez no encontrado", 404);
  // Con cuenta en el portal, su acceso sigue al e-mail de la ficha. Si no se
  // puede igualar se registra: la ficha ya quedó guardada.
  if (patch.email !== undefined && updated.userId && patch.email !== existing.email) {
    await syncJudgeLoginEmail(updated).catch((err) => console.error("[referees.PATCH.email-portal]", err));
  }
  return jsonOk(updated);
}

export async function DELETE(_request: Request, context: RouteContext) {
  const user = await requireApiUser();
  if (!isSessionUser(user)) return user;
  // `canAdminJudges` es exactamente este predicado, y su documentación dice
  // «Eliminar jueces, exámenes o informes»: reescribirlo a mano deja dos
  // sitios donde cambiar el mismo permiso.
  if (!canAdminJudges(user)) return jsonError("Sin permiso", 403);

  const { id } = await context.params;
  let ok: boolean;
  try {
    ok = await dataService.deleteReferee(id);
  } catch (err) {
    if (err instanceof RefereeHasClaimsError) return jsonError(err.message, 409);
    if (err instanceof RefereeAssignedError) return jsonError(err.message, 409);
    if (err instanceof RefereePromotionsError) return jsonError(err.message, 409);
    // `throw err` volvía a dejar escapar la excepción: el `catch` existía, pero
    // solo para los dos casos de negocio, y lo demás salía como un 500 sin
    // cuerpo JSON —«Server error (500)» en el navegador—.
    return jsonRouteError("referees.DELETE", err, "No se pudo eliminar el juez");
  }
  if (!ok) return jsonError("Juez no encontrado", 404);
  return jsonOk({ deleted: true });
}
