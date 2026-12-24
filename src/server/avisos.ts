import { afterResponse } from "@/lib/after-response";
import type { NuevaNotificacion } from "@/lib/notificaciones";
import { dataService } from "@/server/services";
import { empujar } from "@/server/push";

/**
 * Deja los avisos en la campana y despierta los móviles de quien los recibe.
 * Los repetidos (misma `clave`) no se guardan ni vuelven a sonar.
 */
export async function entregarAvisos(items: NuevaNotificacion[]): Promise<void> {
  const nuevos = await dataService.insertNotificaciones(items);
  if (nuevos.length > 0) afterResponse(() => empujar(nuevos));
}
