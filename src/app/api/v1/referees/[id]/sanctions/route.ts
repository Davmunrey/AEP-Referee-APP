import { isSessionUser, requireApiUser } from "@/lib/api/auth";
import { jsonError, jsonOk, jsonRouteError, readOrError,  } from "@/lib/api/route-utils";
import { canManageSanctions, canViewSanctions } from "@/lib/permissions";
import { SANCTION_DURATION_PRESETS } from "@/lib/sanctions";
import { isIsoDate } from "@/app/api/_lib/validation";
import { todayIso } from "@/lib/business-date";
import type { SanctionDurationPreset } from "@/lib/types";
import { avisarTarimasConSancionado } from "@/server/convocatorias";
import { dataService } from "@/server/services";
import { TEXT_MAX, textTooLong } from "@/lib/api/text-limits";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(_request: Request, context: RouteContext) {
  const user = await requireApiUser();
  if (!isSessionUser(user)) return user;
  const { id } = await context.params;
  const referee = await readOrError("sanctions.GET.juez", "No se pudo cargar el juez", () =>
    dataService.getReferee(id),
  );
  if (referee instanceof Response) return referee;
  if (!referee) return jsonError("Juez no encontrado", 404);
  // El expediente solo lo lee la gestión nacional y el delegado de esa zona.
  if (!canViewSanctions(user, referee.zona)) return jsonError("Sin permiso para ver las sanciones de este juez", 403);
  // `listRefereeSanctions` lanza a propósito cuando la lectura falla: una
  // lista vacía presenta como limpio a un juez sancionado. Pero sin `try` eso
  // salía como un 500 sin cuerpo JSON.
  try {
    return jsonOk(await dataService.listRefereeSanctions(id));
  } catch (err) {
    return jsonRouteError("sanctions.GET", err, "No se pudieron cargar las sanciones");
  }
}

export async function POST(request: Request, context: RouteContext) {
  const user = await requireApiUser();
  if (!isSessionUser(user)) return user;
  const { id } = await context.params;
  const referee = await readOrError("sanctions.POST.juez", "No se pudo cargar el juez", () =>
    dataService.getReferee(id),
  );
  if (referee instanceof Response) return referee;
  if (!referee) return jsonError("Juez no encontrado", 404);
  if (!canManageSanctions(user, referee.zona)) {
    return jsonError("Sin permiso para sancionar en esta zona", 403);
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return jsonError("Cuerpo inválido", 400);
  }
  const tooLong = textTooLong(body as Record<string, unknown>, {
    motivo: { max: TEXT_MAX.motivo, label: "El motivo" },
    notas: { max: TEXT_MAX.notas, label: "Las notas" },
    fechaInicio: { max: TEXT_MAX.corto, label: "La fecha de inicio" },
    fechaFin: { max: TEXT_MAX.corto, label: "La fecha de fin" },
  });
  if (tooLong) return jsonError(tooLong, 400);
  const motivo = String((body as { motivo?: string }).motivo ?? "").trim();
  if (motivo.length < 10) {
    return jsonError("Describe el motivo (mínimo 10 caracteres)", 400);
  }
  const fechaInicio = String(
    (body as { fechaInicio?: string }).fechaInicio ?? "",
  ).slice(0, 10);
  // Valida formato y presets ANTES de castear: entradas malformadas son un
  // 400 con mensaje claro, no un 500 genérico.
  if (fechaInicio && !isIsoDate(fechaInicio)) {
    return jsonError("La fecha de inicio debe tener formato AAAA-MM-DD", 400);
  }
  const durationRaw = String((body as { duration?: string }).duration ?? "30d");
  if (!SANCTION_DURATION_PRESETS.some((p) => p.id === durationRaw)) {
    return jsonError("Duración de sanción no válida", 400);
  }
  const duration = durationRaw as SanctionDurationPreset;
  const fechaFinCustom = (body as { fechaFin?: string }).fechaFin;
  if (
    duration === "custom" &&
    !isIsoDate(fechaFinCustom)
  ) {
    return jsonError("Indica una fecha de fin válida", 400);
  }
  // `notas: {}` reventaba en `.trim()` dentro del servicio → 500; es un 400.
  const notasRaw = (body as { notas?: unknown }).notas;
  if (notasRaw != null && typeof notasRaw !== "string") {
    return jsonError("Notas no válidas", 400);
  }
  const notas = typeof notasRaw === "string" ? notasRaw : undefined;

  try {
    const sanction = await dataService.createRefereeSanction({
      refereeId: referee.id,
      refereeName: referee.nombre,
      zona: referee.zona,
      motivo,
      fechaInicio: fechaInicio || todayIso(),
      duration,
      fechaFinCustom,
      notas,
      impuestaPor: user,
    });
    // La sanción ya está guardada: si el aviso falla se registra, no se
    // contesta que no se pudo sancionar. `null` = no se pudo comprobar.
    const tarimasAfectadas = await avisarTarimasConSancionado(sanction).catch((err) => {
      console.error("[sanctions.POST.tarimas]", err);
      return null;
    });
    return jsonOk({ ...sanction, tarimasAfectadas });
  } catch (e) {
    // Errores de validación de resolveSanctionEndDate → 400 con su mensaje.
    const msg = e instanceof Error ? e.message : "";
    if (
      msg.startsWith("Indica una fecha") ||
      msg.startsWith("La fecha de fin") ||
      msg.startsWith("Duración de sanción")
    ) {
      return jsonError(msg, 400);
    }
    return jsonRouteError("sanctions.POST", e, "No se pudo crear la sanción");
  }
}
