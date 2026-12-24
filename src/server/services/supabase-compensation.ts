// Submódulos concretos en vez del barrel: el índice re-exporta receipt-pdf
// (→ pdfkit), que se cargaba en el cold start de TODAS las rutas API vía el
// grafo de dataService aunque solo la ruta de export lo usa.
import { buildCompensationClaim } from "@/lib/judge-compensation/calculate";
import {
  fetchDrivingDistanceKm,
  geocodeAddress,
  osmThrottle,
} from "@/lib/judge-compensation/osm-distance";
import {
  applyCompensationClaimPatch,
  changesAmount,
  touchesPaidAmount,
  type CompensationClaimPatch,
} from "@/lib/judge-compensation/claim-patch";
import {
  freezePaidClaim,
  isPaymentPatch,
  isPaymentReversalPatch,
  preparePaymentPatch,
} from "@/lib/judge-compensation/payment";
import { mapWithConcurrency } from "@/lib/async-pool";
import { CompensationClaimPaidError } from "@/lib/competitions/service-types";
import type { CompensationHubSummary } from "@/lib/judge-compensation/hub-types";
import { buildHubSummary } from "@/lib/judge-compensation/hub";
import {
  buildHubSeasons,
  hubSeasonRange,
  OPEN_CLAIM_STATUSES,
  resolveHubSeason,
  type HubSeasonRow,
} from "@/lib/judge-compensation/hub-season";
import type {
  CompensationClaim,
  CompetitionCompensationSummary,
} from "@/lib/judge-compensation/types";
import {
  CompensationClaimConflictError,
  CompensationSyncError,
} from "@/lib/competitions/service-types";
import { discardableOrphanClaimIds } from "@/lib/judge-compensation/orphans";
import { zoneScopeOf } from "@/lib/zone-scope";
import type { Competition, Referee, RosterSession, SessionUser } from "@/lib/types";
import {
  claimToDbRow,
  mapCompensationClaimRow,
  mapCompensationDutyLine,
} from "@/server/db/mappers";
import {
  buildClaimInputFromRoster,
  summarizeCompensation,
} from "./compensation-helpers";
import { competitionService } from "./supabase-competitions";
import { refereeService } from "./supabase-referees";
import { rosterService } from "./supabase-roster";
import { loadSeasonCompetitions } from "./supabase-seasons";
import {
  db,
  fetchAllPagesOf,
  fetchAllRowsIn,
  hasCompensationOverrideColumn,
  hasRefereeDomicilioGeoColumns,
} from "./supabase-helpers";

/** Estado y sello de antes de pagar, para la primera de las dos escrituras. */
function unpaidStamp(claim: CompensationClaim) {
  const { status, submittedAt, reviewedAt, reviewedBy } = claim;
  return { status, submittedAt, reviewedAt, reviewedBy };
}

const CLAIM_CONFLICT =
  "Otra persona guardó esta liquidación mientras la editabas. Actualiza la pantalla para no pisar su cambio.";

function claimId(competitionId: string, refereeId: string): string {
  return `cmp-${competitionId}-${refereeId}`;
}

function dutyLineId(claimIdValue: string, index: number): string {
  return `${claimIdValue}-dl-${index}`;
}

async function loadDutyLinesByClaim(
  claimIds: string[],
): Promise<Map<string, ReturnType<typeof mapCompensationDutyLine>[]>> {
  const map = new Map<string, ReturnType<typeof mapCompensationDutyLine>[]>();
  // Sin paginar ni trocear el `.in()`, un hub con muchas competiciones perdía
  // líneas de servicio en silencio (PostgREST corta en 1000 filas) y las
  // liquidaciones salían con importes de menos.
  for (const row of await fetchAllRowsIn("judge_compensation_duty_lines", "claim_id", claimIds)) {
    const cid = String(row.claim_id);
    const lines = map.get(cid) ?? [];
    lines.push(mapCompensationDutyLine(row));
    map.set(cid, lines);
  }
  return map;
}

