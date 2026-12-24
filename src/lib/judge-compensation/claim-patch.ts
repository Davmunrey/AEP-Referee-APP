import { buildCompensationClaim } from "./calculate";
import { oneWayKmFromRoundTrip, parseIntegerKm, roundTripKmFromOneWay } from "./km";
import type {
  CompensationClaim,
  CompensationClaimInput,
  CompensationClaimStatus,
  CompensationTravelMode,
} from "./types";

export type CompensationClaimPatch = Partial<{
  travelMode: CompensationTravelMode;
  distanceKmOneWay: number | null;
  distanceKmRoundTrip: number | null;
  distanceSource: "osm" | "google_maps" | "manual" | null;
  travelAmountOverride: number | null;
  travelApproved: boolean;
  travelNotes: string | null;
  isCompetitionManager: boolean;
  competitionManagerPerDay: boolean;
  isComputerSetup: boolean;
  computerSetupAmount: number | null;
  lodgingEligibleOverride: boolean | null;
  lodgingDaysOverride: number | null;
  status: CompensationClaimStatus;
  reviewComment: string | null;
  /** Total confirmado en pantalla al marcar como pagada; no se guarda. */
  expectedTotalAmount: number;
}>;

export function normalizeCompensationClaimPatch(patch: CompensationClaimPatch): CompensationClaimPatch {
  const normalized = { ...patch };
  if (patch.distanceKmRoundTrip !== undefined) {
    normalized.distanceKmRoundTrip =
      patch.distanceKmRoundTrip != null ? parseIntegerKm(patch.distanceKmRoundTrip) : null;
    if (normalized.distanceKmRoundTrip != null) {
      normalized.distanceKmOneWay = oneWayKmFromRoundTrip(normalized.distanceKmRoundTrip);
    } else {
      normalized.distanceKmOneWay = null;
    }
  } else if (patch.distanceKmOneWay !== undefined) {
    normalized.distanceKmOneWay =
      patch.distanceKmOneWay != null ? parseIntegerKm(patch.distanceKmOneWay) : null;
    if (normalized.distanceKmOneWay != null) {
      normalized.distanceKmRoundTrip = roundTripKmFromOneWay(normalized.distanceKmOneWay);
    } else {
      // Simétrico a la rama de round-trip: limpiar la ida limpia también el i+v,
      // que calculate.ts prioriza; si no, seguiría facturándose el valor obsoleto.
      normalized.distanceKmRoundTrip = null;
    }
  }
  return normalized;
}

type ClaimAuditMeta = Pick<CompensationClaim, "submittedAt" | "reviewedAt" | "reviewedBy">;

/**
 * Sella quién movió la liquidación y cuándo.
 *
 * Las columnas existen desde 024 y el mapper las escribe, pero nadie las
 * rellenaba nunca: una liquidación de varios cientos de euros llegaba a
 * «pagado» sin el nombre de nadie ni una fecha detrás.
 *
 * Al volver a «enviado» o a «borrador» se limpia la revisión anterior: una
 * liquidación reabierta arrastraba el «aprobada por X» de la vuelta pasada
 * como si valiera para la nueva.
 */
export function claimAuditMeta(
  existing: CompensationClaim,
  nextStatus: CompensationClaimStatus | undefined,
  options?: { actor?: string; now?: string },
): ClaimAuditMeta {
  const current: ClaimAuditMeta = {
    submittedAt: existing.submittedAt,
    reviewedAt: existing.reviewedAt,
    reviewedBy: existing.reviewedBy,
  };
  if (!nextStatus || nextStatus === existing.status) return current;
  const now = options?.now ?? new Date().toISOString();

  if (nextStatus === "borrador") {
    return { submittedAt: current.submittedAt, reviewedAt: undefined, reviewedBy: undefined };
  }
  if (nextStatus === "enviado") {
    return { submittedAt: now, reviewedAt: undefined, reviewedBy: undefined };
  }
  return {
    submittedAt: current.submittedAt,
    reviewedAt: now,
    reviewedBy: options?.actor?.trim() || current.reviewedBy,
  };
}

/**
 * ¿Toca este cambio el importe de una liquidación ya pagada?
 *
 * Sobre una liquidación «pagado» solo se admite cambiar el estado y las
 * notas —el comentario de revisión y las notas del viaje—: lo demás —km, modo
 * de viaje, alojamiento, responsable, montaje, override— mueve la cifra de un
 * pago ya hecho.
 */
