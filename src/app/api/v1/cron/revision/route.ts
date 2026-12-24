import { jsonError, jsonOk } from "@/lib/api/route-utils";
import { sharedHit } from "@/lib/api/shared-rate-limit";
import { revisarConvocatorias } from "@/server/convocatorias";

export const dynamic = "force-dynamic";

/**
 * Revisión diaria (ver `crons` en vercel.json): recordatorios de cierre y
 * ampliación a otras zonas, aunque ese día no entre nadie en la aplicación.
 *
 * Es la misma revisión que ya lanza cualquier página: no recibe datos, no
 * devuelve ninguno y repetirla no duplica avisos. Si `CRON_SECRET` existe,
 * Vercel lo envía y aquí se exige; sin él, un límite compartido entre instancias
 * impide usarla para cargar la base. Agotarlo no pierde nada: quien lo agota ya
 * ha hecho correr la revisión.
 */
const MAX_POR_HORA = 12;

export async function GET(req: Request) {
  const secreto = process.env.CRON_SECRET;
  if (secreto && req.headers.get("authorization") !== `Bearer ${secreto}`) return jsonError("No autorizado", 401);
  if (!secreto && (await sharedHit("cron:revision", 3600)) > MAX_POR_HORA) return jsonError("Demasiadas peticiones", 429);
  if (!(await revisarConvocatorias(Date.now(), { diaria: true }))) return jsonError("La revisión no terminó", 500);
  return jsonOk({ ok: true });
}
