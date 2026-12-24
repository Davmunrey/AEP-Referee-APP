import { macroZoneName, resolveZoneCode, type AepMacroZoneId } from "@/lib/aep-zones";
import { addDaysIso, BUSINESS_TZ, todayIso } from "@/lib/business-date";
import type { RefereeSanction, SanctionDurationPreset, ZoneDelegate } from "@/lib/types";

export const SANCTION_DURATION_PRESETS: {
  id: SanctionDurationPreset;
  label: string;
  days: number;
}[] = [
  { id: "7d", label: "7 días", days: 7 },
  { id: "14d", label: "14 días", days: 14 },
  { id: "30d", label: "30 días", days: 30 },
  { id: "90d", label: "90 días", days: 90 },
  { id: "180d", label: "6 meses", days: 180 },
  { id: "365d", label: "1 año", days: 365 },
  { id: "custom", label: "Fecha fin manual", days: 0 },
];

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// Las fechas de sanción son días naturales en España: "hoy" en hora española,
// no en UTC. Con toISOString() una sanción que termina hoy seguía activa (y el
// barrido no la expiraba) entre la medianoche local y la 01:00–02:00.
export { addDaysIso, BUSINESS_TZ, todayIso } from "@/lib/business-date";

export function resolveSanctionEndDate(
  fechaInicio: string,
  preset: SanctionDurationPreset,
  fechaFinCustom?: string,
): string {
  if (preset === "custom") {
    if (!fechaFinCustom || !ISO_DATE.test(fechaFinCustom)) {
      throw new Error("Indica una fecha de fin válida");
    }
    if (fechaFinCustom < fechaInicio) {
      throw new Error("La fecha de fin no puede ser anterior al inicio");
    }
    return fechaFinCustom;
  }
  const entry = SANCTION_DURATION_PRESETS.find((p) => p.id === preset);
  if (!entry || entry.days <= 0) {
    throw new Error("Duración de sanción no válida");
  }
  return addDaysIso(fechaInicio, entry.days);
}

export function daysUntil(isoDate: string): number {
  // Diferencia en días naturales respecto a "hoy" en la zona de negocio,
  // contando el propio día de fin (hoy → 1), como hacía la versión anterior
  // pero sin mezclar UTC con hora local del servidor.
  const MS_PER_DAY = 24 * 60 * 60 * 1000;
  const end = Date.parse(`${isoDate}T00:00:00Z`);
  const today = Date.parse(`${todayIso()}T00:00:00Z`);
  if (!Number.isFinite(end) || !Number.isFinite(today)) return 0;
  return Math.round((end - today) / MS_PER_DAY) + 1;
}

type Vigencia = Pick<RefereeSanction, "status" | "fechaInicio" | "fechaFin">;

/** En vigor hoy: ni revocada, ni terminada, ni con inicio en el futuro. */
export function isSanctionActive(s: Vigencia): boolean {
  if (s.status !== "activa") return false;
  const hoy = todayIso();
  return s.fechaInicio <= hoy && s.fechaFin >= hoy;
}

/** Impuesta, pero empieza otro día. */
export function isSanctionScheduled(s: Vigencia): boolean {
  return s.status === "activa" && s.fechaInicio > todayIso();
}

export function formatSanctionPeriod(fechaInicio: string, fechaFin: string): string {
  const fmt = (iso: string) =>
    // Zona explícita: sin ella el formato depende del huso del servidor.
    new Date(`${iso}T12:00:00Z`).toLocaleDateString("es-ES", {
      timeZone: BUSINESS_TZ,
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  return `${fmt(fechaInicio)} → ${fmt(fechaFin)}`;
}

export function buildSanctionMailto(
  delegates: ZoneDelegate[],
  sanction: Pick<
    RefereeSanction,
    "refereeName" | "motivo" | "fechaInicio" | "fechaFin" | "zona" | "impuestaPorNombre"
  >,
): string {
  // Solo direcciones con forma de dirección: el asunto y el cuerpo van
  // codificados, pero los destinatarios se pegaban en crudo, así que un correo
  // con `?bcc=…` guardado en el perfil de un delegado reescribía el mailto que
  // abre quien pulsa «Avisar».
  const emails = delegates
    .map((d) => d.email?.trim() ?? "")
    .filter((email) => /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(email));
  if (emails.length === 0) return "";
  const zonaLabel = macroZoneName(resolveZoneCode(sanction.zona) ?? sanction.zona);
  const subject = encodeURIComponent(
    `[AEP Tarima] Sanción: ${sanction.refereeName}`,
  );
  const body = encodeURIComponent(
    [
      "Aviso de sanción disciplinaria a juez/a",
      "",
      `Juez: ${sanction.refereeName}`,
      `Zona: ${zonaLabel}`,
      `Periodo: ${formatSanctionPeriod(sanction.fechaInicio, sanction.fechaFin)}`,
      `Motivo: ${sanction.motivo}`,
      `Impuesta por: ${sanction.impuestaPorNombre}`,
      "",
      "El juez queda no disponible para designaciones en tarima hasta la fecha de fin.",
      "",
      "— AEP Tarima",
    ].join("\n"),
  );
  return `mailto:${emails.join(",")}?subject=${subject}&body=${body}`;
}

export function sanctionStatusLabel(status: RefereeSanction["status"]): string {
  switch (status) {
    case "activa":
      return "Activa";
    case "cumplida":
      return "Cumplida";
    case "revocada":
      return "Revocada";
  }
}

export function zoneLabel(code: string): string {
  return macroZoneName(resolveZoneCode(code) as AepMacroZoneId | undefined ?? code);
}
