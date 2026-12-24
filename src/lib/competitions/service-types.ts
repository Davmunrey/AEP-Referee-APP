/**
 * Errores de dominio del servicio de campeonatos, compartidos por los dos
 * backends (Supabase y memoria) para que las rutas API respondan igual en
 * ambos.
 */

/**
 * Un fallo cuyo motivo está escrito para quien está usando la aplicación.
 *
 * La distinción que hace falta en cada `catch` de las rutas es siempre la
 * misma: o el error explica algo que el usuario puede entender y usar —un juez
 * borrado del censo, un acta que no se guardó, unos conceptos que quedaron a
 * medias—, y entonces su mensaje viaja tal cual; o es un fallo de
 * infraestructura, y entonces lleva dentro el texto de Postgres (nombres de
 * tabla y de restricción, CWE-209) y solo puede salir registrado en el
 * servidor y genérico hacia fuera.
 *
 * `status` es el código con el que sale: 409 por defecto —el estado de la
 * base no es el que la petición daba por hecho—, 503 cuando lo sensato es
 * reintentar.
 */
export class UserFacingServiceError extends Error {
  readonly status: number;

  constructor(message: string, status = 409) {
    super(message);
    this.name = "UserFacingServiceError";
    this.status = status;
  }
}

/**
 * Recalcular una liquidación dejó sus conceptos a medias.
 *
 * No es un conflicto de estado sino un fallo de escritura, pero el motivo
 * importa a quien está revisando el dinero: dice qué quedó guardado y qué no.
 */
export class CompensationSyncError extends UserFacingServiceError {
  constructor(message: string) {
    super(message, 503);
    this.name = "CompensationSyncError";
  }
}

/**
 * Se ha intentado eliminar un campeonato que tiene liquidaciones de dietas.
 *
 * La clave ajena `judge_compensation_claims.competition_id` nació con
 * `ON DELETE CASCADE` (024), de modo que borrar el campeonato se llevaba por
 * delante sus liquidaciones —incluidas las que ya estaban en `pagado`— sin
 * dejar rastro. Y no hacía falta que nadie pulsara «Eliminar»: la importación
 * de calendario deduplica sola, y el criterio de qué copia conservar solo mira
 * la tarima, no el dinero.
 */
export class CompetitionHasClaimsError extends Error {
  readonly claims: number;

  constructor(claims: number) {
    super(
      claims === 1
        ? "El campeonato tiene 1 liquidación de dietas asociada. Anúlala antes de eliminarlo."
        : `El campeonato tiene ${claims} liquidaciones de dietas asociadas. Anúlalas antes de eliminarlo.`,
    );
    this.name = "CompetitionHasClaimsError";
    this.claims = claims;
  }
}

/**
 * Se ha intentado eliminar un juez que tiene liquidaciones de dietas.
 *
 * Mismo caso que el campeonato: `judge_compensation_claims.referee_id` nació
 * con `ON DELETE CASCADE` (024:17), así que borrar la ficha del juez se llevaba
 * por delante su dinero, incluido el ya marcado como `pagado`, sin dejar rastro.
 * Desde la 047 la base también lo impide.
 */
export class RefereeHasClaimsError extends Error {
  readonly claims: number;

  constructor(claims: number) {
    super(
      claims === 1
        ? "El juez tiene 1 liquidación de dietas asociada. Anúlala antes de eliminarlo."
        : `El juez tiene ${claims} liquidaciones de dietas asociadas. Anúlalas antes de eliminarlo.`,
    );
    this.name = "RefereeHasClaimsError";
    this.claims = claims;
  }
}

/**
 * La revisión de una propuesta no se pudo completar, y el motivo es para el
 * usuario.
 *
 * La ruta devolvía al cliente el mensaje de CUALQUIER excepción con un 409,
 * incluidos los errores de infraestructura —que llevan dentro el texto de
 * Postgres con nombres de tabla y de restricción (CWE-209)— y encima
 * disfrazados de conflicto. Con este tipo se distingue: lo que explica algo al
 * revisor viaja tal cual; lo demás se registra en el servidor y sale como un
 * 500 genérico, igual que en el resto de rutas.
 */
export class ApprovalReviewError extends UserFacingServiceError {
  constructor(message: string) {
    super(message);
    this.name = "ApprovalReviewError";
  }
}

/**
 * La revisión de un ascenso no se pudo completar, y el motivo es para el
 * revisor.
 *
 * La ruta de revisión no tenía `try/catch`: los mensajes que el servicio se
 * molestaba en escribir —el juez desaparecido del censo, el nivel que no llegó
 * a cambiar— morían en un 500 sin texto, y el revisor solo veía «error». Con
 * este tipo la ruta sabe cuál de las dos cosas tiene delante: lo que explica
 * algo al revisor, o un fallo de infraestructura que se registra y sale
 * genérico.
 */
export class PromotionReviewError extends UserFacingServiceError {
  constructor(message: string) {
    super(message);
    this.name = "PromotionReviewError";
  }
}

/**
 * El juez sigue designado en alguna tarima.
 *
 * `roster_assignments.referee_id` referencia a `referees(id)` sin ON DELETE
 * (001:81), así que la base rechaza el borrado con un 23503. Sin este corte el
 * servicio devolvía `false` y la ruta contestaba «Juez no encontrado» sobre un
 * juez que está a la vista en el directorio.
 */
