import { beforeEach, describe, expect, it, vi } from "vitest";
import { addDaysIso, todayIso } from "@/lib/business-date";
import type { ApprovalProposal, Competition, Referee, RosterSession } from "@/lib/types";

// Avisos que no salían: convocatoria cancelada o con una sesión menos, quien se
// apuntó y no entró en la tarima, y la respuesta a la propuesta del delegado.

delete process.env.NEXT_PUBLIC_SUPABASE_URL;
delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

vi.mock("@/server/destinatarios", async (original) => ({
  ...(await original<typeof import("@/server/destinatarios")>()),
  delegadosDeZona: async () => ["u-delegada"],
}));

const { getStore, setCompetitionTemplate } = await import("@/server/store");
const conv = await import("@/server/convocatorias");
const { dataService } = await import("@/server/services");

const sesion = (key: string): RosterSession => ({
  sesion: key, nombre: key, dia: "Sábado", categorias: [], horarioCompeticion: "10:00", horarioPesaje: "08:00",
  roles: [{ rol: "Central", key: "central", slots: 1 }], pesajeRoles: [],
});
const template = [sesion("S1"), sesion("S2")];
const nacional = { id: "n", nombre: "Nacional", role: "super_admin" as const };
const ID = "av-1";
let c: Competition;

const juez = (id: string): Referee => ({
  id, nombre: id, zona: "CENTRO", nivel: "Nacional", estado: "Activo", eventos: 0, ultimo: "", disp: true, iniciales: "J", userId: `u-${id}`,
});
const avisos = (userId: string) => getStore().notificaciones.filter((n) => n.userId === userId);
const tipos = (id: string) => avisos(`u-${id}`).map((n) => n.tipo).filter((t) => t !== "convocatoria-nueva");

beforeEach(() => {
  const s = getStore();
  const fecha = addDaysIso(todayIso(), 30);
  c = {
    id: ID, nombre: "Copa", tipo: "AEP-3", fecha, fechaFin: fecha, sede: "Madrid", sesiones: 2, requeridos: 2, confirmados: 0,
    estado: "Incompleto", aprobacion: "Aprobado", zona: "CENTRO",
  } as Competition;
  s.notificaciones = [];
  s.respuestas = new Map();
  s.convocatorias = [];
  s.competitions = [...s.competitions.filter((x) => x.id !== ID), c];
  s.referees = [...s.referees.filter((r) => !r.id.startsWith("av-")), juez("av-a"), juez("av-b"), juez("av-c")];
  setCompetitionTemplate(ID, template);
  s.assignments.set(ID, {});
});

async function lanzar(apuntados: Record<string, string>) {
  const convocatoria = await conv.crearConvocatoria(nacional, c, template, { sesiones: ["S1", "S2"], cierraEl: addDaysIso(todayIso(), 10) });
  for (const [refereeId, s] of Object.entries(apuntados)) {
    await dataService.insertInscripcion({ convocatoriaId: convocatoria.id, refereeId, sesion: s, createdAt: "" });
  }
  return convocatoria;
}

describe("cambios en la convocatoria", () => {
  it("cancelarla avisa a quien se había apuntado, y a nadie más", async () => {
    const antes = await lanzar({ "av-a": "S1" });
    const ahora = await conv.actualizarConvocatoria(antes, c, template, { estado: "cancelada" });
    await conv.notificarCambioDeConvocatoria(antes, ahora, c);
    expect(tipos("av-a")).toEqual(["convocatoria-cambio"]);
    expect(tipos("av-b")).toEqual([]);
  });

  it("cancelarla no le dice a un designado que ya no vaya", async () => {
    const antes = await lanzar({ "av-a": "S1", "av-b": "S2" });
    getStore().assignments.set(ID, { S1_central_0: "av-a" });
    const ahora = await conv.actualizarConvocatoria(antes, c, template, { estado: "cancelada" });
    await conv.notificarCambioDeConvocatoria(antes, ahora, c);
    expect([tipos("av-a"), tipos("av-b")]).toEqual([[], ["convocatoria-cambio"]]);
  });

  it("a quien está en una tarima sin aprobar no se le dice que libere la fecha", async () => {
    c.aprobacion = "Propuesta enviada";
    const antes = await lanzar({ "av-a": "S1" });
    getStore().assignments.set(ID, { S1_central_0: "av-a" });
    const ahora = await conv.actualizarConvocatoria(antes, c, template, { estado: "cancelada" });
    await conv.notificarCambioDeConvocatoria(antes, ahora, c);
    expect(tipos("av-a")).toEqual(["convocatoria-cambio"]);
    expect(getStore().notificaciones.find((n) => n.tipo === "convocatoria-cambio")?.cuerpo).toContain(
      "si te llega una designación",
    );
  });

  it("quitar una sesión avisa solo a los apuntados a ella", async () => {
    const antes = await lanzar({ "av-a": "S1", "av-b": "S2" });
    const ahora = await conv.actualizarConvocatoria(antes, c, template, { sesiones: ["S1"] });
    await conv.notificarCambioDeConvocatoria(antes, ahora, c);
    expect([tipos("av-a"), tipos("av-b")]).toEqual([[], ["convocatoria-cambio"]]);
  });

  it("cerrar el plazo no molesta a nadie", async () => {
    const antes = await lanzar({ "av-a": "S1" });
    const ahora = await conv.actualizarConvocatoria(antes, c, template, { estado: "cerrada" });
    await conv.notificarCambioDeConvocatoria(antes, ahora, c);
    expect(tipos("av-a")).toEqual([]);
  });
});

describe("al aprobar la tarima", () => {
  it("quien se apuntó y no entró lo sabe, una sola vez", async () => {
    await lanzar({ "av-a": "S1", "av-b": "S2" });
    getStore().assignments.set(ID, { S1_central_0: "av-a" });
    await conv.notificarDesignacion(ID, "apr-1");
    await conv.notificarDesignacion(ID, "apr-2");
    expect(tipos("av-a")).not.toContain("no-seleccionado");
    expect(tipos("av-b")).toEqual(["no-seleccionado"]);
    expect(tipos("av-c")).toEqual([]);
  });
});

describe("respuesta a la propuesta de tarima", () => {
  const propuesta = (extra: Partial<ApprovalProposal>): ApprovalProposal => ({
    id: "apr-9", competitionId: ID, competitionName: "Copa", zona: "CENTRO", submittedBy: "D", submittedById: "u-autor",
    submittedAt: "2026-01-01T00:00:00Z", reviewedAt: "2026-01-02T00:00:00Z", status: "rechazado", comment: "Falta un lateral", assignments: {}, ...extra,
  });

  it("llega a quien la envió, con el motivo", async () => {
    await conv.notificarPropuestaRevisada(propuesta({}), "n");
    expect(avisos("u-autor")[0]).toMatchObject({ tipo: "propuesta-revisada", cuerpo: "Falta un lateral", href: `/competitions/${ID}` });
  });

  it("sin autor conocido va al delegado de la zona, y nunca a quien la revisó", async () => {
    await conv.notificarPropuestaRevisada(propuesta({ submittedById: undefined }), "n");
    expect(avisos("u-delegada")).toHaveLength(1);
    await conv.notificarPropuestaRevisada(propuesta({ id: "apr-10", submittedById: "n" }), "n");
    expect(avisos("n")).toHaveLength(0);
  });
});
