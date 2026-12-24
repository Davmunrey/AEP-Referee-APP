/**
 * Avisos en el móvil (Web Push, RFC 8030 y 8292).
 *
 * El aviso sale SIN contenido: solo despierta al dispositivo, y es su service
 * worker (`public/sw.js`) quien pide el texto a la aplicación con la sesión de
 * esa persona. Así el servicio de avisos del navegador no recibe ningún dato,
 * y no hace falta cifrar nada ni una dependencia para ello.
 */
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { AEP_TARIMA_OFFICIAL_URL } from "@/lib/aep-branding";
import { createAdminClient } from "@/lib/supabase/admin";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { esEndpointDePush } from "@/lib/push-endpoint";

interface Claves {
  /** Punto público sin comprimir, en base64url: lo que pide el navegador. */
  publica: string;
  /** Escalar privado (`d` del JWK), en base64url. */
  privada: string;
}

interface Dispositivo {
  endpoint: string;
  userId: string;
}

/** Con el móvil apagado, el servicio guarda el aviso hasta tres días. */
const TTL_SEGUNDOS = 3 * 24 * 3600;
const ESPERA_MS = 8_000;
const A_LA_VEZ = 25;
const MAX_POR_PERSONA = 10;

const enMemoria: { claves: Claves | null; dispositivos: Dispositivo[] } = { claves: null, dispositivos: [] };

export function generarClaves(): Claves {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const { x, y, d } = privateKey.export({ format: "jwk" });
  const punto = Buffer.concat([Buffer.from([4]), Buffer.from(x!, "base64url"), Buffer.from(y!, "base64url")]);
  return { publica: punto.toString("base64url"), privada: d! };
}

let guardadas: Claves | null = null;

async function claves(): Promise<Claves> {
  if (!isSupabaseConfigured()) return (enMemoria.claves ??= generarClaves());
  if (guardadas) return guardadas;
  const tabla = () => createAdminClient().from("push_claves");
  const leer = async () => {
    const { data, error } = await tabla().select("publica, privada").eq("id", 1).maybeSingle();
    if (error) throw new Error(`push_claves: ${error.message}`);
    return data ? { publica: String(data.publica), privada: String(data.privada) } : null;
  };
  let fila = await leer();
  if (!fila) {
    // Dos instancias a la vez: gana la primera y las dos leen la misma.
    const { error } = await tabla().upsert({ id: 1, ...generarClaves() }, { onConflict: "id", ignoreDuplicates: true });
    if (error) throw new Error(`push_claves: ${error.message}`);
    fila = await leer();
  }
  if (!fila) throw new Error("push_claves: no se pudieron crear");
  return (guardadas = fila);
}

export async function clavePublica(): Promise<string> {
  return (await claves()).publica;
}

/** Firma con la que el servidor se identifica ante ese servicio (VAPID). */
export function autorizacion(endpoint: string, { publica, privada }: Claves, ahora = Date.now()): string {
  const punto = Buffer.from(publica, "base64url");
  const key = createPrivateKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      x: punto.subarray(1, 33).toString("base64url"),
      y: punto.subarray(33).toString("base64url"),
      d: privada,
    },
  });
  const parte = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const datos = `${parte({ typ: "JWT", alg: "ES256" })}.${parte({
    aud: new URL(endpoint).origin,
    exp: Math.floor(ahora / 1000) + 12 * 3600,
    sub: AEP_TARIMA_OFFICIAL_URL,
  })}`;
  const firma = sign("sha256", Buffer.from(datos), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
  return `vapid t=${datos}.${firma}, k=${publica}`;
}

