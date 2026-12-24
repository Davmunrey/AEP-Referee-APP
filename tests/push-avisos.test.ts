import { createPublicKey, verify } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { esEndpointDePush } from "@/lib/push-endpoint";

// Avisos en el móvil: a quién se despierta, con qué firma, y que no sale dato
// alguno hacia el servicio del navegador.

delete process.env.NEXT_PUBLIC_SUPABASE_URL;
delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

let user: { id: string } | null;
vi.mock("@/lib/api/auth", () => ({
  requireAnyUser: async () => user ?? new Response(null, { status: 401 }),
  isSessionUser: (u: unknown) => !(u instanceof Response),
}));
const tareas: Promise<unknown>[] = [];
vi.mock("@/lib/after-response", () => ({
  afterResponse: (fn: () => Promise<unknown>) => void tareas.push(Promise.resolve(fn())),
}));

const push = await import("@/server/push");
const { entregarAvisos } = await import("@/server/avisos");
const ruta = await import("@/app/api/v1/notificaciones/dispositivo/route");
const { getStore } = await import("@/server/store");

const A = "https://fcm.googleapis.com/fcm/send/a";
const B = "https://web.push.apple.com/b";
const envios = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const req = (body: unknown) => new Request("http://localhost/x", { method: "POST", body: JSON.stringify(body) });
const aviso = (userId: string, clave?: string) => ({ userId, tipo: "designacion" as const, titulo: "Designado en Copa", clave });
const entregar = async (...items: ReturnType<typeof aviso>[]) => {
  await entregarAvisos(items);
  await Promise.all(tareas.splice(0));
};

beforeEach(async () => {
  user = { id: "u1" };
  getStore().notificaciones = [];
  envios.mockReset().mockImplementation(async () => new Response(null, { status: 201 }));
  vi.stubGlobal("fetch", envios);
  for (const u of ["u1", "u2"]) for (const e of [A, B]) await push.quitarDispositivo(u, e);
});

describe("a qué direcciones se puede llamar", () => {
  it("solo a los servicios de avisos de los navegadores, por https", () => {
    for (const ok of [A, B, "https://updates.push.services.mozilla.com/wpush/v2/x", "https://db5p.notify.windows.com/w/?token=x"]) {
      expect(esEndpointDePush(ok), ok).toBe(true);
    }
    for (const mal of [
      "http://fcm.googleapis.com/x", "https://fcm.googleapis.com.example.test/x", "https://example.test/fcm.googleapis.com",
      "https://169.254.169.254/latest", "https://localhost/x", "https://fcm.googleapis.com:8443/x",
      "https://a@fcm.googleapis.com/x", "https://malapush.apple.com.example.test/", "https://xpush.apple.com/", "no-es-url", `${A}${"x".repeat(1000)}`,
    ]) {
      expect(esEndpointDePush(mal), mal).toBe(false);
    }
  });

  it("la ruta rechaza las demás y a quien no tiene sesión", async () => {
    expect((await ruta.POST(req({ endpoint: "https://example.test/x" }))).status).toBe(400);
    expect((await ruta.POST(req(null))).status).toBe(400);
    user = null;
    expect((await ruta.POST(req({ endpoint: A }))).status).toBe(401);
    expect((await ruta.GET()).status).toBe(401);
  });
});

describe("entregar un aviso", () => {
  it("despierta los dispositivos de esa persona, sin contenido y con firma válida", async () => {
    await ruta.POST(req({ endpoint: A }));
    user = { id: "u2" };
    await ruta.POST(req({ endpoint: B }));
    await entregar(aviso("u1"));

    expect(envios.mock.calls.map((c) => c[0])).toEqual([A]);
    const init = envios.mock.calls[0]![1];
    expect(init.body).toBeUndefined();
    expect(JSON.stringify(init)).not.toContain("Copa");

    const [, jwt, k] = /^vapid t=(.+), k=(.+)$/.exec((init.headers as Record<string, string>).Authorization!)!;
    const [cabecera, datos, firma] = jwt!.split(".");
    const punto = Buffer.from(k!, "base64url");
    expect(punto).toHaveLength(65);
    const key = createPublicKey({
      format: "jwk",
      key: { kty: "EC", crv: "P-256", x: punto.subarray(1, 33).toString("base64url"), y: punto.subarray(33).toString("base64url") },
    });
    expect(verify("sha256", Buffer.from(`${cabecera}.${datos}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(firma!, "base64url"))).toBe(true);
    const claims = JSON.parse(Buffer.from(datos!, "base64url").toString());
    expect(claims.aud).toBe("https://fcm.googleapis.com");
    expect(claims.exp * 1000 - Date.now()).toBeLessThan(24 * 3600_000);
    // La misma clave que recibió el navegador para suscribirse.
    expect(k).toBe((await (await ruta.GET()).json()).data.clave);
  });

  it("un aviso repetido no vuelve a sonar", async () => {
    await push.guardarDispositivo("u1", A);
    await entregar(aviso("u1", "k1"));
    await entregar(aviso("u1", "k1"));
    expect(envios).toHaveBeenCalledTimes(1);
  });

  it("olvida el dispositivo que ya no existe y conserva el que falló un momento", async () => {
    await push.guardarDispositivo("u1", A);
    await push.guardarDispositivo("u1", B);
    vi.spyOn(console, "error").mockImplementation(() => {});
    envios.mockImplementation(async (url) => new Response(null, { status: url === A ? 410 : 503 }));
    await entregar(aviso("u1"));
    envios.mockClear();
    await entregar(aviso("u1"));
    expect(envios.mock.calls.map((c) => c[0])).toEqual([B]);
  });

  it("si el servicio no responde, el aviso queda igual en la campana", async () => {
    await push.guardarDispositivo("u1", A);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    envios.mockRejectedValue(new TypeError("fetch failed"));
    await entregar(aviso("u1"));
    expect(getStore().notificaciones).toHaveLength(1);
    // El registro no lleva la dirección del dispositivo.
    expect(JSON.stringify(log.mock.calls)).not.toContain("/send/a");
  });

  it("al entrar otra persona en el mismo dispositivo, los avisos pasan a ser los suyos", async () => {
    await push.guardarDispositivo("u1", A);
    await push.guardarDispositivo("u2", A);
    await push.quitarDispositivo("u1", A); // quien ya no lo tiene no puede quitárselo
    await entregar(aviso("u1"), aviso("u2"));
    expect(envios).toHaveBeenCalledTimes(1);
  });
});
