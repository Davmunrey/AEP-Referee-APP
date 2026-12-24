import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyCompensationClaimPatch } from "@/lib/judge-compensation/claim-patch";
import { buildCompensationClaim } from "@/lib/judge-compensation/calculate";
import { buildHubSeasons } from "@/lib/judge-compensation/hub-season";
import {
  isPayable,
  preparePaymentPatch,
  statusAfterPaymentReversal,
} from "@/lib/judge-compensation/payment";
import type { CompensationClaim } from "@/lib/judge-compensation/types";

// Marcar una liquidación como pagada y deshacerlo desde la pantalla. Hasta
// ahora solo lo permitía la API, así que ninguna temporada se podía cerrar.

const claim = (over: Partial<CompensationClaim> = {}): CompensationClaim => ({
  ...buildCompensationClaim("cmp-c1-j1", {
    competitionId: "c1",
    refereeId: "j1",
    refereeName: "Ana Ruiz",
    tipo: "AEP-2",
    ambito: "nacional",
    fecha: "2026-03-21",
    fechaFin: "2026-03-22",
    dutyLines: [{ dutyType: "session", session: "S1", unitAmount: 30, quantity: 1, amount: 30, slotKeys: [] }],
    travelMode: "km_rate",
    distanceKmRoundTrip: 100,
    travelApproved: false,
    isCompetitionManager: false,
    competitionManagerPerDay: false,
    isComputerSetup: false,
    status: "borrador",
  }),
  ...over,
});

describe("reglas de marcar y deshacer", () => {
  it("sin km no se paga: el importe no es definitivo", () => {
    const sinKm = claim({ financialComplete: false });
    expect(isPayable(sinKm)).toBe(false);
    expect(() => preparePaymentPatch(sinKm, { status: "pagado" })).toThrow(
      expect.objectContaining({ status: 422, message: expect.stringMatching(/km de Ana Ruiz/) }),
    );
  });

  it("si el total ya no es el confirmado en pantalla, no se marca", () => {
    expect(() => preparePaymentPatch(claim(), { status: "pagado", expectedTotalAmount: 40 })).toThrow(
      expect.objectContaining({ status: 409, message: expect.stringMatching(/43€, no 40€/) }),
    );
    expect(() => preparePaymentPatch(claim(), { status: "pagado", expectedTotalAmount: 43 })).not.toThrow();
  });

  it("no se cambia el importe y se paga en la misma petición, ni se paga una rechazada", () => {
    expect(() => preparePaymentPatch(claim(), { status: "pagado", distanceKmRoundTrip: null })).toThrow(
      expect.objectContaining({ status: 422 }),
    );
    expect(() => preparePaymentPatch(claim({ status: "rechazado" }), { status: "pagado" })).toThrow(
      expect.objectContaining({ status: 409 }),
    );
  });

  it("deshacer deja escrito qué se pagó, quién y quién lo deshizo", () => {
    const pagada = claim({
      status: "pagado",
      reviewedAt: "2026-04-01T10:00:00Z",
      reviewedBy: "Marta",
      reviewComment: "Transferencia 12",
    });
    const patch = preparePaymentPatch(pagada, { status: "borrador" }, { actor: "Luis", now: "2026-04-02T10:00:00Z" });
    expect(patch.reviewComment).toBe(
      "Transferencia 12\nPago de 43€ marcado el 1 abr 2026 por Marta, deshecho el 2 abr 2026 por Luis.",
    );
  });

  it("fuera de tarima vuelve a aprobada: recalcular borraría un borrador", () => {
    expect(statusAfterPaymentReversal({ offRoster: true })).toBe("aprobado");
    expect(statusAfterPaymentReversal({})).toBe("borrador");
  });

  it("un cambio de estado no recalcula la cifra guardada", () => {
    const guardada = claim({ totalAmount: 99, offRoster: true });
    expect(applyCompensationClaimPatch(guardada, { status: "pagado" }, { actor: "Marta" })).toMatchObject({
      totalAmount: 99,
      offRoster: true,
      status: "pagado",
      reviewedBy: "Marta",
    });
  });

  it("con un juez pagado y otro sin guardar, el campeonato sigue sin cerrar", () => {
    const row = { fecha: "2025-02-01", hasJudges: true, hasClaims: true, hasOpenClaims: false };
    const abiertos = (hasUnsavedJudges: boolean) =>
      buildHubSeasons([{ ...row, hasUnsavedJudges }], 2026, 2026).seasons.find((s) => s.year === 2025)?.openCompetitions;
    expect(abiertos(true)).toBe(1);
    expect(abiertos(false)).toBe(0);
  });
});

// ── Supabase ────────────────────────────────────────────────────────────────
type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
let writes: { table: string; op: string; row: Row; eq: [string, unknown][] }[] = [];
let failLines = false;