const CAMPOS_SIN_IMPORTE = new Set(["status", "reviewComment", "travelNotes", "expectedTotalAmount"]);

/** ¿Lleva este cambio algún campo que mueva el importe? */
export function changesAmount(patch: CompensationClaimPatch): boolean {
  return Object.entries(patch).some(
    ([campo, valor]) => valor !== undefined && !CAMPOS_SIN_IMPORTE.has(campo),
  );
}

export function touchesPaidAmount(
  existing: Pick<CompensationClaim, "status">,
  patch: CompensationClaimPatch,
): boolean {
  if (existing.status !== "pagado") return false;
  // Pasar a otro estado en la misma petición no desbloquea: primero se
  // reabre, y el cambio de importe va en una petición aparte.
  return changesAmount(patch);
}

export function applyCompensationClaimPatch(
  existing: CompensationClaim,
  patch: CompensationClaimPatch,
  options?: { actor?: string; now?: string },
): CompensationClaim {
  // Un cambio de estado o de notas no recalcula nada: la cifra de una
  // liquidación pagada, o fuera de tarima, es la que se guardó.
  if (!changesAmount(patch)) {
    return {
      ...existing,
      status: patch.status ?? existing.status,
      travelNotes:
        patch.travelNotes !== undefined ? (patch.travelNotes ?? undefined) : existing.travelNotes,
      reviewComment:
        patch.reviewComment !== undefined ? (patch.reviewComment ?? undefined) : existing.reviewComment,
      ...claimAuditMeta(existing, patch.status, options),
    };
  }
  const normalized = normalizeCompensationClaimPatch(patch);
  const input: CompensationClaimInput = {
    competitionId: existing.competitionId,
    refereeId: existing.refereeId,
    refereeName: existing.refereeName,
    tipo: existing.tipo,
    ambito: existing.ambito,
    fecha: existing.fecha,
    fechaFin: existing.fechaFin,
    dutyLines: existing.dutyLines,
    travelMode: normalized.travelMode ?? existing.travelMode,
    distanceKmOneWay:
      normalized.distanceKmOneWay !== undefined
        ? (normalized.distanceKmOneWay ?? undefined)
        : existing.distanceKmOneWay,
    distanceKmRoundTrip:
      normalized.distanceKmRoundTrip !== undefined
        ? (normalized.distanceKmRoundTrip ?? undefined)
        : existing.distanceKmRoundTrip,
    distanceSource:
      normalized.distanceSource !== undefined
        ? (normalized.distanceSource ?? undefined)
        : existing.distanceSource,
    travelApproved: normalized.travelApproved ?? existing.travelApproved,
    travelNotes:
      normalized.travelNotes !== undefined ? (normalized.travelNotes ?? undefined) : existing.travelNotes,
    isCompetitionManager: normalized.isCompetitionManager ?? existing.isCompetitionManager,
    competitionManagerPerDay:
      normalized.competitionManagerPerDay ?? existing.competitionManagerPerDay,
    isComputerSetup: normalized.isComputerSetup ?? existing.isComputerSetup,
    computerSetupManualAmount:
      normalized.computerSetupAmount !== undefined
        ? (normalized.computerSetupAmount ?? undefined)
        : existing.computerSetupAmount,
    lodgingEligibleOverride:
      normalized.lodgingEligibleOverride !== undefined
        ? (normalized.lodgingEligibleOverride ?? undefined)
        : existing.lodgingEligibleOverride,
    lodgingDaysOverride:
      normalized.lodgingDaysOverride !== undefined
        ? (normalized.lodgingDaysOverride ?? undefined)
        : existing.lodgingDaysOverride,
    status: normalized.status ?? existing.status,
    reviewComment:
      normalized.reviewComment !== undefined
        ? (normalized.reviewComment ?? undefined)
        : existing.reviewComment,
    // Override manual del importe de viaje: patcheable (número ≥0 para fijarlo,
    // null para retirarlo). Al pasar por buildCompensationClaim, cambiarlo dispara
    // el recálculo de totales igual que el resto de campos monetarios.
    travelAmountOverride:
      normalized.travelAmountOverride !== undefined
        ? (normalized.travelAmountOverride ?? undefined)
        : existing.travelAmountOverride,
  };
  return buildCompensationClaim(
    existing.id,
    input,
    claimAuditMeta(existing, normalized.status, options),
  );
}
