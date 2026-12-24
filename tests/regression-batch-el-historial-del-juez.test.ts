import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Borrar la ficha de un juez se llevaba en cascada sus sanciones, exámenes e
 * informes (005, 014): `deleteReferee` solo miraba liquidaciones, tarima y
 * ascensos, y «reemplazar el censo» no miraba exámenes ni informes. La 047 lo
 * impide en la base; aquí se comprueba que la aplicación lo dice antes, y que un
 * solo juez con historial no tumba el borrado de los demás del lote.
 *
 * El efecto de la 047 sobre una base real se prueba en scripts/sql/despues-047.sql.
 */

type Resultado = { data: unknown; error: { code?: string; message: string } | null; count?: number };
type Llamada = { table: string; op: string; ids?: string[] };

let respond: (ctx: Llamada & { from: number }) => Resultado;
let calls: Llamada[];

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const state: Llamada & { from: number } = { table, op: "select", from: 0 };
      const finish = () => {
        calls.push({ ...state });
        return respond(state);
      };
      const q: Record<string, unknown> = {
        select: () => q,
        insert: () => ((state.op = "insert"), q),
        update: () => ((state.op = "update"), q),
        delete: () => ((state.op = "delete"), q),
        eq: () => q,
        limit: () => q,
        order: () => q,
        in: (_c: string, ids: string[]) => ((state.ids = ids), q),
        range: async (from: number) => ((state.from = from), finish()),
        single: async () => finish(),
        maybeSingle: async () => finish(),
        then: (resolve: (r: Resultado) => unknown) => Promise.resolve(finish()).then(resolve),
      };
      return q;
    },
  }),
}));

const { refereeService } = await import("@/server/services/supabase-referees");
const { examsService } = await import("@/server/services/supabase-exams");
const { importJudgesRegistryToSupabase } = await import("@/server/services/import-judges-registry");
const { deleteReferee: deleteEnMemoria } = await import("@/server/services/memory-referees");
const { getStore } = await import("@/server/store");
const { RefereeHasHistoryError, UserFacingServiceError } = await import(
  "@/lib/competitions/service-types"
);
const { PROMOCION_YA_PENDIENTE } = await import("@/lib/referee-levels");

const vacio: Resultado = { data: [], error: null, count: 0 };
const borrados = () => calls.filter((c) => c.table === "referees" && c.op === "delete");

beforeEach(() => {
  calls = [];
  respond = () => vacio;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("borrar un juez con historial", () => {
  it.each([
    ["referee_sanctions", /1 sanción\)/],
    ["referee_exams", /1 examen\)/],
    ["referee_reports", /1 informe\)/],
  ])("con filas en %s se rechaza con 409 y no se intenta el borrado", async (tabla, texto) => {
    respond = ({ table }) => (table === tabla ? { ...vacio, count: 1 } : vacio);
    const err = await refereeService.deleteReferee("j1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RefereeHasHistoryError);
    expect(err).toMatchObject({ status: 409 });
    expect((err as Error).message).toMatch(texto);
    expect(borrados()).toEqual([]);
  });

  it("si no se puede comprobar, no se borra nada", async () => {
    respond = ({ table }) =>
      table === "referee_sanctions" ? { data: null, error: { message: "timeout" } } : vacio;
    await expect(refereeService.deleteReferee("j1")).rejects.toThrow(/No se ha borrado nada/);
    expect(borrados()).toEqual([]);
  });

  it.each(["23503", "23001"])("el rechazo de la base (%s) se explica al usuario", async (code) => {
    respond = ({ op }) =>
      op === "delete" ? { data: null, error: { code, message: "violates foreign key" } } : vacio;
    await expect(refereeService.deleteReferee("j1")).rejects.toBeInstanceOf(UserFacingServiceError);
  });

  it("el servicio en memoria se comporta igual", async () => {
    const store = getStore();
    store.referees.push({ id: "j-mem" } as never);
    store.sanctions.push({ id: "s1", refereeId: "j-mem" } as never, { id: "s2", refereeId: "j-mem" } as never);
    await expect(deleteEnMemoria("j-mem")).rejects.toThrow(/2 sanciones/);
    store.sanctions.length = 0;
    await expect(deleteEnMemoria("j-mem")).resolves.toBe(true);
  });
});

describe("«reemplazar el censo»", () => {
  const censo = { referees: [], competitions: [], warnings: [] } as never;
  const jueces = { data: [{ id: "con" }, { id: "libre" }], error: null };

  it.each(["promotion_requests", "referee_exams", "referee_reports"])(
    "conserva a quien tiene filas en %s y borra al resto del lote",
    async (tabla) => {
      respond = ({ table }) => {
        if (table === "referees") return jueces;
        // La fila sin juez es un informe de campeonato.
        if (table === tabla) return { data: [{ referee_id: "con" }, { referee_id: null }], error: null };
        return vacio;
      };
      const { warnings } = await importJudgesRegistryToSupabase(censo, { replace: true });
      expect(borrados().map((c) => c.ids)).toEqual([["libre"]]);
      expect(warnings?.filter((w) => /^1 juez.*protección del historial/.test(w))).toHaveLength(1);
    },
  );

  it("ve también la sanción que cae más allá de la fila 1000", async () => {
    const sanciones = Array.from({ length: 1001 }, (_, i) => ({
      referee_id: i === 1000 ? "con" : `otro-${i}`,
      status: "cumplida",
      fecha_fin: "2020-01-01",
    }));
    respond = ({ table, from }) => {
      if (table === "referees") return jueces;
      if (table === "referee_sanctions") return { data: sanciones.slice(from, from + 1000), error: null };
      return vacio;
    };
    await importJudgesRegistryToSupabase(censo, { replace: true });
    expect(borrados().map((c) => c.ids)).toEqual([["libre"]]);
  });

  it("si no se puede leer una de las tablas, no se toca el censo", async () => {
    respond = ({ table }) => {
      if (table === "referees") return jueces;
      if (table === "referee_exams") return { data: null, error: { message: "timeout" } };
      return vacio;
    };
    await expect(importJudgesRegistryToSupabase(censo, { replace: true })).rejects.toThrow(
      /exámenes.*No se ha tocado el censo/,
    );
    expect(borrados()).toEqual([]);
  });
});

describe("dos solicitudes de ascenso a la vez", () => {
  it("la que choca con el índice único sale como «ya hay una pendiente» (409)", async () => {
    respond = ({ table, op }) => {
      if (table === "referees") return { data: { nombre: "J", nivel: "Regional", eventos: 1 }, error: null };
      if (op === "insert") return { data: null, error: { code: "23505", message: "duplicate key" } };
      return vacio;
    };
    const err = await examsService
      .createPromotion({ refereeId: "j1", toLevel: "Nacional", zona: "CENTRO" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UserFacingServiceError);
    expect(err).toMatchObject({ status: 409, message: PROMOCION_YA_PENDIENTE });
  });
});
