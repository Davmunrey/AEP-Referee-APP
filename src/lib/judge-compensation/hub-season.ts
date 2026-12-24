import type { CompensationClaimStatus } from "./types";
import type { CompensationHubSeasons } from "./hub-types";
import { currentSeasonYear, seasonRange, yearFromIso, type SeasonRange } from "@/lib/season";

/** Estados en los que una liquidación sigue pendiente de cerrar. */
export const OPEN_CLAIM_STATUSES: readonly CompensationClaimStatus[] = [
  "borrador",
  "enviado",
  "aprobado",
];

/**
 * Temporada del panel: la pedida, o la actual. Los campeonatos ya programados
 * para el año siguiente van con la actual, así que un año futuro es la actual.
 */
export function resolveHubSeason(requested?: number, current = currentSeasonYear()): number {
  return requested === undefined ? current : Math.min(requested, current);
}

/** La temporada actual queda abierta por arriba: incluye lo ya programado. */
export function hubSeasonRange(season: number, current = currentSeasonYear()): SeasonRange {
  const range = seasonRange(season);
  return season >= current ? { from: range.from } : range;
}

/** Lo mínimo de cada campeonato para saber su temporada y si tiene algo abierto. */
export interface HubSeasonRow {
  fecha: string;
  hasJudges: boolean;
  hasClaims: boolean;
  hasOpenClaims: boolean;
  /** Hay liquidaciones guardadas, pero a algún juez de la tarima le falta la suya. */
  hasUnsavedJudges?: boolean;
}

/**
 * Temporadas que se pueden elegir y cuántos campeonatos tiene cada una sin
 * cerrar: con alguna liquidación abierta, o con algún juez sin la suya guardada.
 */
export function buildHubSeasons(
  rows: HubSeasonRow[],
  season: number,
  current = currentSeasonYear(),
): CompensationHubSeasons {
  const openBySeason = new Map<number, number>([
    [current, 0],
    [season, 0],
  ]);
  let includesUpcoming = false;
  for (const row of rows) {
    const year = yearFromIso(row.fecha);
    if (year == null) continue;
    if (year > current) includesUpcoming = true;
    const key = Math.min(year, current);
    const open = row.hasOpenClaims || (row.hasJudges && !row.hasClaims) || row.hasUnsavedJudges;
    openBySeason.set(key, (openBySeason.get(key) ?? 0) + (open ? 1 : 0));
  }
  return {
    season,
    currentSeason: current,
    includesUpcoming,
    seasons: [...openBySeason]
      .sort((a, b) => b[0] - a[0])
      .map(([year, openCompetitions]) => ({ year, openCompetitions })),
  };
}
