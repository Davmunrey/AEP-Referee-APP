import { canManageCompensation } from "@/lib/auth/session";
import { isSessionUser, requireApiUser } from "@/lib/api/auth";
import { jsonError, jsonOk, jsonRouteError } from "@/lib/api/route-utils";
import { parseSeasonParam } from "@/lib/season";
import { dataService } from "@/server/services";

export async function GET(request: Request) {
  const user = await requireApiUser();
  if (!isSessionUser(user)) return user;
  if (!canManageCompensation(user)) return jsonError("Sin permiso", 403);

  const season = parseSeasonParam(new URL(request.url).searchParams.get("year"));
  try {
    return jsonOk(await dataService.getCompensationHub(user, season));
  } catch (err) {
    return jsonRouteError("compensation.hub.GET", err, "No se pudo cargar el hub de compensación");
  }
}
