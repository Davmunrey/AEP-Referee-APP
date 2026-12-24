import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

type QueryResult = { data: unknown; error: { code?: string; message: string } | null };
type Call = { table: string; op: string };

let respond: (ctx: Call, nth: number) => QueryResult;
let calls: Call[];
let rpc: Mock<(...args: unknown[]) => Promise<{ data: unknown; error: unknown }>>;

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: (...args: unknown[]) => rpc(...args),
    from: (table: string) => {
      const state: Call = { table, op: "select" };
      const finish = () => {
        calls.push({ ...state });
        const nth = calls.filter((c) => c.table === state.table && c.op === state.op).length;
        return respond(state, nth);
      };
      const q = {
        select: () => q,
        update: () => ((state.op = "update"), q),
        insert: () => ((state.op = "insert"), q),
        upsert: () => ((state.op = "upsert"), q),
        delete: () => ((state.op = "delete"), q),
        eq: () => q,
        in: () => q,
        order: () => q,
        limit: () => q,
        range: async () => finish(),
        single: async () => finish(),
        maybeSingle: async () => finish(),
        then: (resolve: (r: QueryResult) => unknown) => Promise.resolve(finish()).then(resolve),
      };
      return q;
    },
  }),
}));

import { rosterService } from "@/server/services/supabase-roster";
import type { Competition } from "@/lib/types";

const comp: Competition = {
  id: "c1",
  nombre: "Camp",
  tipo: "AEP-2",
  fecha: "2026-05-01",
  fechaFin: "2026-05-02",
  sede: "Madrid",
  sesiones: 1,
  requeridos: 1,
  confirmados: 1,
  estado: "Incompleto",
  aprobacion: "Propuesta enviada",
  zona: "CENTRO",
};

const PROPOSAL = {
  id: "apr-1",
  competition_id: "c1",
  competition_name: "Camp",
  status: "pendiente",
  assignments: { S1_central_0: "j001" },
  zona: "CENTRO",
  submitted_at: "2026-04-01T00:00:00.000Z",
  submitted_by: "Delegado",
};

const getComp = async () => comp;

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  calls = [];
});

describe("revisar una propuesta es una sola operación en la base (049)", () => {
  beforeEach(() => {
    respond = ({ table }) => {
      if (table === "approval_proposals") return { data: PROPOSAL, error: null };
      if (table === "referees") return { data: [{ id: "j001" }], error: null };
      return { data: [], error: null };
    };
  });
  const escrituras = () =>
    calls.filter((c) => c.op !== "select" && ["roster_assignments", "competitions", "approval_proposals"].includes(c.table));

  it("aprueba con la función y no escribe nada por su cuenta", async () => {
    rpc = vi.fn(async () => ({ data: true, error: null }));
    await expect(
      rosterService.reviewApproval("apr-1", true, "Ana", undefined, getComp),
    ).resolves.toMatchObject({ id: "apr-1" });
    expect(rpc).toHaveBeenCalledWith("revisar_propuesta_de_tarima", {
      p_id: "apr-1", p_aprobar: true, p_revisor: "Ana", p_revisor_id: null, p_comentario: null,
      p_competition_id: "c1", p_asignaciones: { S1_central_0: "j001" },
    });
    expect(escrituras()).toEqual([]);
  });

  it("si falla, dice que no ha cambiado nada y no deja actividad", async () => {
    rpc = vi.fn(async () => ({ data: null, error: { message: "deadlock detected" } }));
    await expect(
      rosterService.reviewApproval("apr-1", true, "Ana", undefined, getComp),
    ).rejects.toThrow(/sigue pendiente y la tarima está como estaba/);
    expect(calls.some((c) => c.op === "insert")).toBe(false);
  });

  it("si otro revisor llegó antes, no hay resultado ni actividad", async () => {
    rpc = vi.fn(async () => ({ data: false, error: null }));
    await expect(
      rosterService.reviewApproval("apr-1", true, "Ana", undefined, getComp),
    ).resolves.toBeUndefined();
    expect(calls.some((c) => c.op === "insert")).toBe(false);
  });
});
