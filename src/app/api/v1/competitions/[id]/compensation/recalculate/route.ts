import { canManageCompensation } from "@/lib/auth/session";
import { CompensationClaimConflictError } from "@/lib/competitions/service-types";
import { isSessionUser, requireApiUser } from "@/lib/api/auth";
import { jsonError, readOrError, jsonOk, jsonRouteError } from "@/lib/api/route-utils";
import { dataService } from "@/server/services";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(_request: Request, context: RouteContext) {
  const user = await requireApiUser();
  if (!isSessionUser(user)) return user;
  if (!canManageCompensation(user)) return jsonError("Sin permiso", 403);

  const { id } = await context.params;
  const competition = await readOrError(
    "compensation.recalculate.lectura",
    "No se pudo cargar el campeonato",
    () => dataService.getCompetition(id),
  );
  if (competition instanceof Response) return competition;
  if (!competition) return jsonError("Competición no encontrada", 404);

  try {
    return jsonOk(await dataService.recalculateCompensation(id));
  } catch (err) {
    // Alguien guardó o pagó una liquidación mientras se recalculaba.
    if (err instanceof CompensationClaimConflictError) return jsonError(err.message, 409);
    return jsonRouteError("compensation.recalculate", err, "No se pudo recalcular la compensación");
  }
}
