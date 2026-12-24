// Submódulos concretos: el barrel arrastra receipt-pdf (→ pdfkit) al cold start.
import { buildCompensationClaim } from "@/lib/judge-compensation/calculate";
import {
  applyCompensationClaimPatch,
  changesAmount,
  touchesPaidAmount,
  type CompensationClaimPatch,
} from "@/lib/judge-compensation/claim-patch";
import {
  freezePaidClaim,
  isPaymentReversalPatch,
  preparePaymentPatch,
} from "@/lib/judge-compensation/payment";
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
import { inSeasonRange } from "@/lib/season";
import type {
  CompensationClaim,
  CompetitionCompensationSummary,
} from "@/lib/judge-compensation/types";
import {
  buildClaimInputFromRoster,
  summarizeCompensation,
} from "./compensation-helpers";
import type { Referee } from "@/lib/types";
import { compensationClaimKey, compensationStore } from "./memory-compensation-store";
import * as competitions from "./memory-competitions";
import * as referees from "./memory-referees";

/** Distancia en línea recta (km) entre dos coordenadas — aproximación dev/local. */
function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

// El Map vive en `memory-compensation-store` para que la tarima pueda
// consultarlo sin cerrar un ciclo de imports con este módulo.
const store = compensationStore;

function claimId(competitionId: string, refereeId: string): string {
  return `cmp-${competitionId}-${refereeId}`;
}

const key = compensationClaimKey;

const emptySummary = (competitionId: string): CompetitionCompensationSummary => ({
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
});

/** `live`: rehace también las pagadas, para partir de ahí al deshacer un pago. */
async function buildSummary(
  competitionId: string,
  live = false,
): Promise<CompetitionCompensationSummary> {
  const competition = await competitions.getCompetition(competitionId);
  if (!competition) return emptySummary(competitionId);
  const roster = await competitions.getRoster(competitionId);
  if (!roster) return emptySummary(competitionId);
  const refereeIds = [...new Set(Object.values(roster.assignments).filter(Boolean))];
  const claims: CompensationClaim[] = [];
  const refereesById = new Map<string, Referee>();

  for (const refereeId of refereeIds) {
    const referee = await referees.getReferee(refereeId);
    if (!referee) continue;
    refereesById.set(refereeId, referee);
    const stored = store.get(key(competitionId, refereeId));
    const claimInput = buildClaimInputFromRoster({
      competition,
      referee,
      template: roster.template,
      assignments: roster.assignments,
      existing: stored,
    });
    const claim = buildCompensationClaim(
      stored?.id ?? claimId(competitionId, refereeId),
      claimInput,
      {
        submittedAt: stored?.submittedAt,
        reviewedAt: stored?.reviewedAt,
        reviewedBy: stored?.reviewedBy,
      },
    );
    claims.push(stored?.status === "pagado" && !live ? freezePaidClaim(stored, claim) : claim);
  }

  // Mismo criterio que el twin de Supabase: las liquidaciones de jueces que ya
  // no están en la tarima se muestran marcadas en vez de desaparecer con su
  // importe.
  const enRoster = new Set(refereeIds);
  for (const [storeKey, stored] of store) {
    if (!storeKey.startsWith(`${competitionId}::`)) continue;
    if (enRoster.has(stored.refereeId)) continue;
    claims.push({ ...stored, offRoster: true });
  }

  return summarizeCompensation(competition, claims, refereesById);
}