async function loadStoredClaims(
  competitionId: string,
  competition: Competition,
): Promise<{ stored: Map<string, CompensationClaim>; updatedAt: Map<string, string> }> {
  const supabase = db();
  const { data, error } = await supabase
    .from("judge_compensation_claims")
    .select("*")
    .eq("competition_id", competitionId);
  // Tragarse el error era pérdida de dinero, no una pantalla vacía: el resumen
  // se reconstruía desde la tarima como si nunca se hubiera guardado nada, y
  // `recalculate` escribía encima esas liquidaciones recién nacidas —borrador,
  // sin km, sin overrides— sobre las reales, incluidas las ya pagadas.
  if (error) throw new Error(`judge_compensation_claims: ${error.message}`);
  const rows = data ?? [];
  const dutyMap = await loadDutyLinesByClaim(rows.map((r) => String((r as Record<string, unknown>).id)));
  const result = new Map<string, CompensationClaim>();
  const updatedAt = new Map<string, string>();
  for (const row of rows) {
    const rec = row as Record<string, unknown>;
    const id = String(rec.id);
    const claim = mapCompensationClaimRow(rec, dutyMap.get(id) ?? [], competition);
    result.set(String(rec.referee_id), claim);
    updatedAt.set(String(rec.referee_id), String(rec.updated_at));
  }
  return { stored: result, updatedAt };
}

function assignedRefereeIds(assignments: Record<string, string>): string[] {
  return [...new Set(Object.values(assignments).filter(Boolean))];
}

function mergeClaimFromRoster(input: {
  competition: Competition;
  referee: Referee;
  template: import("@/lib/types").RosterSession[];
  assignments: Record<string, string>;
  existing?: CompensationClaim;
  /** Rehace también una pagada, para partir de ahí al deshacer el pago. */
  live?: boolean;
}): CompensationClaim {
  const id = input.existing?.id ?? claimId(input.competition.id, input.referee.id);
  const claimInput = buildClaimInputFromRoster({
    competition: input.competition,
    referee: input.referee,
    template: input.template,
    assignments: input.assignments,
    existing: input.existing,
  });
  const live = buildCompensationClaim(id, claimInput, {
    submittedAt: input.existing?.submittedAt,
    reviewedAt: input.existing?.reviewedAt,
    reviewedBy: input.existing?.reviewedBy,
  });
  return input.existing?.status === "pagado" && !input.live
    ? freezePaidClaim(input.existing, live)
    : live;
}

