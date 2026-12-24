import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import vercel from "../vercel.json";

const revisar = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/server/convocatorias", () => ({ revisarConvocatorias: revisar }));
const hit = vi.hoisted(() => vi.fn(async () => 1));
vi.mock("@/lib/api/shared-rate-limit", () => ({ sharedHit: hit }));
const { GET } = await import("@/app/api/v1/cron/revision/route");

const pedir = (auth?: string) => GET(new Request("http://localhost/x", { headers: auth ? { authorization: auth } : {} }));

beforeEach(() => revisar.mockClear());
afterEach(() => vi.unstubAllEnvs());

describe("revisión diaria", () => {
  it("vercel.json la llama una vez al día en la ruta que existe", () => {
    expect(vercel.crons).toEqual([{ path: "/api/v1/cron/revision", schedule: "0 8 * * *" }]);
  });

  it("sin CRON_SECRET revisa; con él, solo a quien lo trae", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await pedir()).status).toBe(200);
    vi.stubEnv("CRON_SECRET", "s3");
    expect((await pedir()).status).toBe(401);
    expect((await pedir("Bearer otro")).status).toBe(401);
    expect((await pedir("Bearer s3")).status).toBe(200);
    expect(revisar).toHaveBeenCalledTimes(2);
  });

  it("sin secreto, a partir de 12 por hora no revisa", async () => {
    vi.stubEnv("CRON_SECRET", "");
    hit.mockResolvedValueOnce(13);
    expect((await pedir()).status).toBe(429);
    expect(revisar).not.toHaveBeenCalled();
  });

  it("si la revisión falla, el cron sale en rojo", async () => {
    revisar.mockResolvedValueOnce(false);
    expect((await pedir()).status).toBe(500);
  });
});
