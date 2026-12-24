import { beforeEach, describe, expect, it, vi } from "vitest";
import { addDaysIso, todayIso } from "@/lib/business-date";
import { etiquetaDia } from "@/lib/session-day";
import type { ApprovalProposal, Competition, Referee, RosterSession } from "@/lib/types";

// Entre aprobar la tarima y el día del campeonato: a quién se avisa, qué
// confirmaciones se conservan y qué se puede cambiar.

delete process.env.NEXT_PUBLIC_SUPABASE_URL;
delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

let user: Record<string, unknown>;
vi.mock("@/lib/api/auth", async (original) => ({
  ...(await original<typeof import("@/lib/api/auth")>()),
  requireApiUser: async () => user,
  isSessionUser: () => true,
}));
const tareas: Promise<unknown>[] = [];
vi.mock("@/lib/after-response", () => ({
  afterResponse: (fn: () => Promise<unknown>) => void tareas.push(Promise.resolve(fn())),
}));
vi.mock("next/cache", async (original) => ({
  ...(await original<typeof import("next/cache")>()),
  revalidatePath: () => {},
}));

const delegados = vi.fn(async () => ["u-delegada"]);
vi.mock("@/server/destinatarios", async (original) => ({
  ...(await original<typeof import("@/server/destinatarios")>()),
  delegadosDeZona: () => delegados(),
  gestionNacional: async () => ["u-nacional"],
}));

const { getStore, setCompetitionTemplate } = await import("@/server/store");
const conv = await import("@/server/convocatorias");
const { dataService } = await import("@/server/services");
const { PATCH, DELETE } = await import("@/app/api/v1/competitions/[id]/route");
const { POST: crearJuez } = await import("@/app/api/v1/referees/route");
const { POST: crearCampeonato } = await import("@/app/api/v1/competitions/route");

const S1: RosterSession = {
  sesion: "S1", nombre: "Sesión 1", dia: "Sábado", categorias: [], horarioCompeticion: "10:00", horarioPesaje: "08:00",
  roles: [{ rol: "Central", key: "central", slots: 1 }, { rol: "Lateral", key: "lateral", slots: 2 }], pesajeRoles: [],
};
const ID = "ej-1";
const fecha = addDaysIso(todayIso(), 30);
let c: Competition;