async function persistClaim(
  claim: CompensationClaim,
  options?: {
    syncDutyLines?: boolean;
    /**
     * Compare-and-set sobre `updated_at`: la escritura solo gana si la fila
     * sigue como se leyó. `null` significa «no había fila»: entonces la
     * escritura tiene que ser un alta, y que ya exista es también un conflicto.
     */
    expectedUpdatedAt?: string | null;
  },
): Promise<string> {
  const supabase = db();
  const row = claimToDbRow(claim);
  // claimToDbRow es síncrona y no puede sondar el esquema; la columna de override
  // (migración 034) se añade aquí solo si existe, para no romper el upsert cuando
  // la migración aún no está aplicada.
  if (await hasCompensationOverrideColumn()) {
    row.travel_amount_override = claim.travelAmountOverride ?? null;
  }

  if (options?.expectedUpdatedAt !== undefined) {
    if (options.expectedUpdatedAt === null) {
      // No había fila: un alta. Si alguien la creó entre medias, el UNIQUE
      // (competition_id, referee_id) la rechaza y eso es el conflicto.
      const { error: insertError } = await supabase
        .from("judge_compensation_claims")
        .insert(row);
      if (insertError) {
        if (insertError.code === "23505") throw new CompensationClaimConflictError(CLAIM_CONFLICT);
        throw new Error(insertError.message);
      }
    } else {
      const { data: claimed, error: updateError } = await supabase
        .from("judge_compensation_claims")
        .update(row)
        .eq("id", claim.id)
        .eq("updated_at", options.expectedUpdatedAt)
        .select("id");
      if (updateError) throw new Error(updateError.message);
      if (!claimed || claimed.length === 0) {
        throw new CompensationClaimConflictError(CLAIM_CONFLICT);
      }
    }
  } else {
    const { error } = await supabase.from("judge_compensation_claims").upsert(row);
    if (error) throw new Error(error.message);
  }

  // El testigo para una segunda escritura encadenada.
  const savedAt = String(row.updated_at);
  if (options?.syncDutyLines === false) return savedAt;

  // Los conceptos se reescriben encima de los que había, y solo al final se
  // retira lo que sobra. Antes se borraba la tabla entera del juez SIN mirar
  // el resultado y luego se insertaba: si el borrado fallaba —y `supabase-js`
  // no lanza, devuelve `error`— las líneas viejas sobrevivían con la cabecera
  // ya guardada. O el insert chocaba contra su propia clave primaria (los ids
  // son deterministas) y la liquidación se quedaba a medias, o, cuando el
  // recálculo dejaba al juez sin conceptos, no se insertaba nada y el recibo
  // seguía enseñando importes que la cabecera ya no cuenta.
  const lines = claim.dutyLines.map((line, index) => ({
    id: dutyLineId(claim.id, index),
    claim_id: claim.id,
    duty_type: line.dutyType,
    session_label: line.session,
    role_key: line.roleKey ?? null,
    role_label: line.roleLabel ?? null,
    unit_amount: line.unitAmount,
    quantity: line.quantity,
    amount: line.amount,
    slot_keys: line.slotKeys,
  }));

  const { data: previas, error: previasError } = await supabase
    .from("judge_compensation_duty_lines")
    .select("id")
    .eq("claim_id", claim.id);
  if (previasError) {
    console.error("[compensation.dutyLines.read]", claim.id, previasError.message);
    throw new CompensationSyncError(
      "No se pudieron leer los conceptos de la liquidación. Vuelve a intentarlo.",
    );
  }

  if (lines.length > 0) {
    const { error: lineError } = await supabase.from("judge_compensation_duty_lines").upsert(lines);
    if (lineError) {
      console.error("[compensation.dutyLines.upsert]", claim.id, lineError.message);
      throw new CompensationSyncError(
        "No se pudieron guardar los conceptos de la liquidación. Vuelve a intentarlo.",
      );
    }
  }

  const vigentes = new Set(lines.map((l) => l.id));
  const sobrantes = (previas ?? [])
    .map((r) => String((r as { id: unknown }).id))
    .filter((id) => !vigentes.has(id));
  if (sobrantes.length > 0) {
    const { error: purgeError } = await supabase
      .from("judge_compensation_duty_lines")
      .delete()
      .in("id", sobrantes);
    if (purgeError) {
      console.error("[compensation.dutyLines.purge]", claim.id, purgeError.message);
      throw new CompensationSyncError(
        "La liquidación se guardó, pero conceptos que ya no le corresponden siguen en la base. Revísala antes de aprobarla.",
      );
    }
  }
  return savedAt;
}

interface LoadedClaim {
  claim: CompensationClaim;
  /** La liquidación rehecha desde la tarima, aunque esté pagada. */
  live: CompensationClaim;
  storedUpdatedAt: string | null;
}

