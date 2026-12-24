import { resolveZoneCode } from "@/lib/aep-zones";
import type { ActivityItem, Referee, SessionUser, UserRole } from "@/lib/types";

/** Puede crear campeonatos y abrir el formulario `/competitions/new`. */
export function canCreateCompetition(role: SessionUser["role"]): boolean {
  return (
    role === "super_admin" || role === "delegado_jueces" || role === "delegado_zona"
  );
}

/**
 * Limpiar campeonatos duplicados del calendario.
 *
 * Borra filas, así que se queda en el ámbito nacional. Estaba escrito a mano
 * dentro de la ruta como `role !== "super_admin" && role !== "delegado_jueces"`.
 */
export function canDedupeCompetitions(role: SessionUser["role"]): boolean {
  return role === "super_admin" || role === "delegado_jueces";
}

/** Importar calendario PDF AEP. */
export function canImportCalendar(role: SessionUser["role"]): boolean {
  return role === "super_admin" || role === "delegado_jueces";
}

/** Importar Excel maestro «Control jueces». */
export function canImportJudgesRegistry(role: SessionUser["role"]): boolean {
  return role === "super_admin" || role === "delegado_jueces";
}

/** Imponer o revocar sanciones a jueces. */
export function canManageSanctions(
  user: SessionUser,
  refereeZona?: string,
): boolean {
  if (user.role === "solo_ver") return false;
  if (user.role === "super_admin" || user.role === "delegado_jueces") return true;
  if (user.role === "delegado_zona" && user.zona && refereeZona) {
    // `undefined === undefined` es `true`: con la zona del delegado y la del
    // juez ilegibles —dos zonas distintas y ajenas—, esto daba permiso. Y
    // sancionar deja al juez no disponible para designaciones. Su hermana
    // `canEditRoster` ya cortaba con este mismo `!!`; esta no.
    const userZone = resolveZoneCode(user.zona);
    return !!userZone && userZone === resolveZoneCode(refereeZona);
  }
  return false;
}

/**
 * Leer exámenes e informes de jueces: notas, evaluaciones e incidencias con
 * nombre. Los ve quien gestiona jueces (el delegado, solo los de su zona), no
 * el responsable financiero ni las cuentas de solo consulta.
 */
export function canViewJudgeRecords(role: UserRole): boolean {
  return role === "super_admin" || role === "delegado_jueces" || role === "delegado_zona";
}

/**
 * Qué ve cada rol de las sanciones. Son datos de un procedimiento
 * disciplinario: los ve quien sanciona o designa, no todo el que tiene cuenta.
 *
 *  - `nacional`: el expediente (motivo, fechas, notas) de cualquier juez.
 *  - `zona`: el expediente de los jueces de su zona. De los demás, solo el
 *    estado «Sancionado», que necesita para no designarlos.
 *  - `nada`: ni el expediente ni que exista. El juez le sale «Inactivo».
 *
 * Para cambiar la política basta con cambiar esta tabla: la ficha, el
 * directorio, el panel y la API salen de aquí. El juez no entra en la gestión;
 * en su portal solo ve hasta cuándo dura su propia sanción.
 */
const SANCTION_ACCESS: Record<UserRole, "nacional" | "zona" | "nada"> = {
  super_admin: "nacional",
  delegado_jueces: "nacional",
  delegado_zona: "zona",
  responsable_financiero_jueces: "nada",
  solo_ver: "nada",
  juez: "nada",
};

/** ¿Puede saber que un juez está sancionado (estado, avisos del panel)? */
export function canSeeSanctionStatus(role: UserRole): boolean {
  return SANCTION_ACCESS[role] !== "nada";
}

/** ¿Puede leer el expediente disciplinario de un juez de esa zona? */
export function canViewSanctions(user: SessionUser, refereeZona?: string): boolean {
  const access = SANCTION_ACCESS[user.role];
  if (access === "nacional") return true;
  if (access !== "zona") return false;
  // Fail-closed: sin zona, o con una que no se reconoce, no lee ninguno.
  const userZone = resolveZoneCode(user.zona);
  return !!userZone && userZone === resolveZoneCode(refereeZona);
}

/**
 * Estado del juez tal y como puede verlo ese rol. «Inactivo» y no «Activo»:
 * el juez no se puede designar, y eso sigue siendo verdad.
 */
export function visibleRefereeStatus(estado: Referee["estado"], role: UserRole): Referee["estado"] {
  return estado === "Sancionado" && !canSeeSanctionStatus(role) ? "Inactivo" : estado;
}

/** Textos con los que el registro de actividad cuenta una sanción. */
export const SANCTION_ACTIVITY = { impuesta: "sancionó a", revocada: "revocó sanción de" } as const;

/** El registro de actividad nombra al juez sancionado: mismo recorte. */
export function canSeeActivity(item: Pick<ActivityItem, "accion">, role: UserRole): boolean {
  if (canSeeSanctionStatus(role)) return true;
  return !Object.values(SANCTION_ACTIVITY).some((texto) => item.accion.startsWith(texto));
}
