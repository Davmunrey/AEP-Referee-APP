import { beforeEach, describe, expect, it, vi } from "vitest";
import { usuarios } from "./helpers/route-harness";
import { computeJudgeProfile } from "@/lib/judge-stats";
import type { Referee, RefereeSanction, SessionUser } from "@/lib/types";

/**
 * La ficha se pinta en el servidor sin pasar por la API: el recorte tiene que
 * estar también aquí. Se mira el árbol que devuelve la página, que es lo que
 * viaja al navegador, y no solo lo que se ve.
 */

const { getSession, getJudgeProfile } = vi.hoisted(() => ({ getSession: vi.fn(), getJudgeProfile: vi.fn() }));

vi.mock("@/lib/auth/session", async (original) => ({
  ...(await original<typeof import("@/lib/auth/session")>()),
  getSession,
}));
vi.mock("@/server/services", () => ({
  dataService: {
    getJudgeProfile,
    getMeta: async () => ({ zones: [], levels: [] }),
    getCompetitionOptions: async () => [],
  },
}));
vi.mock("@/server/services/judge-accounts", () => ({
  getJudgeAccessStatuses: async () => ({ statuses: {}, codeExpiry: {} }),
}));

import RefereeDetailPage from "@/app/(dashboard)/referees/[id]/page";

const juez: Referee = {
  id: "s", nombre: "Juez s", zona: "CENTRO", nivel: "Nacional", estado: "Sancionado",
  eventos: 0, ultimo: "", disp: false, iniciales: "JS",
};
const sancion: RefereeSanction = {
  id: "s1", refereeId: "s", refereeName: "Juez s", zona: "CENTRO", motivo: "Motivo reservado",
  fechaInicio: "2026-01-01", fechaFin: "2099-01-01", status: "activa", impuestaPorNombre: "A",
  delegateNotify: { delegates: [], mailtoUrl: "" },
};

async function ficha(user: SessionUser): Promise<string> {
  getSession.mockResolvedValue(user);
  const arbol = await RefereeDetailPage({ params: Promise.resolve({ id: "s" }) });
  return JSON.stringify(arbol, (k, v) => (k.startsWith("_") || k === "type" ? undefined : v));
}

beforeEach(() => getJudgeProfile.mockResolvedValue(computeJudgeProfile(juez, [], [], [sancion])));

describe("ficha del juez sancionado", () => {
  it.each([usuarios.financiero, usuarios.lectura])("$role: ni motivo ni estado", async (user) => {
    const html = await ficha(user);
    expect(html).toContain("Juez s");
    expect(html).not.toMatch(/Motivo reservado|Sancionado/);
  });

  it.each([usuarios.admin, usuarios.nacional, usuarios.zona])("$role: ve el expediente", async (user) => {
    const html = await ficha(user);
    expect(html).toContain("Motivo reservado");
    expect(html).toContain("Sancionado");
  });
});