async function loadMergedClaimForReferee(
  competitionId: string,
  refereeId: string,
  options?: { includeOffRoster?: boolean },
): Promise<LoadedClaim | undefined> {
  // Todo en un solo viaje. Antes eran cuatro en fila: el campeonato, luego la
  // tarima (que volvía a leer el campeonato, su plantilla y las asignaciones),
  // luego juez y fila guardada, y por último sus conceptos. Cada km o casilla
  // de la pantalla pagaba esa cadena antes de escribir. El id de la
  // liquidación es determinista, así que la fila se pide sin esperar a nada.
  const id = claimId(competitionId, refereeId);
  const [withRoster, referee, claimRow] = await Promise.all([
    competitionService.getCompetitionWithRoster(competitionId),
    refereeService.getReferee(refereeId),
    db().from("judge_compensation_claims").select("*").eq("id", id).maybeSingle(),
  ]);
  // Antes el error de esta lectura se ignoraba: la fusión partía de «no hay
  // nada guardado» y el compare-and-set, con un testigo leído aparte, podía
  // pisar la liquidación real —pagada incluida— con un borrador nuevo.
  if (claimRow.error) throw new Error(`judge_compensation_claims: ${claimRow.error.message}`);
  if (!withRoster) return undefined;
  const { competition, roster } = withRoster;
  const row = claimRow.data as Record<string, unknown> | null;
  const offRoster = !assignedRefereeIds(roster.assignments).includes(refereeId);
  if (offRoster && !(options?.includeOffRoster && row)) return undefined;
  if (!referee) return undefined;

  // Los conceptos guardados solo cuentan si está pagada o fuera de tarima: en
  // las demás, `mergeClaimFromRoster` los rehace siempre desde la tarima.
  const conConceptos = row && (offRoster || row.status === "pagado");
  const lines = conConceptos ? ((await loadDutyLinesByClaim([id])).get(id) ?? []) : [];
  const existing = row ? mapCompensationClaimRow(row, lines, competition) : undefined;
  if (offRoster && existing) {
    const claim = { ...existing, offRoster: true };
    return { claim, live: claim, storedUpdatedAt: String(row!.updated_at) };
  }

  const merge = {
    competition,
    referee,
    template: roster.template,
    assignments: roster.assignments,
    existing,
  };
  return {
    claim: mergeClaimFromRoster(merge),
    live: mergeClaimFromRoster({ ...merge, live: true }),
    // La marca de la MISMA lectura sobre la que se construye el cambio: es el
    // testigo del compare-and-set. `null` = todavía no existe fila guardada.
    storedUpdatedAt: row ? String(row.updated_at) : null,
  };
}

async function loadStoredClaimsBatch(
  competitions: Competition[],
): Promise<Map<string, Map<string, CompensationClaim>>> {
  const byComp = new Map<string, Map<string, CompensationClaim>>();
  if (competitions.length === 0) return byComp;

  const compIds = competitions.map((c) => c.id);
  const compById = new Map(competitions.map((c) => [c.id, c]));
  const claimRows = await fetchAllRowsIn("judge_compensation_claims", "competition_id", compIds);

  // Sin conceptos: el hub solo usa totales, km y estado. Los de los jueces en
  // tarima los rehace `mergeClaimFromRoster` desde la plantilla, y los de las
  // liquidaciones fuera de tarima no entran en ningún total (salen de la
  // fila). Leerlos era descargar todo el histórico de líneas, troceado en
  // serie detrás de las cabeceras, en cada visita al hub.
  for (const row of claimRows) {
    const rec = row;
    const compId = String(rec.competition_id);
    const comp = compById.get(compId);
    if (!comp) continue;
    const claim = mapCompensationClaimRow(rec, [], comp);
    const bucket = byComp.get(compId) ?? new Map<string, CompensationClaim>();
    bucket.set(String(rec.referee_id), claim);
    byComp.set(compId, bucket);
  }
  return byComp;
}

/**
 * Una fila mínima por campeonato de todas las temporadas: fecha y si tiene
 * jueces, liquidaciones y liquidaciones abiertas. Cada incrustación va con
 * `limit(1)`: importa si existe alguna, no cuáles.
 */
