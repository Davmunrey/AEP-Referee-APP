import { z } from "zod";
import { canManageCompensation } from "@/lib/auth/session";
import { CompensationClaimConflictError, CompensationClaimPaidError } from "@/lib/competitions/service-types";
import { isSessionUser, requireApiUser } from "@/lib/api/auth";
import { jsonError, jsonOk, jsonRouteError } from "@/lib/api/route-utils";
import { dataService } from "@/server/services";

interface RouteContext {
  params: Promise<{ id: string; refereeId: string }>;
}

// Valida enums y rangos antes de tocar el claim. Antes se casteaba `status`,
// `travelMode` y los km sin comprobar: un status arbitrario se persistía y
// rompía la máquina de estados; los km podían llegar como string/NaN.
const compensationPatchSchema = z
  .object({
    travelMode: z.enum(["km_rate", "shared_vehicle_passenger", "none"]).optional(),
    distanceKmOneWay: z.number().finite().min(0).max(5000).nullable().optional(),
    distanceKmRoundTrip: z.number().finite().min(0).max(10000).nullable().optional(),
    distanceSource: z.enum(["osm", "google_maps", "manual"]).nullable().optional(),
    // Override manual del importe de viaje: número ≥0 para fijarlo, null para retirarlo.
    travelAmountOverride: z.number().finite().min(0).max(100000).nullable().optional(),
    travelApproved: z.boolean().optional(),
    travelNotes: z.string().max(1000).nullable().optional(),
    isCompetitionManager: z.boolean().optional(),
    competitionManagerPerDay: z.boolean().optional(),
    isComputerSetup: z.boolean().optional(),
    computerSetupAmount: z.number().finite().min(0).max(100000).nullable().optional(),
    lodgingEligibleOverride: z.boolean().nullable().optional(),
    lodgingDaysOverride: z.number().finite().min(0).max(60).nullable().optional(),
    status: z.enum(["borrador", "enviado", "aprobado", "pagado", "rechazado"]).optional(),
    reviewComment: z.string().max(1000).nullable().optional(),
    // Total que se confirmó en pantalla al marcar como pagada: si ya no es ese, 409.
    expectedTotalAmount: z.number().finite().min(0).optional(),
  });

export async function PATCH(request: Request, context: RouteContext) {
  const user = await requireApiUser();
  if (!isSessionUser(user)) return user;
  if (!canManageCompensation(user)) return jsonError("Sin permiso", 403);

  const { id, refereeId } = await context.params;
  const body = await request.json().catch(() => null);
  const parsed = compensationPatchSchema.safeParse(body);
  if (!parsed.success) return jsonError("Datos de compensación inválidos", 400);

  try {
    const updated = await dataService.updateCompensationClaim(
      id,
      refereeId,
      parsed.data,
      user.nombre,
    );
    if (!updated) return jsonError("Claim no encontrado para este juez", 404);
    return jsonOk(updated);
  } catch (err) {
    // 409, no 500: la petición era válida; lo que cambió fue la fila por
    // debajo. El cliente distingue así «dato mal enviado» de «llegas tarde».
    if (err instanceof CompensationClaimConflictError) return jsonError(err.message, 409);
    // 423: la fila existe y la petición es válida, pero está bloqueada.
    if (err instanceof CompensationClaimPaidError) return jsonError(err.message, 423);
    // Guardar la liquidación sincroniza sus conceptos, y esa sincronización
    // tiene tres motivos escritos para quien lleva el dinero: no se pudieron
    // leer los conceptos, no se pudieron guardar, o quedaron conceptos que ya
    // no le corresponden. Con `jsonServerError` los tres morían en un genérico
    // y el último —el que dice «revísala antes de aprobarla»— es justo el que
    // hay que leer.
    return jsonRouteError("compensation.PATCH", err, "No se pudo guardar la compensación");
  }
}