function juez(id: string): Referee {
  return { id, nombre: id, zona: "CENTRO", nivel: "Nacional", estado: "Activo", eventos: 0, ultimo: "", disp: true, iniciales: "J", userId: `u-${id}` };
}
function aprobada(assignments: Record<string, string>): ApprovalProposal {
  return {
    id: "apr-1", competitionId: ID, competitionName: "Copa", zona: "CENTRO", submittedBy: "x", submittedAt: "2026-01-01T00:00:00Z",
    status: "aprobado", assignments, reviewedAt: new Date(Date.now() - 1000).toISOString(),
  };
}
const avisos = (id: string) => getStore().notificaciones.filter((n) => n.userId === `u-${id}`).map((n) => n.tipo);
const req = (method: string, body?: unknown) =>
  new Request("http://localhost/x", { method, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = { params: Promise.resolve({ id: ID }) };
const patch = async (body: unknown) => {
  const res = await PATCH(req("PATCH", body), ctx);
  await Promise.all(tareas.splice(0));
  return res;
};

beforeEach(() => {
  user = { id: "n", nombre: "Nacional", role: "super_admin" };
  const s = getStore();
  s.notificaciones = [];
  s.respuestas = new Map();
  s.history = s.history.filter((h) => h.competitionId !== ID);
  s.competitions = s.competitions.filter((x) => x.id !== ID);
  s.referees = s.referees.filter((r) => !r.id.startsWith("ej-") && !r.nombre.startsWith("Ej "));
  s.referees.push(juez("ej-a"), juez("ej-b"), juez("ej-c"));
  c = { id: ID, nombre: "Copa", tipo: "AEP-3", fecha, fechaFin: fecha, sede: "Madrid", sesiones: 1, requeridos: 3, confirmados: 3, estado: "Completo", aprobacion: "Aprobado", zona: "CENTRO" };
  s.competitions.push(c);
  setCompetitionTemplate(ID, [S1]);
  s.history = s.history.filter((h) => h.competitionId !== ID);
  s.assignments.set(ID, { S1_central_0: "ej-a", S1_lateral_0: "ej-b" });
});

describe("volver a aprobar una tarima", () => {
  const antes = { S1_central_0: "ej-a", S1_lateral_0: "ej-b" };

  it("conserva la confirmación de quien sigue en su puesto y avisa a quien sale y a quien entra", async () => {
    await conv.responderDesignacion("ej-a", ID, "confirmada");
    await conv.responderDesignacion("ej-b", ID, "confirmada");
    getStore().assignments.set(ID, { S1_central_0: "ej-a", S1_lateral_0: "ej-c" });
    await conv.notificarDesignacion(ID, "apr-2", aprobada(antes));
    expect(Object.keys(await dataService.getDesignacionRespuestas(ID))).toEqual(["ej-a"]);
    expect(avisos("ej-a")).toEqual([]);
    expect(avisos("ej-b")).toEqual(["designacion-retirada"]);
    expect(avisos("ej-c")).toEqual(["designacion"]);
  });

  it("vuelve a preguntar a quien cambia de puesto y a quien dijo que no podía", async () => {
    await conv.responderDesignacion("ej-a", ID, "confirmada");
    await conv.responderDesignacion("ej-b", ID, "rechazada", "Examen");
    getStore().assignments.set(ID, { S1_lateral_1: "ej-a", S1_lateral_0: "ej-b" });
    await conv.notificarDesignacion(ID, "apr-2", aprobada(antes));
    expect(await dataService.getDesignacionRespuestas(ID)).toEqual({});
    expect([avisos("ej-a"), avisos("ej-b")]).toEqual([["designacion"], ["designacion"]]);
  });

  it("si la plantilla cambió entre medias, pregunta a todos: las horas pueden ser otras", async () => {
    await conv.responderDesignacion("ej-a", ID, "confirmada");
    await dataService.saveCompetitionTemplate(ID, [{ ...S1, horarioCompeticion: "16:00" }], "Nacional");
    await conv.notificarDesignacion(ID, "apr-2", aprobada(antes));
    expect(await dataService.getDesignacionRespuestas(ID)).toEqual({});
    expect(avisos("ej-a")).toEqual(["designacion"]);
  });

  it("si no se puede leer el historial, avisa igualmente y pregunta a todos", async () => {
    await conv.responderDesignacion("ej-a", ID, "confirmada");
    const espia = vi.spyOn(dataService, "getRosterHistory").mockRejectedValueOnce(new Error("corte"));
    await conv.notificarDesignacion(ID, "apr-2", aprobada(antes));
    espia.mockRestore();
    expect(await dataService.getDesignacionRespuestas(ID)).toEqual({});
    expect(avisos("ej-a")).toEqual(["designacion"]);
  });

  it("si la fecha se movió con la tarima reabierta, nadie queda confirmado para otro día", async () => {
    await conv.responderDesignacion("ej-a", ID, "confirmada");
    c.aprobacion = "Cambio por imprevisto";
    await patch({ fecha: addDaysIso(fecha, 7), fechaFin: addDaysIso(fecha, 7) });
    expect(avisos("ej-a")).toEqual([]);
    await conv.notificarDesignacion(ID, "apr-2", aprobada(antes));
    expect(await dataService.getDesignacionRespuestas(ID)).toEqual({});
    expect(avisos("ej-a")).toEqual(["designacion"]);
  });

  it("compara con la última aprobada, no con rechazadas ni con la propia", () => {
    const p = (id: string, status: ApprovalProposal["status"], reviewedAt: string): ApprovalProposal => ({ ...aprobada({}), id, status, reviewedAt });
    const lista = [p("a", "aprobado", "2026-01-01"), p("b", "aprobado", "2026-02-01"), p("c", "rechazado", "2026-03-01"), p("d", "aprobado", "2026-04-01")];
    expect(conv.aprobacionAnterior(lista, ID, "d")?.id).toBe("b");
    expect(conv.aprobacionAnterior(lista, "otro", "d")).toBeUndefined();
  });
});

describe("editar un campeonato aprobado", () => {
  it("cambiar fecha o sede avisa a los designados y vuelve a pedir confirmación", async () => {
    await conv.responderDesignacion("ej-a", ID, "confirmada");
    expect((await patch({ sede: "Toledo" })).status).toBe(200);
    expect(await dataService.getDesignacionRespuestas(ID)).toEqual({});
    expect(avisos("ej-a")).toEqual(["designacion-cambio"]);
    expect(getStore().notificaciones[0]!.cuerpo).toMatch(/Toledo.*Madrid/);
  });

  it("guardar sin cambiarlas, o cambiar solo el nombre, no molesta a nadie", async () => {
    await conv.responderDesignacion("ej-a", ID, "confirmada");
    await patch({ nombre: "Copa 2", sede: " Madrid ", fecha, fechaFin: fecha });
    expect(Object.keys(await dataService.getDesignacionRespuestas(ID))).toEqual(["ej-a"]);
    expect(avisos("ej-a")).toEqual([]);
  });

  it("en borrador no avisa", async () => {
    c.aprobacion = "Sin propuesta";
    await patch({ sede: "Toledo" });
    expect(avisos("ej-a")).toEqual([]);
  });

  it("no deja cambiar tipo ni zona con la tarima aprobada, y sí al reabrirla", async () => {
    expect((await patch({ tipo: "AEP-1" })).status).toBe(409);
    expect((await patch({ zona: "CANARIAS" })).status).toBe(409);
    expect((await patch({ tipo: "AEP-3", zona: "CENTRO" })).status).toBe(200);
    getStore().competitions.find((x) => x.id === ID)!.aprobacion = "Cambio por imprevisto";
    expect((await patch({ tipo: "AEP-1" })).status).toBe(200);
  });

  it("al eliminarlo, los designados saben que no tienen que ir", async () => {
    const res = await DELETE(req("DELETE"), ctx);
    await Promise.all(tareas.splice(0));
    expect(res.status).toBe(200);
    expect(avisos("ej-a")).toEqual(["designacion-retirada"]);
  });

  it("también si la tarima estaba reabierta: avisa a los de la última aprobada", async () => {
    c.aprobacion = "Cambio por imprevisto";
    getStore().assignments.set(ID, {});
    getStore().approvals.push(aprobada({ S1_central_0: "ej-b" }));
    await DELETE(req("DELETE"), ctx);
    await Promise.all(tareas.splice(0));
    expect(avisos("ej-b")).toEqual(["designacion-retirada"]);
  });
});

describe("datos en blanco o repetidos", () => {
  it("rechaza nombres y sedes en blanco", async () => {
    expect((await patch({ nombre: "   " })).status).toBe(400);
    expect((await patch({ sede: "" })).status).toBe(400);
    expect((await crearCampeonato(req("POST", { nombre: " ", tipo: "AEP-3", fecha, fechaFin: fecha, sede: "x", zona: "CENTRO" }))).status).toBe(400);
  });

  it("rechaza jueces sin nombre, con e-mail mal escrito o ya fichados", async () => {
    const alta = (extra: object) => crearJuez(req("POST", { zona: "CENTRO", nivel: "Regional", estado: "Activo", ...extra }));
    expect((await alta({ nombre: "  " })).status).toBe(400);
    expect((await alta({ nombre: "Ej Uno", email: "no-es-email" })).status).toBe(400);
    expect((await alta({ nombre: "Ej Únó", email: "" })).status).toBe(200);
    expect((await alta({ nombre: " ej  uno " })).status).toBe(409);
  });
});

describe("día de la sesión", () => {
  const t = (...dias: string[]) => dias.map((dia) => ({ dia }));
  it("dice la fecha real, no el texto de la plantilla", () => {
    expect(etiquetaDia("Sábado", t("Sábado"), { fecha: "2027-01-05", fechaFin: "2027-01-05" })).toMatch(/^Martes.*5 ene/);
    const finde = { fecha: "2027-01-16", fechaFin: "2027-01-17" };
    expect(etiquetaDia("DOM", t("SAB", "DOM"), finde)).toMatch(/^Domingo.*17 ene/);
  });
  it("si no encaja, usa el orden; y si tampoco, no inventa un día", () => {
    const jv = { fecha: "2027-01-14", fechaFin: "2027-01-15" };
    expect(etiquetaDia("Domingo", t("Sábado", "Domingo"), jv)).toMatch(/^Viernes.*15 ene/);
    expect(etiquetaDia("Sábado", t("Sábado"), jv)).toBe("");
    // Viernes y sábado con plantilla de sábado y domingo: los dos por orden.
    const vs = { fecha: "2027-01-15", fechaFin: "2027-01-16" };
    expect(etiquetaDia("Sábado", t("Sábado", "Domingo"), vs)).toMatch(/^Viernes/);
    expect(etiquetaDia("Domingo", t("Sábado", "Domingo"), vs)).toMatch(/^Sábado/);
    // Un solo día y plantilla de dos: solo se fecha el que coincide.
    const s = { fecha: "2027-01-16", fechaFin: "2027-01-16" };
    expect(etiquetaDia("Sábado", t("Sábado", "Domingo"), s)).toMatch(/^Sábado.*16 ene/);
    expect(etiquetaDia("Domingo", t("Sábado", "Domingo"), s)).toBe("");
    expect(etiquetaDia("Nuevo día", t("Nuevo día"), jv)).toBe("Nuevo día");
    expect(etiquetaDia(undefined, [], jv)).toBe("");
  });
});

describe("sancionar a un juez que ya está en una tarima", () => {
  const sancion = (dias: number) => ({
    id: "san-ej", refereeId: "ej-a", refereeName: "ej-a", fechaInicio: todayIso(), fechaFin: addDaysIso(todayIso(), dias),
  });
  const avisados = () => getStore().notificaciones.filter((n) => n.tipo === "designado-sancionado");

  it("si cae dentro de la sanción, avisa a la gestión y dice en qué campeonato", async () => {
    expect(await conv.avisarTarimasConSancionado(sancion(30))).toEqual(["Copa"]);
    expect(avisados().map((n) => n.userId).sort()).toEqual(["u-delegada", "u-nacional"]);
    expect(avisados()[0]?.href).toBe(`/competitions/${ID}`);
  });

  it("si no se puede leer el delegado, la gestión nacional se entera igual", async () => {
    delegados.mockRejectedValueOnce(new Error("corte"));
    expect(await conv.avisarTarimasConSancionado(sancion(30))).toEqual(["Copa"]);
    expect(avisados().map((n) => n.userId)).toEqual(["u-nacional"]);
  });

  it("si la sanción termina antes, no hay nada que sustituir", async () => {
    expect(await conv.avisarTarimasConSancionado(sancion(29))).toEqual([]);
    expect(avisados()).toEqual([]);
  });
});