async function loadHubSeasonRows(user: SessionUser): Promise<HubSeasonRow[]> {
  const scope = zoneScopeOf(user);
  if (scope.kind === "unresolved") return [];
  let query = db()
    .from("competitions")
    .select(
      "id, fecha, roster_assignments(competition_id), claims:judge_compensation_claims(status), open_claims:judge_compensation_claims(status)",
    )
    .in("open_claims.status", [...OPEN_CLAIM_STATUSES])
    .limit(1, { referencedTable: "roster_assignments" })
    .limit(1, { referencedTable: "claims" })
    .limit(1, { referencedTable: "open_claims" })
    .order("fecha")
    .order("id");
  if (scope.kind === "zone") query = query.eq("zona", scope.code);
  const rows = await fetchAllPagesOf<Record<string, unknown>>("competitions", (from, to) =>
    query.range(from, to),
  );
  const some = (value: unknown) => Array.isArray(value) && value.length > 0;
  // Pagar a un juez guarda solo su liquidación: con las guardadas todas
  // cerradas puede faltar aún la de sus compañeros. Se miran solo esos
  // campeonatos, porque hay que comparar juez a juez.
  const porComprobar = rows
    .filter((r) => some(r.roster_assignments) && some(r.claims) && !some(r.open_claims))
    .map((r) => String(r.id));
  const incompletos = new Set<string>();
  for (const row of await fetchAllRowsIn(
    "competitions",
    "id",
    porComprobar,
    "id",
    "id, roster_assignments(referee_id), claims:judge_compensation_claims(referee_id)",
  )) {
    const ids = (value: unknown) =>
      ((value ?? []) as { referee_id: unknown }[]).map((r) => String(r.referee_id));
    const conLiquidacion = new Set(ids(row.claims));
    if (ids(row.roster_assignments).some((refereeId) => !conLiquidacion.has(refereeId))) {
      incompletos.add(String(row.id));
    }
  }
  return rows.map((row) => ({
    fecha: String(row.fecha),
    hasJudges: some(row.roster_assignments),
    hasClaims: some(row.claims),
    hasOpenClaims: some(row.open_claims),
    hasUnsavedJudges: incompletos.has(String(row.id)),
  }));
}

function buildSummaryInMemory(
  competition: Competition,
  template: RosterSession[],
  assignments: Record<string, string>,
  stored: Map<string, CompensationClaim>,
  refereesById: Map<string, Referee>,
): CompetitionCompensationSummary {
  const refereeIds = assignedRefereeIds(assignments);

  const claims: CompensationClaim[] = [];
  for (const refereeId of refereeIds) {
    const referee = refereesById.get(refereeId);
    if (!referee) continue;
    claims.push(
      mergeClaimFromRoster({
        competition,
        referee,
        template,
        assignments,
        existing: stored.get(refereeId),
      }),
    );
  }

  // Liquidaciones de jueces que ya no están en la tarima. El resumen solo
  // recorría los asignados, así que una sustitución posterior a guardar la
  // liquidación la hacía desaparecer de la pantalla y del total — incluido el
  // dinero ya marcado como pagado. Se muestran al final y marcadas: esconder
  // un importe registrado es peor que enseñarlo fuera de sitio.
  const enRoster = new Set(refereeIds);
  for (const [refereeId, claim] of stored) {
    if (!enRoster.has(refereeId)) claims.push({ ...claim, offRoster: true });
  }

  if (claims.length === 0) return emptySummary(competition.id);
  return summarizeCompensation(competition, claims, refereesById);
}

