import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isLeakedPassword } from "@/lib/security/pwned-passwords";

// SHA-1("password") = 5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8
const PREFIX = "5BAA6";
const SUFFIX = "1E4C9B93F3F0682250B6CF8331B7EE68FD8";

const fetchMock = vi.fn();
let log: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  log = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("isLeakedPassword", () => {
  it("reconoce una contraseña filtrada", async () => {
    fetchMock.mockResolvedValue(new Response(`0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n${SUFFIX}:9545824\r\n`));
    expect(await isLeakedPassword("password")).toBe(true);
  });

  it("solo envía 5 caracteres del resumen, nunca la contraseña", async () => {
    fetchMock.mockResolvedValue(new Response(""));
    await isLeakedPassword("password");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`https://api.pwnedpasswords.com/range/${PREFIX}`);
    expect(init.body).toBeUndefined();
    expect(JSON.stringify(init.headers)).not.toMatch(/password|1E4C9/i);
  });

  it("no consta: ni en la lista, ni como relleno con recuento 0", async () => {
    fetchMock.mockResolvedValue(new Response("0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n"));
    expect(await isLeakedPassword("password")).toBe(false);
    fetchMock.mockResolvedValue(new Response(`${SUFFIX}:0\r\n`));
    expect(await isLeakedPassword("password")).toBe(false);
    expect(log).not.toHaveBeenCalled();
  });

  it.each([
    ["no responde", () => Promise.reject(new DOMException("timeout", "TimeoutError"))],
    ["contesta con un error", () => Promise.resolve(new Response("", { status: 503 }))],
  ])("si el servicio %s, no bloquea y deja constancia sin la contraseña", async (_caso, respuesta) => {
    fetchMock.mockImplementation(respuesta);
    expect(await isLeakedPassword("password")).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]!.join(" ")).not.toMatch(/5BAA6|1E4C9|: password/);
  });
});