export const memoryCompensationService = {
  getSummary: (competitionId: string) => buildSummary(competitionId),

  recalculate: async (competitionId: string): Promise<CompetitionCompensationSummary> => {
    const summary = await buildSummary(competitionId);
    for (const claim of summary.claims) {
      const k = key(competitionId, claim.refereeId);
      // Paridad con Supabase: lo pagado no se toca, y lo demás vuelve a
      // borrador porque la aprobación anterior no cubre la cifra nueva.
      if (store.get(k)?.status === "pagado") continue;
      store.set(k, claim.status === "borrador" ? claim : { ...claim, status: "borrador" });
    }
    return buildSummary(competitionId);
  },

  updateClaim: async (
    competitionId: string,
    refereeId: string,
    patch: CompensationClaimPatch,
    actor?: string,
  ): Promise<CompensationClaim | undefined> => {
    const summary = await buildSummary(competitionId);
    const existing = summary.claims.find((c) => c.refereeId === refereeId);
    if (!existing) return undefined;

    if (touchesPaidAmount(existing, patch)) throw new CompensationClaimPaidError();
    // Fuera de tarima solo se cierra o se reabre: no hay funciones desde las
    // que rehacer su importe.
    if (existing.offRoster && (patch.status === undefined || changesAmount(patch))) return undefined;
    if (existing.status === "pagado" && patch.status === "pagado") return existing;
    const prepared = preparePaymentPatch(existing, patch, { actor });
    const base = isPaymentReversalPatch(existing, patch)
      ? ((await buildSummary(competitionId, true)).claims.find((c) => c.refereeId === refereeId) ?? existing)
      : existing;
    const claim = applyCompensationClaimPatch(base, prepared, { actor });
    store.set(key(competitionId, refereeId), claim);
    return claim;
  },

  calculateDistance: async (
    competitionId: string,
    refereeId: string,
  ): Promise<CompensationClaim | undefined> => {
    const competition = await competitions.getCompetition(competitionId);
    const referee = await referees.getReferee(refereeId);
    // `!lng` daba «falta la coordenada» también para 0, y la longitud 0 —el
    // meridiano de Greenwich— cruza España por Castellón, Valencia y Alicante.
    // El gemelo de Supabase compara con `null`; este se había quedado atrás.
    if (
      !competition ||
      referee?.domicilioLat == null ||
      referee.domicilioLng == null ||
      competition.sedeLat == null ||
      competition.sedeLng == null
    ) {
      return undefined;
    }
    // Distancia real (haversine) desde las coordenadas ya validadas, no un 50 km
    // fijo que facturaba lo mismo a todos los jueces en el backend dev/local.
    const oneWay = Math.max(
      1,
      Math.round(
        haversineKm(
          referee.domicilioLat,
          referee.domicilioLng,
          competition.sedeLat,
          competition.sedeLng,
        ),
      ),
    );
    return memoryCompensationService.updateClaim(competitionId, refereeId, {
      distanceKmOneWay: oneWay,
      distanceKmRoundTrip: oneWay * 2,
      distanceSource: "manual",
    });
  },

  calculateAllDistances: async (competitionId: string) => {
    const summary = await buildSummary(competitionId);
    for (const claim of summary.claims) {
      if (claim.travelMode === "shared_vehicle_passenger" || claim.travelMode === "none") continue;
      // Una liquidación pagada no se recalcula: su importe ya salió.
      if (claim.status === "pagado") continue;
      await memoryCompensationService.calculateDistance(competitionId, claim.refereeId);
    }
    return buildSummary(competitionId);
  },

  getClaimForExport: async (
    competitionId: string,
    refereeId: string,
  ): Promise<CompensationClaim | undefined> => {
    const summary = await buildSummary(competitionId);
    return summary.claims.find((c) => c.refereeId === refereeId);
  },

  getHub: async (
    user?: import("@/lib/types").SessionUser,
    requestedSeason?: number,
  ): Promise<CompensationHubSummary> => {
    const season = resolveHubSeason(requestedSeason);
    const range = hubSeasonRange(season);
    const all = await competitions.getCompetitions(user);
    const list = all.filter((c) => inSeasonRange(c.fecha, range));
    const summaries = new Map<string, CompetitionCompensationSummary>();
    for (const comp of list) {
      summaries.set(comp.id, await buildSummary(comp.id));
    }
    const rows: HubSeasonRow[] = [];
    for (const comp of all) {
      const roster = await competitions.getRoster(comp.id);
      const claims = [...store.values()].filter((c) => c.competitionId === comp.id);
      rows.push({
        fecha: comp.fecha,
        hasJudges: Object.values(roster?.assignments ?? {}).some(Boolean),
        hasClaims: claims.length > 0,
        hasOpenClaims: claims.some((c) => OPEN_CLAIM_STATUSES.includes(c.status)),
        hasUnsavedJudges: Object.values(roster?.assignments ?? {}).some(
          (refereeId) => refereeId && !claims.some((c) => c.refereeId === refereeId),
        ),
      });
    }
    return buildHubSummary(list, summaries, buildHubSeasons(rows, season));
  },
};