async function buildSummary(competitionId: string): Promise<CompetitionCompensationSummary> {
  // Campeonato, plantilla y asignaciones salen de una sola pareja de
  // consultas, en paralelo con las liquidaciones guardadas (su id no depende
  // de nada). Antes eran cuatro pasos en fila que leían la fila del
  // campeonato dos veces y las asignaciones otras dos.
  const [withRoster, claimsRes] = await Promise.all([
    competitionService.getCompetitionWithRoster(competitionId),
    db().from("judge_compensation_claims").select("*").eq("competition_id", competitionId),
  ]);
  // El «no existe» manda sobre un fallo de las liquidaciones, como cuando
  // estas solo se leían después de encontrar el campeonato.
  if (!withRoster) return emptySummary(competitionId);
  // Tragarse el error era pérdida de dinero, no una pantalla vacía: ver
  // `loadStoredClaims`.
  if (claimsRes.error) throw new Error(`judge_compensation_claims: ${claimsRes.error.message}`);
  const {
    competition,
    roster: { template: tpl, assignments },
  } = withRoster;
  const refereeIds = assignedRefereeIds(assignments);
  const enRoster = new Set(refereeIds);
  const rows = (claimsRes.data ?? []) as Record<string, unknown>[];
  // Solo las liquidaciones pagadas o fuera de tarima conservan sus conceptos
  // guardados; las demás los rehace `mergeClaimFromRoster` desde la plantilla. Lo normal
  // es que no haya ninguna y `fetchAllRowsIn` no consulte nada.
  const storedLinesClaimIds = rows
    .filter((r) => r.status === "pagado" || !enRoster.has(String(r.referee_id)))
    .map((r) => String(r.id));
  // Sin el corte previo por tarima vacía: si se vació la tarima después de
  // guardar liquidaciones, seguían existiendo y había que enseñarlas.
  const [refereesById, dutyMap] = await Promise.all([
    refereeService.getRefereesByIds(refereeIds),
    loadDutyLinesByClaim(storedLinesClaimIds),
  ]);
  const stored = new Map<string, CompensationClaim>();
  for (const rec of rows) {
    const id = String(rec.id);
    stored.set(String(rec.referee_id), mapCompensationClaimRow(rec, dutyMap.get(id) ?? [], competition));
  }
  return buildSummaryInMemory(competition, tpl, assignments, stored, refereesById);
}

function emptySummary(competitionId: string): CompetitionCompensationSummary {
  return {
    competitionId,
    claims: [],
    grandTotal: 0,
    provisionalTotal: 0,
    readiness: {
      venueReady: false,
      allTravelResolved: true,
      pendingTravelReferees: [],
      missingDomicilioReferees: [],
      issues: [],
      readyForExport: false,
    },
  };
}

