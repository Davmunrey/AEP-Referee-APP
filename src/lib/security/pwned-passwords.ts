import { createHash } from "node:crypto";

/**
 * Contraseñas ya expuestas en filtraciones conocidas (Pwned Passwords, de
 * Have I Been Pwned) — solo servidor.
 *
 * Hace lo mismo que el «Leaked Password Protection» de Supabase, que exige el
 * plan Pro. La contraseña no sale del servidor: se envían los 5 primeros
 * caracteres de su SHA-1, el servicio devuelve todos los resúmenes que empiezan
 * así (cientos) y la comparación se hace aquí.
 */
const RANGE_URL = "https://api.pwnedpasswords.com/range";
const TIMEOUT_MS = 2500;

export const LEAKED_PASSWORD_MESSAGE =
  "Esa contraseña aparece en filtraciones conocidas de otros servicios. Elige otra distinta.";

/**
 * `true` solo si consta que la contraseña está filtrada.
 *
 * Si el servicio no responde, tarda o contesta mal, devuelve `false` y lo deja
 * en el log: la comprobación es un refuerzo, y una caída ajena no puede impedir
 * que alguien cambie una contraseña robada o que un juez entre por primera vez.
 */
export async function isLeakedPassword(password: string): Promise<boolean> {
  const hash = createHash("sha1").update(password, "utf8").digest("hex").toUpperCase();
  const prefix = hash.slice(0, 5);
  const suffix = hash.slice(5);
  try {
    const res = await fetch(`${RANGE_URL}/${prefix}`, {
      // Rellena la respuesta con resúmenes falsos (recuento 0) para que su
      // tamaño no delate a quien mire la red qué prefijo se ha consultado.
      headers: { "Add-Padding": "true", "User-Agent": "AEP-Tarima" },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    for (const line of (await res.text()).split("\n")) {
      const [candidate, count] = line.trim().split(":");
      if (candidate === suffix) return Number(count) > 0;
    }
    return false;
  } catch (err) {
    // Solo el motivo: ni la contraseña ni su resumen van al log.
    console.error("[pwned-passwords] sin comprobar:", err instanceof Error ? err.message : "error");
    return false;
  }
}
