import { UserFacingServiceError } from "@/lib/competitions/service-types";
import { changesAmount, type CompensationClaimPatch } from "./claim-patch";
import { formatReceiptAmountEur } from "./receipt-document";
import type { CompensationClaim, CompensationClaimStatus } from "./types";

/** ¿Este cambio marca como pagada una liquidación que no lo estaba? */
export function isPaymentPatch(
  existing: Pick<CompensationClaim, "status">,
  patch: CompensationClaimPatch,
): boolean {
  return patch.status === "pagado" && existing.status !== "pagado";
}

/** ¿Este cambio deshace un pago ya marcado? */
export function isPaymentReversalPatch(
  existing: Pick<CompensationClaim, "status">,
  patch: CompensationClaimPatch,
): boolean {
  return existing.status === "pagado" && patch.status !== undefined && patch.status !== "pagado";
}

/**
 * Estado al que vuelve una liquidación cuando se deshace su pago.
 *
 * A borrador, para poder corregirla. Fuera de tarima no: recalcular borra los
 * borradores de quien ya no está, y se llevaría el importe con ellos.
 */
export function statusAfterPaymentReversal(
  claim: Pick<CompensationClaim, "offRoster">,
): CompensationClaimStatus {
  return claim.offRoster ? "aprobado" : "borrador";
}

/** Solo se paga lo que está completo, sin rechazar y todavía sin pagar. */
export function isPayable(claim: Pick<CompensationClaim, "status" | "financialComplete">): boolean {
  return claim.status !== "pagado" && claim.status !== "rechazado" && claim.financialComplete;
}

function fechaCorta(iso: string): string {
  return new Date(iso).toLocaleDateString("es-ES", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Europe/Madrid",
  });
}

/** «el 24 dic 2026 por Ana», con lo que se sepa. Vacío si no se sabe nada. */
export function paymentStamp(claim: Pick<CompensationClaim, "reviewedAt" | "reviewedBy">): string {
  return [
    claim.reviewedAt ? `el ${fechaCorta(claim.reviewedAt)}` : "",
    claim.reviewedBy ? `por ${claim.reviewedBy}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Reglas de marcar y deshacer un pago, comunes a los dos backends. Devuelve el
 * cambio que hay que aplicar.
 *
 * - Marcar: con km pendientes el importe no es definitivo (422), y si el total
 *   ya no es el que se confirmó en pantalla —otra persona cambió la tarima o
 *   los km— no se congela una cifra que nadie ha visto (409).
 * - Deshacer: al volver a borrador se pierde quién pagó y cuándo, así que
 *   queda escrito en el comentario de revisión.
 */
export function preparePaymentPatch(
  existing: CompensationClaim,
  patch: CompensationClaimPatch,
  options?: { actor?: string; now?: string },
): CompensationClaimPatch {
  if (isPaymentPatch(existing, patch)) {
    // Lo que se paga es lo que ya está guardado y se ha visto en pantalla.
    if (changesAmount(patch)) {
      throw new UserFacingServiceError(
        "Guarda primero los cambios de importe y marca después la liquidación como pagada.",
        422,
      );
    }
    if (existing.status === "rechazado") {
      throw new UserFacingServiceError(
        `La liquidación de ${existing.refereeName} está rechazada: recalcula las funciones para reabrirla antes de pagarla.`,
        409,
      );
    }
    if (!existing.financialComplete) {
      throw new UserFacingServiceError(
        `Faltan los km de ${existing.refereeName}: complétalos antes de marcar su liquidación como pagada.`,
        422,
      );
    }
    const visto = patch.expectedTotalAmount;
    if (visto !== undefined && Math.abs(visto - existing.totalAmount) >= 0.005) {
      throw new UserFacingServiceError(
        `La liquidación de ${existing.refereeName} ha cambiado: ahora son ${formatReceiptAmountEur(existing.totalAmount)}, no ${formatReceiptAmountEur(visto)}. No se ha marcado como pagada; revísala y vuelve a intentarlo.`,
        409,
      );
    }
    return patch;
  }
  if (isPaymentReversalPatch(existing, patch)) {
    const now = options?.now ?? new Date().toISOString();
    const autor = options?.actor?.trim();
    const sello = paymentStamp(existing);
    const rastro = `Pago de ${formatReceiptAmountEur(existing.totalAmount)}${
      sello ? ` marcado ${sello}` : ""
    }, deshecho el ${fechaCorta(now)}${autor ? ` por ${autor}` : ""}.`;
    const previo = patch.reviewComment !== undefined ? patch.reviewComment : existing.reviewComment;
    return { ...patch, reviewComment: previo ? `${previo}\n${rastro}` : rastro };
  }
  return patch;
}

/**
 * Una liquidación pagada se enseña como se pagó.
 *
 * El resumen rehace cada liquidación desde la tarima, el baremo y las fechas
 * del campeonato, y lo hacía también con las pagadas: cambiar el tipo o las
 * fechas del campeonato, o el baremo, movía en pantalla —y en el siguiente
 * guardado— la cifra de un pago ya hecho. El nombre sí es el actual.
 */
export function freezePaidClaim(stored: CompensationClaim, live: CompensationClaim): CompensationClaim {
  return {
    ...stored,
    refereeName: live.refereeName,
    // Pagos marcados por la API antes de que se guardaran sus conceptos.
    dutyLines: stored.dutyLines.length > 0 ? stored.dutyLines : live.dutyLines,
  };
}