export const compensationService = {
  getSummary: buildSummary,

  recalculate: async (competitionId: string): Promise<CompetitionCompensationSummary> => {
    const competition = await competitionService.getCompetition(competitionId);
    if (!competition) return emptySummary(competitionId);

    const roster = await rosterService.getRoster(competitionId, competitionService.getCompetition);
    if (!roster) return emptySummary(competitionId);
    const refereeIds = assignedRefereeIds(roster.assignments);
    const [{ stored, updatedAt }, refereesById] = await Promise.all([
      loadStoredClaims(competitionId, competition),
      refereeService.getRefereesByIds(refereeIds),
    ]);
    // Cada liquidación es independiente de las demás y guardarla cuesta tres o
    // cuatro viajes a la base (cabecera, lectura y escritura de conceptos). En
    // serie, una tarima de 27 jueces sumaba un centenar de viajes uno detrás de
    // otro; con un tope de seis a la vez el recálculo tarda una fracción.
    const conJuez = refereeIds.filter((id) => refereesById.has(id));
    const claims = await mapWithConcurrency(conJuez, 6, async (refereeId) => {
      const referee = refereesById.get(refereeId)!;
      const existing = stored.get(refereeId);
      // Una liquidación pagada no se recalcula: su importe ya salió de la
      // cuenta, y reescribirla saltaba el candado que impide cambiar la cifra
      // de un pago hecho (`touchesPaidAmount`).
      if (existing?.status === "pagado") return existing;
      const claim = mergeClaimFromRoster({
        competition,
        referee,
        template: roster.template,
        assignments: roster.assignments,
        // Recalcular cambia los importes, así que una aprobación anterior ya no
        // cubre la cifra nueva y la liquidación vuelve a borrador.
        existing: existing ? { ...existing, status: "borrador" } : undefined,
      });
      // Con testigo: si alguien la marcó como pagada mientras se recalculaba,
      // escribir encima la devolvía a borrador sin dejar rastro del pago.
      await persistClaim(claim, { expectedUpdatedAt: updatedAt.get(refereeId) ?? null });
      return claim;
    });

    const activeIds = new Set(claims.map((c) => c.refereeId));
    const supabase = db();
    // Antes se borraba toda liquidación huérfana sin mirar el estado, incluida
    // la pagada o aprobada de un juez sustituido. Ver `discardableOrphanClaimIds`.
    // Una sola consulta, no una por huérfana.
    const huerfanas = discardableOrphanClaimIds(stored, activeIds);
    if (huerfanas.length > 0) {
      const { error: huerfanaError } = await supabase
        .from("judge_compensation_claims")
        .delete()
        .in("id", huerfanas);
      // No aborta el recálculo —lo que queda es un borrador de un juez que ya
      // no está, no una cifra mal—, pero se registra: si el borrado falla
      // siempre, el hub acumula liquidaciones fantasma sin que nadie lo vea.
      if (huerfanaError) {
        console.error("[compensation.huerfana]", huerfanas.join(","), huerfanaError.message);
      }
    }

    return summarizeCompensation(competition, claims, refereesById);
  },

  updateClaim: async (
    competitionId: string,
    refereeId: string,
    patch: CompensationClaimPatch,
    // Quién mueve la liquidación: se sella en reviewed_by/reviewed_at al
    // aprobar, rechazar o pagar. Sin él la columna se quedaba vacía.
    actor?: string,
  ): Promise<CompensationClaim | undefined> => {
    // El testigo del compare-and-set (`updated_at` de la fila) llega en la
    // misma lectura que la liquidación sobre la que se aplica el cambio; antes
    // era una consulta previa aparte, un viaje más en cada edición.
    // Un juez fuera de tarima no tiene funciones desde las que rehacer su
    // importe: su liquidación solo se cierra o se reabre.
    const loaded = await loadMergedClaimForReferee(competitionId, refereeId, {
      includeOffRoster: patch.status !== undefined && !changesAmount(patch),
    });
    if (!loaded) return undefined;
    const existing = loaded.claim;

    if (touchesPaidAmount(existing, patch)) throw new CompensationClaimPaidError();
    // Dos personas marcando a la vez: ya está hecho, y conserva el sello de la primera.
    if (existing.status === "pagado" && patch.status === "pagado") return existing;
    const prepared = preparePaymentPatch(existing, patch, { actor });
    // Al deshacer un pago la liquidación vuelve a seguir a la tarima.
    const base = isPaymentReversalPatch(existing, patch) ? loaded.live : existing;
    const claim = applyCompensationClaimPatch(base, prepared, { actor });

    let expectedUpdatedAt = loaded.storedUpdatedAt;
    if (isPaymentPatch(existing, patch) && !existing.offRoster) {
      // Primero los conceptos y solo después el estado: si guardar el desglose
      // falla, no queda un pago congelado sin nada que lo explique.
      expectedUpdatedAt = await persistClaim({ ...claim, ...unpaidStamp(existing) }, { expectedUpdatedAt });
    }
    await persistClaim(claim, { syncDutyLines: false, expectedUpdatedAt });
    return claim;
  },

  calculateDistance: async (
    competitionId: string,
    refereeId: string,
  ): Promise<CompensationClaim | undefined> => {
    const competition = await competitionService.getCompetition(competitionId);
    const referee = await refereeService.getReferee(refereeId);
    if (!competition || !referee) return undefined;

    const origin = {
      address: referee.domicilio,
      lat: referee.domicilioLat,
      lng: referee.domicilioLng,
    };
    const destination = {
      address: competition.sedeDireccion ?? competition.sede,
      lat: competition.sedeLat,
      lng: competition.sedeLng,
    };

    if (origin.lat == null || origin.lng == null) {
      if (!referee.domicilio?.trim()) return undefined;
      const geo = await geocodeAddress(referee.domicilio);
      origin.lat = geo.lat;
      origin.lng = geo.lng;
      await osmThrottle();
      // Persistir la geocodificación (best-effort) para no repetir Nominatim en
      // cada recálculo. Solo si la migración 034 añadió las columnas; un fallo del
      // UPDATE no debe romper el cálculo de distancia.
      if (origin.lat != null && origin.lng != null && (await hasRefereeDomicilioGeoColumns())) {
        try {
          await db()
            .from("referees")
            .update({ domicilio_lat: origin.lat, domicilio_lng: origin.lng })
            .eq("id", referee.id);
        } catch {
          /* best-effort: la caché de coordenadas es opcional */
        }
      }
    }
    if (destination.lat == null || destination.lng == null) {
      const addr = competition.sedeDireccion ?? competition.sede;
      if (!addr?.trim()) return undefined;
      const geo = await geocodeAddress(addr);
      destination.lat = geo.lat;
      destination.lng = geo.lng;
      await osmThrottle();
      // sede_lat / sede_lng ya existen desde la migración 024, sin sonda. Best-effort:
      // cachear la geocodificación de la sede para futuros recálculos.
      if (destination.lat != null && destination.lng != null) {
        try {
          await db()
            .from("competitions")
            .update({ sede_lat: destination.lat, sede_lng: destination.lng })
            .eq("id", competition.id);
        } catch {
          /* best-effort */
        }
      }
    }

    const result = await fetchDrivingDistanceKm(origin, destination);

    // Solo la distancia. Ponía además `travelMode: "km_rate"`, así que calcular
    // la ruta de un juez que comparte vehículo lo pasaba a cobrar el
    // kilometraje: un cambio de dinero como efecto secundario de una consulta.
    // El cálculo en lote se salta a esos jueces a propósito, y el gemelo en
    // memoria tampoco toca el modo.
    return compensationService.updateClaim(competitionId, refereeId, {
      distanceKmOneWay: result.distanceKmOneWay,
      distanceKmRoundTrip: result.distanceKmRoundTrip,
      distanceSource: "osm",
    });
  },

  calculateAllDistances: async (competitionId: string): Promise<CompetitionCompensationSummary> => {
    const summary = await buildSummary(competitionId);
    for (const claim of summary.claims) {
      if (claim.travelMode === "shared_vehicle_passenger" || claim.travelMode === "none") continue;
      // Una liquidación pagada no se recalcula: su importe ya salió.
      if (claim.status === "pagado") continue;
      await compensationService.calculateDistance(competitionId, claim.refereeId);
      await osmThrottle(300);
    }
    return buildSummary(competitionId);
  },

  getHub: async (user: SessionUser, requestedSeason?: number): Promise<CompensationHubSummary> => {
    const season = resolveHubSeason(requestedSeason);
    // Solo los campeonatos de la temporada, con su plantilla y su tarima en la
    // misma lectura. De las demás temporadas basta saber si queda algo abierto.
    const [loaded, seasonRows] = await Promise.all([
      loadSeasonCompetitions(user, hubSeasonRange(season)),
      loadHubSeasonRows(user),
    ]);
    const competitions = loaded.map((c) => c.competition);
    const refereeIds = new Set(loaded.flatMap((c) => assignedRefereeIds(c.assignments)));
    const [storedByComp, refereesById] = await Promise.all([
      loadStoredClaimsBatch(competitions),
      refereeService.getRefereesByIds([...refereeIds]),
    ]);

    const summaries = new Map<string, CompetitionCompensationSummary>();
    for (const { competition, template, assignments } of loaded) {
      summaries.set(
        competition.id,
        buildSummaryInMemory(
          competition,
          template,
          assignments,
          storedByComp.get(competition.id) ?? new Map(),
          refereesById,
        ),
      );
    }
    return buildHubSummary(competitions, summaries, buildHubSeasons(seasonRows, season));
  },

  getClaimForExport: async (
    competitionId: string,
    refereeId: string,
  ): Promise<CompensationClaim | undefined> =>
    (await loadMergedClaimForReferee(competitionId, refereeId))?.claim,
};
