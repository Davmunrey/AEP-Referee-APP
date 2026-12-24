import { beforeEach, describe, expect, it, vi } from "vitest";
import { ctx, cuerpo, get, usuarios } from "./helpers/route-harness";

/**
 * Quién ve las sanciones. El expediente (motivo, fechas, notas) es de la
 * gestión nacional y del delegado de esa zona; que un juez está sancionado lo
 * sabe además cualquier delegado, porque puede designar a jueces de otra zona.
 * El financiero y `solo_ver` no ven ninguna de las dos cosas, por ningún lado.
 */

const { requireApiUser, getReferees, getReferee, listRefereeSanctions, tablas, filtros } = vi.hoisted(() => ({
  requireApiUser: vi.fn(),
  getReferees: vi.fn(),
  getReferee: vi.fn(),
  listRefereeSanctions: vi.fn(),
  tablas: {} as Record<string, Record<string, unknown>[]>,
  filtros: [] as string[],
}));

vi.mock("@/lib/api/auth", () => ({
  requireApiUser,
  isSessionUser: (v: unknown) => !(v instanceof Response),
}));
vi.mock("@/server/services", () => ({ dataService: { getReferees, getReferee, listRefereeSanctions } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabla: string) => {
      let filas = tablas[tabla] ?? [];
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "gte", "lte", "is", "lt", "in", "order", "limit", "range", "update", "insert"]) q[m] = () => q;
      q.not = (col: string, _op: string, patron: string) => {
        filtros.push(patron);
        filas = filas.filter((f) => !String(f[col]).startsWith(patron.replace(/%$/, "")));
        return q;
      };
      q.maybeSingle = () => Promise.resolve({ data: null, error: null });
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: filas, count: filas.length, error: null }).then(ok);
      return q;
    },
  }),
}));

import { GET as leerSanciones } from "@/app/api/v1/referees/[id]/sanctions/route";
import { GET as leerJuez } from "@/app/api/v1/referees/[id]/route";
import { GET as leerCenso } from "@/app/api/v1/referees/route";
import { canViewSanctions, visibleRefereeStatus } from "@/lib/permissions";
import { validateAssignment } from "@/lib/roster-rules";
import { analyticsService } from "@/server/services/supabase-analytics";
import type { Referee, SessionUser } from "@/lib/types";

const juezDe = (id: string, estado: Referee["estado"], zona = "CENTRO"): Referee => ({
  id,
  nombre: `Juez ${id}`,
  zona,
  nivel: "Nacional",
  estado,
  eventos: 0,
  ultimo: "",
  disp: estado === "Activo",
  iniciales: "JZ",
});

const sinAcceso = [
  ["financiero", usuarios.financiero],
  ["solo ver", usuarios.lectura],
] as [string, SessionUser][];

beforeEach(() => {
  vi.clearAllMocks();
  filtros.length = 0;
  for (const k of Object.keys(tablas)) delete tablas[k];
  const censo = [juezDe("a", "Activo"), juezDe("i", "Inactivo"), juezDe("s", "Sancionado")];
  getReferee.mockResolvedValue(censo[2]);
  // Como el servicio de verdad: filtra por estado si se lo piden.
  getReferees.mockImplementation(async (p?: { estado?: string }) =>
    censo.filter((r) => !p?.estado || p.estado === "TODOS" || r.estado === p.estado),
  );
  listRefereeSanctions.mockResolvedValue([{ id: "s1", motivo: "Motivo reservado" }]);
});

describe("expediente disciplinario", () => {
  it.each([
    ["super admin", usuarios.admin, 200],
    ["delegado de jueces", usuarios.nacional, 200],
    ["delegado de su zona", usuarios.zona, 200],
    ["delegado de otra zona", usuarios.otraZona, 403],
    ["delegado sin zona", usuarios.zonaSinZona, 403],
    ["financiero", usuarios.financiero, 403],
    ["solo ver", usuarios.lectura, 403],
  ] as [string, SessionUser, number][])("%s: %i", async (_n, user, status) => {
    requireApiUser.mockResolvedValue(user);
    const res = await leerSanciones(get(), ctx({ id: "s" }));
    expect(res.status).toBe(status);
    expect(listRefereeSanctions).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  });

  it("dos zonas que no se reconocen no cuentan como la misma", () => {
    expect(canViewSanctions({ ...usuarios.zona, zona: "inventada" }, "inventada")).toBe(false);
  });
});

describe("estado «Sancionado»", () => {
  it.each(sinAcceso)("%s: ni en el censo ni en la ficha", async (_n, user) => {
    requireApiUser.mockResolvedValue(user);
    const censo = await cuerpo<Referee[]>(await leerCenso(get()));
    expect(censo.data?.map((r) => r.estado)).toEqual(["Activo", "Inactivo", "Inactivo"]);
    const ficha = await cuerpo<Referee>(await leerJuez(get(), ctx({ id: "s" })));
    expect(ficha.data).toMatchObject({ estado: "Inactivo", disp: false });
  });

  it.each(sinAcceso)("%s: el filtro por estado no lo delata", async (_n, user) => {
    requireApiUser.mockResolvedValue(user);
    const pedir = async (estado: string) =>
      (await cuerpo<Referee[]>(await leerCenso(get(`http://localhost/api?estado=${estado}`)))).data?.map((r) => r.id);
    expect(await pedir("Sancionado")).toEqual([]);
    expect(await pedir("Inactivo")).toEqual(["i", "s"]);
    expect(await pedir("TODOS")).toEqual(["a", "i", "s"]);
  });

  it("quien designa lo sigue viendo, también de otra zona, y no puede asignarlo", async () => {
    for (const user of [usuarios.admin, usuarios.nacional, usuarios.zona, usuarios.otraZona]) {
      expect(visibleRefereeStatus("Sancionado", user.role)).toBe("Sancionado");
      requireApiUser.mockResolvedValue(user);
      const res = await cuerpo<Referee[]>(await leerCenso(get("http://localhost/api?estado=Sancionado")));
      expect(res.data?.map((r) => r.id)).toEqual(["s"]);
    }
    expect(validateAssignment(juezDe("s", "Sancionado"), "central", "AEP-3").ok).toBe(false);
  });
});

describe("panel de inicio", () => {
  beforeEach(() => {
    tablas.referee_sanctions = [
      { id: "s1", referee_id: "s", referee_name: "Juez s", zona: "CENTRO", status: "activa", fecha_inicio: "2026-01-01", fecha_fin: "2099-01-01", motivo: "x" },
    ];
    tablas.activity_log = [
      { tipo: "cambio", actor: "A", accion: "sancionó a Juez s hasta 2099-01-01", evento: "Centro" },
      { tipo: "cambio", actor: "A", accion: "revocó sanción de Juez s", evento: "Centro" },
      { tipo: "cambio", actor: "A", accion: "registró examen de", evento: "Juez a" },
    ];
  });

  it.each(sinAcceso)("%s: sin avisos ni actividad de sanciones", async (_n, user) => {
    const panel = await analyticsService.getDashboard(user);
    expect(panel.sanctionAlerts).toEqual([]);
    expect(panel.activity.map((a) => a.accion)).toEqual(["registró examen de"]);
    // En la consulta, para que el límite de veinte no se gaste en ocultas.
    expect(filtros).toEqual(["sancionó a%", "revocó sanción de%"]);
  });

  it("la gestión nacional sigue viendo ambos", async () => {
    const panel = await analyticsService.getDashboard(usuarios.nacional);
    expect(panel.sanctionAlerts).toHaveLength(1);
    expect(panel.activity).toHaveLength(3);
  });
});