/** Guarda el dispositivo a nombre de quien lo activa (o lo pasa a su nombre). */
export async function guardarDispositivo(userId: string, endpoint: string): Promise<void> {
  if (!isSupabaseConfigured()) {
    enMemoria.dispositivos = [...enMemoria.dispositivos.filter((d) => d.endpoint !== endpoint), { endpoint, userId }];
    return;
  }
  const tabla = () => createAdminClient().from("push_dispositivos");
  const { error } = await tabla().upsert(
    // Con la fecha de ahora: si no, uno que vuelve sería el más viejo y se borraría abajo.
    { endpoint, user_id: userId, created_at: new Date().toISOString() },
    { onConflict: "endpoint" },
  );
  if (error) throw new Error(`push_dispositivos: ${error.message}`);
  // Se quedan los últimos: un dispositivo viejo no desaparece solo hasta que
  // se le intenta avisar.
  const { data, error: leerError } = await tabla()
    .select("endpoint")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .range(MAX_POR_PERSONA, MAX_POR_PERSONA + 50);
  if (leerError) throw new Error(`push_dispositivos: ${leerError.message}`);
  await borrar((data ?? []).map((d) => String(d.endpoint)));
}

export async function quitarDispositivo(userId: string, endpoint: string): Promise<void> {
  if (!isSupabaseConfigured()) {
    enMemoria.dispositivos = enMemoria.dispositivos.filter((d) => d.endpoint !== endpoint || d.userId !== userId);
    return;
  }
  const { error } = await createAdminClient()
    .from("push_dispositivos")
    .delete()
    .eq("endpoint", endpoint)
    .eq("user_id", userId);
  if (error) throw new Error(`push_dispositivos: ${error.message}`);
}

async function borrar(endpoints: string[]): Promise<void> {
  if (endpoints.length === 0) return;
  if (!isSupabaseConfigured()) {
    enMemoria.dispositivos = enMemoria.dispositivos.filter((d) => !endpoints.includes(d.endpoint));
    return;
  }
  for (let i = 0; i < endpoints.length; i += 50) {
    const { error } = await createAdminClient()
      .from("push_dispositivos")
      .delete()
      .in("endpoint", endpoints.slice(i, i + 50));
    if (error) throw new Error(`push_dispositivos: ${error.message}`);
  }
}

async function dispositivosDe(userIds: string[]): Promise<string[]> {
  if (!isSupabaseConfigured()) {
    return enMemoria.dispositivos.filter((d) => userIds.includes(d.userId)).map((d) => d.endpoint);
  }
  const out: string[] = [];
  // 90 personas por tanda, con 10 dispositivos como mucho cada una: cabe en la
  // página de 1.000 filas de la API.
  for (let i = 0; i < userIds.length; i += 90) {
    const { data, error } = await createAdminClient()
      .from("push_dispositivos")
      .select("endpoint")
      .in("user_id", userIds.slice(i, i + 90));
    if (error) throw new Error(`push_dispositivos: ${error.message}`);
    out.push(...(data ?? []).map((d) => String(d.endpoint)));
  }
  return out;
}

/** `true` si el dispositivo ya no existe y hay que olvidarlo. */
async function despertar(endpoint: string, par: Claves): Promise<boolean> {
  if (!esEndpointDePush(endpoint)) return true;
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: autorizacion(endpoint, par), TTL: String(TTL_SEGUNDOS), Urgency: "high" },
      redirect: "error",
      signal: AbortSignal.timeout(ESPERA_MS),
    });
    if (res.status === 404 || res.status === 410) return true;
    // Sin el endpoint en el registro: con él se puede avisar a esa persona.
    if (!res.ok) console.error("[push]", new URL(endpoint).hostname, res.status);
  } catch (err) {
    console.error("[push]", new URL(endpoint).hostname, err instanceof Error ? err.name : "error");
  }
  return false;
}

/**
 * Despierta los dispositivos de esas personas. Nunca lanza: el aviso ya está
 * en la campana, y el móvil es un canal más.
 */
export async function empujar(userIds: string[]): Promise<void> {
  try {
    const endpoints = await dispositivosDe([...new Set(userIds)]);
    if (endpoints.length === 0) return;
    const par = await claves();
    const caducados: string[] = [];
    for (let i = 0; i < endpoints.length; i += A_LA_VEZ) {
      const tanda = endpoints.slice(i, i + A_LA_VEZ);
      const muertos = await Promise.all(tanda.map((e) => despertar(e, par)));
      caducados.push(...tanda.filter((_, k) => muertos[k]));
    }
    await borrar(caducados);
  } catch (err) {
    console.error("[push.empujar]", err);
  }
}
