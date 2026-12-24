import { beforeEach, describe, expect, it, vi } from "vitest";

// Volver a pedir una zona que dijo que no, contra Supabase (cliente simulado):
// una sola escritura condicional, sin borrar nunca la fila.

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service";

type Row = Record<string, unknown>;
let filas: Row[];
let fallaUpdate: boolean;

function query() {
  const filtros: ((r: Row) => boolean)[] = [];
  let cambio: Row | null = null;
  const q: Record<string, unknown> = {};
  q.eq = (c: string, v: unknown) => (filtros.push((r) => r[c] === v), q);
  q.in = (c: string, v: unknown[]) => (filtros.push((r) => v.includes(r[c])), q);
  q.update = (p: Row) => ((cambio = p), q);
  q.upsert = async (nuevas: Row[]) => {
    for (const n of nuevas) {
      if (!filas.some((r) => r.convocatoria_id === n.convocatoria_id && r.zona === n.zona)) filas.push({ ...n });
    }
    return { error: null };
  };
  q.then = (resolve: (r: unknown) => unknown) => {
    if (fallaUpdate) return Promise.resolve({ error: { message: "timeout" } }).then(resolve);
    for (const r of filas) if (filtros.every((f) => f(r))) Object.assign(r, cambio);
    return Promise.resolve({ error: null }).then(resolve);
  };
  return q;
}

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: () => query() }) }));

const { dataService } = await import("@/server/services");

const pedir = (...zonas: string[]) =>
  dataService.addConvocatoriaZonas("c1", zonas.map((zona) => ({ zona, estado: "pendiente", origen: "delegado" })));
const estados = () => Object.fromEntries(filas.map((r) => [r.zona, r.estado]));

beforeEach(() => {
  fallaUpdate = false;
  filas = [
    { convocatoria_id: "c1", zona: "CENTRO", estado: "rechazada", origen: "automatica", resuelta_por: "X", resuelta_at: "2026-01-01" },
    { convocatoria_id: "c1", zona: "NORTE", estado: "aceptada", origen: "delegado" },
    { convocatoria_id: "c2", zona: "CENTRO", estado: "rechazada", origen: "delegado" },
  ];
});

describe("volver a pedir una zona", () => {
  it("reabre la rechazada, añade la nueva y no toca la aceptada ni otras convocatorias", async () => {
    await pedir("CENTRO", "NORTE", "ANDALUCIA");
    expect(filas.map((r) => [r.convocatoria_id, r.zona, r.estado])).toEqual([
      ["c1", "CENTRO", "pendiente"],
      ["c1", "NORTE", "aceptada"],
      ["c2", "CENTRO", "rechazada"],
      ["c1", "ANDALUCIA", "pendiente"],
    ]);
    expect(filas[0]).toMatchObject({ origen: "delegado", resuelta_por: null, resuelta_at: null });
  });

  it("si la escritura falla, la zona sigue rechazada y se puede repetir", async () => {
    fallaUpdate = true;
    await expect(pedir("CENTRO")).rejects.toThrow(/timeout/);
    expect(estados().CENTRO).toBe("rechazada");
    fallaUpdate = false;
    await pedir("CENTRO");
    expect(filas[0]!.estado).toBe("pendiente");
  });
});
