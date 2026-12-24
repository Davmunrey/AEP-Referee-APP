import { beforeEach, describe, expect, it, vi } from "vitest";
import { zoneUiName } from "@/lib/aep-zones";
import { resetActionLimits } from "@/lib/api/action-rate-limit";

const buscar = vi.hoisted(() => vi.fn(async () => []));
vi.mock("@/lib/geocoding/photon-search", () => ({ searchPhotonAddresses: buscar }));
vi.mock("@/lib/api/auth", () => ({ requireApiUser: async () => ({ id: "u1" }), isSessionUser: () => true }));

const { GET } = await import("@/app/api/v1/geocode/search/route");

describe("nombres de zona en pantalla", () => {
  it("llevan su tilde, vengan como vengan escritos", () => {
    expect(["MEDITERRANEO", "3- MEDITERRANEO", "Mediterráneo"].map(zoneUiName)).toEqual(Array(3).fill("Mediterráneo"));
    expect(zoneUiName("ANDALUCIA")).toBe("Andalucía");
    expect(zoneUiName("CENTRO")).toBe("Centro");
    expect(zoneUiName(undefined)).toBe("—");
  });
});

describe("buscador de direcciones", () => {
  beforeEach(resetActionLimits);

  it("corta una cuenta en bucle con 429 y no llega al servicio externo", async () => {
    const pedir = () => GET(new Request("http://localhost/api?q=calle mayor"));
    for (let i = 0; i < 120; i++) expect((await pedir()).status).toBe(200);
    expect((await pedir()).status).toBe(429);
    expect(buscar).toHaveBeenCalledTimes(120);
  });
});
