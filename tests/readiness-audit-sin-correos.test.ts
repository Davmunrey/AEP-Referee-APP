import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";

// Los logs de CI de este repositorio son públicos. La auditoría remota
// imprimía los correos de las cuentas activas, también los de fuera de la lista.

const SCRIPT = "scripts/supabase-readiness-audit.mjs";

/** Ejecuta la auditoría contra un PostgREST simulado con esas cuentas activas. */
async function auditar(activos: string[]) {
  const server = createServer((req, res) => {
    const anon = req.headers.apikey === "anon";
    const perfiles = req.url?.includes("/profiles?select=email");
    res.writeHead(200, { "content-type": "application/json", "content-range": "0-0/1" });
    res.end(req.method === "HEAD" ? undefined : JSON.stringify(perfiles && !anon ? activos.map((email) => ({ email })) : []));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const child = spawn(process.execPath, [SCRIPT], {
    env: {
      PATH: process.env.PATH,
      NODE_ENV: "test",
      NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
      SUPABASE_SERVICE_ROLE_KEY: "service",
      READINESS_ALLOWED_EMAILS: "ana@example.test,luis@example.test",
    },
  });
  let salida = "";
  child.stdout.on("data", (d) => (salida += d));
  child.stderr.on("data", (d) => (salida += d));
  const [codigo] = await once(child, "close");
  server.close();
  return { codigo, salida };
}

describe("auditoría remota: sin correos en el log", () => {
  it("en verde dice cuántas cuentas hay, no cuáles", async () => {
    const { codigo, salida } = await auditar(["ana@example.test"]);
    expect(salida).toContain("Allowed active emails: 2");
    expect(salida).not.toContain("@");
    expect(codigo).toBe(0);
  });

  it("una cuenta fuera de la lista falla sin nombrarla", async () => {
    const { codigo, salida } = await auditar(["intrusa@example.test"]);
    expect(salida).toContain("AUTH-02: Cuentas activas fuera de READINESS_ALLOWED_EMAILS: 1");
    expect(salida).not.toContain("@");
    expect(codigo).toBe(1);
  });

  it("sin lista configurada, falla en vez de usar un correo escrito en el código", () => {
    const r = spawnSync(process.execPath, [SCRIPT], { env: { PATH: process.env.PATH, NODE_ENV: "test" }, encoding: "utf8" });
    expect(r.stderr).toContain("ENV-04");
    expect(r.stderr).not.toContain("@");
  });
});
