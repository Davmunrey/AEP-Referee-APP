import { beforeEach, describe, expect, it, vi } from "vitest";
import { addDaysIso, todayIso } from "@/lib/business-date";
import type { SessionUser, UserRole } from "@/lib/types";

/** Una sanción vale solo entre sus fechas, y al terminar devuelve la ficha como estaba. */

type Row = Record<string, unknown>;
const tablas: Record<string, Row[]> = {};
let sinColumnas = false;
const ds = vi.hoisted(() => ({ rol: "solo_ver" as string, leidos: 0 }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabla: string) => {
      const filtros: ((r: Row) => boolean)[] = [];
      let cambio: Row | undefined;
      const ejecutar = () => {
        const filas = (tablas[tabla] ??= []).filter((r) => filtros.every((f) => f(r)));
        if (cambio) filas.forEach((r) => Object.assign(r, cambio));
        return filas.map((r) => ({ ...r }));
      };
      const filtro = (f: (r: Row) => boolean) => (filtros.push(f), q);
      const uno = async () => ({ data: ejecutar()[0] ?? null, error: null });
      const q = {
        select: () => q,
        order: () => q,
        limit: () => q,
        update: (p: Row) => ((cambio = p), q),
        insert: (r: Row) => ((tablas[tabla] ??= []).push(r), filtros.push((x) => x === r), q),
        eq: (c: string, v: unknown) => filtro((r) => r[c] === v),
        in: (c: string, v: unknown[]) => filtro((r) => v.includes(r[c])),
        is: (c: string, v: unknown) => filtro((r) => (r[c] ?? null) === v),
        lt: (c: string, v: string) => filtro((r) => String(r[c]) < v),
        lte: (c: string, v: string) => filtro((r) => String(r[c]) <= v),
        gte: (c: string, v: string) => filtro((r) => String(r[c]) >= v),
        single: uno,
        maybeSingle: uno,
        then: (ok: (r: unknown) => unknown) =>
          Promise.resolve(
            sinColumnas && cambio && "estado_previo" in cambio
              ? { data: null, error: { code: "PGRST204", message: "columna" } }
              : { data: ejecutar(), error: null },
          ).then(ok),
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/api/auth", () => ({
  requireApiUser: async () => ({ id: "u", nombre: "U", role: ds.rol, zona: "CENTRO" }),
  isSessionUser: () => true,
}));
vi.mock("@/server/services", () => ({
  dataService: {
    getReports: async () => (ds.leidos++, []),
    getExams: async () => (ds.leidos++, []),
  },
}));

const { createRefereeSanction, expireStaleSanctions, juecesSancionadosEntre, revokeRefereeSanction } = await import(
  "@/server/services/referee-sanctions"
);
const { GET: informes } = await import("@/app/api/v1/reports/route");
const { GET: examenes } = await import("@/app/api/v1/exams/route");

const admin = { id: "u", nombre: "U", role: "super_admin" } as SessionUser;
const hoy = todayIso();
const ficha = () => tablas.referees![0]!;
const sancionar = (inicio: string) =>
  createRefereeSanction({
    refereeId: "j1",
    refereeName: "Juez de prueba",
    zona: "CENTRO",
    motivo: "Motivo de la prueba",
    fechaInicio: inicio,
    duration: "7d",
    impuestaPor: admin,
  });

beforeEach(() => {
  sinColumnas = false;
  for (const t of Object.keys(tablas)) delete tablas[t];
  tablas.referees = [{ id: "j1", estado: "Activo", disp: true, active_sanction_id: null }];
});

