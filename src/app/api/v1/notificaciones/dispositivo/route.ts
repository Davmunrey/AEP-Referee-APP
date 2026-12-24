import { z } from "zod";
import { allowAction } from "@/lib/api/action-rate-limit";
import { isSessionUser, requireAnyUser } from "@/lib/api/auth";
import { jsonError, jsonOk, jsonRouteError, readOrError } from "@/lib/api/route-utils";
import { esEndpointDePush } from "@/lib/push-endpoint";
import { clavePublica, guardarDispositivo, quitarDispositivo } from "@/server/push";

/** Clave pública con la que el navegador se suscribe. */
export async function GET() {
  const user = await requireAnyUser();
  if (!isSessionUser(user)) return user;
  const clave = await readOrError("notificaciones.dispositivo.GET", "Los avisos en el móvil no están disponibles", clavePublica);
  if (clave instanceof Response) return clave;
  return jsonOk({ clave });
}

const bodySchema = z.object({ endpoint: z.string().refine(esEndpointDePush) });

/** Activa o desactiva los avisos en el dispositivo de quien llama (self-service). */
async function cambiar(req: Request, accion: typeof guardarDispositivo) {
  const user = await requireAnyUser();
  if (!isSessionUser(user)) return user;
  if (!allowAction(`notificaciones:dispositivo:${user.id}`, 60, 10 * 60_000)) {
    return jsonError("Demasiadas peticiones seguidas. Espera un momento.", 429);
  }
  const body = bodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return jsonError("Dispositivo no válido", 400);
  try {
    await accion(user.id, body.data.endpoint);
    return jsonOk({ ok: true });
  } catch (err) {
    return jsonRouteError("notificaciones.dispositivo", err, "No se pudo guardar el cambio");
  }
}

export async function POST(req: Request) {
  return cambiar(req, guardarDispositivo);
}

export async function DELETE(req: Request) {
  return cambiar(req, quitarDispositivo);
}
