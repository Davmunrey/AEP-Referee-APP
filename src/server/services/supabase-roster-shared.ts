/** Piezas comunes de los servicios de la tarima en Supabase. */
import { isSlotKeyInTemplate, validateAssignment } from "@/lib/roster-rules";
import type {
  AssignValidation,
  Competition,
  Referee,
  RoleKey,
  RosterSession,
  SlotFlags,
} from "@/lib/types";
import { parseSlotKey } from "./supabase-helpers";

/** Entrada de una asignación dentro de un lote de importación. */
export interface RosterBatchAssignment {
  slotKey: string;
  refereeId: string;
  flags?: SlotFlags;
  crossZoneReason?: string;
}

/**
 * Arranca una lectura YA, en paralelo con las demás, pero aparca su error hasta
 * que el código llega al punto donde antes la hacía en serie. Así se ahorra el
 * round-trip sin cambiar qué error gana: un 409 o un «no existe» que antes
 * salían antes de esta lectura siguen saliendo aunque ella haya fallado (y su
 * rechazo nunca queda sin manejar).
 */
export function startRead<T>(promise: Promise<T>): () => Promise<T> {
  const settled = promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  return async () => {
    const result = await settled;
    if (!result.ok) throw result.error;
    return result.value;
  };
}

/**
 * Núcleo puro de validateAssign: mismos checks, mismo orden y mismos mensajes,
 * pero sobre datos ya cargados (competición, juez y plantilla). Permite validar
 * sin volver a golpear la base de datos cuando el llamante ya tiene los datos.
 */
export function validateAssignWithData(
  comp: Competition | undefined,
  referee: Referee | undefined,
  slotKey: string,
  template: RosterSession[],
): AssignValidation {
  if (!comp || !referee) return { ok: false, error: "Datos no válidos" };
  const parsed = parseSlotKey(slotKey);
  if (!parsed) return { ok: false, error: "Hueco no válido" };
  if (!isSlotKeyInTemplate(template, slotKey)) {
    return { ok: false, error: "El hueco no existe en la plantilla del campeonato" };
  }
  return validateAssignment(referee, parsed.roleKey as RoleKey, comp.tipo);
}