/**
 * El juez tiene solicitudes de ascenso guardadas.
 *
 * `promotion_requests.referee_id` referencia a `referees(id)` SIN `ON DELETE`
 * (001:105), igual que `roster_assignments`. Pero solo se comprobaba la
 * tarima: con una solicitud de ascenso —pendiente, aprobada o rechazada, la
 * fila no se borra nunca— el DELETE volvía con un 23503 y se traducía a
 * `RefereeAssignedError`, que dice «está designado en 1 campeonato. Quítalo de
 * esa tarima». La tarima ya se había comprobado y estaba vacía, así que quien
 * leía eso se ponía a buscar en tarimas donde el juez no está.
 */
export class RefereePromotionsError extends Error {
  readonly promotions: number;

  constructor(promotions: number) {
    super(
      promotions === 1
        ? "El juez tiene 1 solicitud de ascenso registrada. Bórrala antes de eliminarlo."
        : `El juez tiene ${promotions} solicitudes de ascenso registradas. Bórralas antes de eliminarlo.`,
    );
    this.name = "RefereePromotionsError";
    this.promotions = promotions;
  }
}

/**
 * Se ha intentado eliminar un juez con sanciones, exámenes o informes.
 *
 * Colgaban de la ficha con `ON DELETE CASCADE` (005, 014) y el borrado no los
 * miraba: el expediente disciplinario desaparecía con ella. Desde la 047 la base
 * lo rechaza; esto lo dice antes y con palabras.
 */
export class RefereeHasHistoryError extends UserFacingServiceError {
  constructor(counts: { sanciones: number; examenes: number; informes: number }) {
    const partes = [
      [counts.sanciones, "sanción", "sanciones"],
      [counts.examenes, "examen", "exámenes"],
      [counts.informes, "informe", "informes"],
    ] as const;
    const lista = partes
      .filter(([n]) => n > 0)
      .map(([n, uno, varios]) => `${n} ${n === 1 ? uno : varios}`);
    super(
      `El juez tiene historial registrado (${lista.join(", ")}) y borrarlo lo perdería. Si ya no arbitra, márcalo como inactivo.`,
    );
    this.name = "RefereeHasHistoryError";
  }
}

export class RefereeAssignedError extends Error {
  readonly competitions: number;

  constructor(competitions: number) {
    super(
      competitions === 1
        ? "El juez está designado en 1 campeonato. Quítalo de esa tarima antes de eliminarlo."
        : `El juez está designado en ${competitions} campeonatos. Quítalo de esas tarimas antes de eliminarlo.`,
    );
    this.name = "RefereeAssignedError";
    this.competitions = competitions;
  }
}

/**
 * Otro usuario cambió el hueco mientras este lo editaba.
 *
 * La tarima es el recurso más disputado de la aplicación: dos delegados
 * revisando el mismo campeonato escriben sobre los mismos huecos. Sin este
 * corte, el segundo en llegar pisaba el trabajo del primero sin error, sin
 * aviso y sin dejar rastro de a quién había desplazado.
 */
export class RosterSlotConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RosterSlotConflictError";
  }
}

/**
 * El juez que saldría de la tarima tiene la liquidación pagada.
 *
 * El importe ya salió de la cuenta y corresponde a los servicios de esos
 * huecos: quitarlo deja un pago sin nada que lo respalde y un acta que no
 * cuadra con lo cobrado. Se para la operación y se pide revertir antes el pago.
 */
/**
 * Otra persona guardó la plantilla de la tarima mientras esta se editaba. Se
 * rechaza en vez de sobrescribir su versión (y podar sus asignaciones).
 */
export class RosterTemplateConflictError extends UserFacingServiceError {
  constructor(
    message = "Otra persona ha cambiado la plantilla mientras la editabas.",
  ) {
    super(message, 409);
    this.name = "RosterTemplateConflictError";
  }
}

export class RosterPaidClaimError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RosterPaidClaimError";
  }
}

/**
 * Otra persona guardó la misma liquidación mientras esta se editaba.
 *
 * La edición es lectura-modificación-escritura de la fila entera: sin este
 * corte, quien guardaba segundo reescribía el estado que había leído al abrir
 * la pantalla. El caso feo es silencioso y con dinero: A marca «pagado», B
 * —que tenía la pantalla abierta desde antes— ajusta los kilómetros, y su
 * guardado devuelve la liquidación a «aprobado» sin que nadie se entere.
 */
export class CompensationClaimConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CompensationClaimConflictError";
  }
}

/**
 * Se intentó cambiar el importe de una liquidación ya pagada.
 *
 * Su dinero ya salió de la cuenta: cambiar los kilómetros, el alojamiento o
 * los extras reescribía en silencio la cifra de un pago hecho, y el recibo que
 * se generara después ya no cuadraba con la transferencia. Para corregirla hay
 * que devolverla antes a otro estado, que queda auditado.
 */
export class CompensationClaimPaidError extends UserFacingServiceError {
  constructor(
    message = "La liquidación ya está pagada: su importe no se puede cambiar. Si hay que corregirla, cambia antes su estado.",
  ) {
    // 423: la fila existe y la petición es válida, pero está bloqueada.
    super(message, 423);
    this.name = "CompensationClaimPaidError";
  }
}