describe("sanciones", () => {
  it("al revocarla, quien estaba inactivo y no disponible sigue así", async () => {
    Object.assign(ficha(), { estado: "Inactivo", disp: false });
    const s = await sancionar(hoy);
    expect(ficha()).toMatchObject({ estado: "Sancionado", disp: false });
    await revokeRefereeSanction(s.id, admin);
    expect(ficha()).toMatchObject({ estado: "Inactivo", disp: false, active_sanction_id: null, estado_previo: null });
  });

  it("con dos sanciones seguidas no pierde el estado de antes de la primera", async () => {
    Object.assign(ficha(), { disp: false });
    const a = await sancionar(hoy);
    const b = await sancionar(hoy);
    await revokeRefereeSanction(a.id, admin);
    expect(ficha().estado).toBe("Sancionado");
    await revokeRefereeSanction(b.id, admin);
    expect(ficha()).toMatchObject({ estado: "Activo", disp: false });
  });

  it("sin estado guardado (sanción anterior a la migración) queda activo y disponible", async () => {
    const s = await sancionar(hoy);
    Object.assign(ficha(), { estado_previo: null, disp_previo: null });
    await revokeRefereeSanction(s.id, admin);
    expect(ficha()).toMatchObject({ estado: "Activo", disp: true });
  });

  it("una sanción futura no toca la ficha hasta su día, y entonces se aplica sola", async () => {
    const s = await sancionar(addDaysIso(hoy, 5));
    expect(ficha().estado).toBe("Activo");
    await expireStaleSanctions({ force: true });
    expect(ficha().estado).toBe("Activo");

    tablas.referee_sanctions![0]!.fecha_inicio = hoy;
    await expireStaleSanctions({ force: true });
    expect(ficha()).toMatchObject({ estado: "Sancionado", active_sanction_id: s.id });
  });

  it("programar una sanción no reactiva a quien ya figura como sancionado", async () => {
    Object.assign(ficha(), { estado: "Sancionado", disp: false });
    await sancionar(addDaysIso(hoy, 5));
    expect(ficha()).toMatchObject({ estado: "Sancionado", disp: false });
  });

  it("pasarlo a inactivo durante la sanción no impide que se aplique la siguiente", async () => {
    const a = await sancionar(hoy);
    ficha().estado = "Inactivo";
    await revokeRefereeSanction(a.id, admin);
    expect(ficha()).toMatchObject({ estado: "Inactivo", active_sanction_id: null });
    ficha().estado = "Activo";
    ficha().active_sanction_id = a.id; // resto de una versión anterior
    const b = await sancionar(addDaysIso(hoy, 5));
    tablas.referee_sanctions!.find((s) => s.id === b.id)!.fecha_inicio = hoy;
    await expireStaleSanctions({ force: true });
    expect(ficha()).toMatchObject({ estado: "Sancionado", active_sanction_id: b.id });
  });

  it("sin la migración 048 todavía aplicada, la ficha se sincroniza igual", async () => {
    sinColumnas = true;
    const s = await sancionar(hoy);
    expect(ficha().estado).toBe("Sancionado");
    await revokeRefereeSanction(s.id, admin);
    expect(ficha()).toMatchObject({ estado: "Activo", active_sanction_id: null });
  });

  it("dice quién está sancionado entre dos fechas, con los extremos incluidos", async () => {
    await sancionar(addDaysIso(hoy, 5)); // hasta hoy + 12
    expect(await juecesSancionadosEntre(hoy, addDaysIso(hoy, 4))).toEqual([]);
    expect(await juecesSancionadosEntre(hoy, addDaysIso(hoy, 5))).toEqual(["j1"]);
    expect(await juecesSancionadosEntre(addDaysIso(hoy, 12), addDaysIso(hoy, 14))).toEqual(["j1"]);
    expect(await juecesSancionadosEntre(addDaysIso(hoy, 13), addDaysIso(hoy, 14))).toEqual([]);
  });
});

describe("informes y exámenes", () => {
  it.each<[UserRole, number]>([
    ["super_admin", 200],
    ["delegado_jueces", 200],
    ["delegado_zona", 200],
    ["responsable_financiero_jueces", 403],
    ["solo_ver", 403],
  ])("%s recibe %i", async (rol, estado) => {
    ds.rol = rol;
    ds.leidos = 0;
    const url = new Request("http://localhost/api");
    expect((await informes(url)).status).toBe(estado);
    expect((await examenes(url)).status).toBe(estado);
    expect(ds.leidos).toBe(estado === 200 ? 2 : 0);
  });
});