function query(table: string) {
  let op = "select";
  let payload: Row = {};
  const eq: [string, unknown][] = [];
  let inFilter: [string, unknown[]] | null = null;
  const run = () => {
    const match = (r: Row) => eq.every(([c, v]) => r[c] === v) && (!inFilter || inFilter[1].includes(r[inFilter[0]]));
    if (op === "select") {
      return { data: (tables[table] ?? []).filter(match), error: null };
    }
    if (failLines && table === "judge_compensation_duty_lines") return { data: null, error: { message: "timeout" } };
    writes.push({ table, op, row: payload, eq });
    if (op === "insert") (tables[table] ??= []).push(payload);
    if (op === "update") {
      const hit = (tables[table] ?? []).filter(match);
      hit.forEach((r) => Object.assign(r, payload));
      return { data: hit, error: null };
    }
    return { data: [], error: null };
  };
  const one = async () => {
    const { data, error } = run();
    return { data: (data as Row[])?.[0] ?? null, error };
  };
  const set = (o: string) => (row: Row) => ((op = o), (payload = row ?? {}), q);
  const q: Record<string, unknown> = {
    select: () => q,
    update: set("update"),
    insert: set("insert"),
    upsert: set("upsert"),
    delete: set("delete"),
    eq: (c: string, v: unknown) => (eq.push([c, v]), q),
    in: (c: string, v: unknown[]) => ((inFilter = [c, v]), q),
    order: () => q,
    limit: () => q,
    range: async () => run(),
    single: one,
    maybeSingle: one,
    then: (ok: (r: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, ko),
  };
  return q;
}
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: query }) }));
const { compensationService } = await import("@/server/services/supabase-compensation");

const AT = "2026-03-01T10:00:00.000Z";
const claimRow = (id: string, status: string, over: Row = {}): Row => ({
  id: `cmp-c1-${id}`,
  competition_id: "c1",
  referee_id: id,
  referee_name: "Ana Ruiz",
  status,
  travel_mode: "none",
  total_amount: 77,
  updated_at: AT,
  ...over,
});

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  writes = [];
  failLines = false;
  for (const k of Object.keys(tables)) delete tables[k];
  tables.competitions = [
    {
      id: "c1", nombre: "Copa", tipo: "AEP-2", fecha: "2026-03-21", fecha_fin: "2026-03-21", sede: "Madrid", zona: "CENTRO",
      template: [{ sesion: "S1", nombre: "Sesión 1", dia: "Sábado", categorias: [], roles: [{ rol: "Juez Central", slots: 1, key: "central" }], pesajeRoles: [] }],
    },
  ];
  tables.roster_assignments = [{ competition_id: "c1", slot_key: "S1_central_0", referee_id: "j1", flags: {} }];
  tables.referees = ["j1", "j2"].map((id) => ({ id, nombre: "Ana Ruiz", zona: "CENTRO", nivel: "Nacional", estado: "Activo" }));
  tables.judge_compensation_claims = [];
  tables.judge_compensation_duty_lines = [];
});

const claimWrites = () => writes.filter((w) => w.table === "judge_compensation_claims");

describe("marcar como pagada (Supabase)", () => {
  it("guarda el desglose antes que el estado, encadenando el testigo", async () => {
    tables.judge_compensation_claims = [claimRow("j1", "borrador")];
    const pagada = await compensationService.updateClaim("c1", "j1", { status: "pagado" }, "Marta");
    expect(pagada).toMatchObject({ status: "pagado", reviewedBy: "Marta" });
    expect(writes.map((w) => `${w.table}.${w.op}`)).toEqual([
      "judge_compensation_claims.update",
      "judge_compensation_duty_lines.upsert",
      "judge_compensation_claims.update",
    ]);
    const [antes, despues] = claimWrites();
    expect(antes!.row).toMatchObject({ status: "borrador", reviewed_by: null });
    expect(antes!.eq).toContainEqual(["updated_at", AT]);
    expect(despues!.row).toMatchObject({ status: "pagado", reviewed_by: "Marta" });
    expect(despues!.eq).toContainEqual(["updated_at", antes!.row.updated_at]);
  });

  it("si el desglose no se guarda, no queda pagada", async () => {
    tables.judge_compensation_claims = [claimRow("j1", "borrador")];
    failLines = true;
    await expect(compensationService.updateClaim("c1", "j1", { status: "pagado" })).rejects.toThrow(/conceptos/);
    expect(claimWrites().map((w) => w.row.status)).toEqual(["borrador"]);
  });

  it("marcarla dos veces conserva el sello de la primera", async () => {
    tables.judge_compensation_claims = [claimRow("j1", "pagado", { reviewed_by: "Marta" })];
    const otra = await compensationService.updateClaim("c1", "j1", { status: "pagado", expectedTotalAmount: 1 }, "Luis");
    expect(otra?.reviewedBy).toBe("Marta");
    expect(writes).toEqual([]);
  });

  it("la pagada enseña lo que se pagó, y al deshacer vuelve a seguir a la tarima", async () => {
    tables.judge_compensation_claims = [claimRow("j1", "pagado")];
    expect((await compensationService.getSummary("c1")).claims[0]!.totalAmount).toBe(77);
    const abierta = await compensationService.updateClaim("c1", "j1", { status: "borrador" }, "Luis");
    expect(abierta!.totalAmount).not.toBe(77);
    expect(abierta).toMatchObject({ status: "borrador", reviewedBy: undefined });
    expect(abierta!.reviewComment).toMatch(/^Pago de 77€, deshecho el .* por Luis\.$/);
  });

  it("fuera de tarima se puede cerrar con su cifra guardada, pero no cambiarla", async () => {
    tables.judge_compensation_claims = [claimRow("j2", "aprobado")];
    expect(await compensationService.updateClaim("c1", "j2", { travelMode: "none", status: "pagado" })).toBeUndefined();
    expect(writes).toEqual([]);
    expect(await compensationService.updateClaim("c1", "j2", { status: "pagado" })).toMatchObject({
      status: "pagado",
      totalAmount: 77,
      offRoster: true,
    });
  });

  it("recalcular no pisa un pago marcado mientras tanto", async () => {
    tables.judge_compensation_claims = [claimRow("j1", "borrador")];
    await compensationService.recalculate("c1");
    expect(claimWrites()[0]!.op).toBe("update");
    expect(claimWrites()[0]!.eq).toContainEqual(["updated_at", AT]);
  });
});
