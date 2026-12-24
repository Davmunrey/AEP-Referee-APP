import type { EventStatus } from "@/lib/types";

export interface CompensationHubItem {
  competitionId: string;
  nombre: string;
  fecha: string;
  fechaFin: string;
  sede: string;
  estado: EventStatus;
  judgeCount: number;
  /** Liquidaciones ya pagadas, de las `judgeCount`. */
  paidCount: number;
  venueReady: boolean;
  readyForExport: boolean;
  pendingKmCount: number;
  /** Suma de las liquidaciones ya completas (las exportables). */
  grandTotal: number;
  /** Suma de TODAS las liquidaciones, incluidas las que esperan km. */
  provisionalTotal: number;
  issueCount: number;
}

export interface CompensationHubSeasons {
  /** Temporada cargada: la lista y los totales son solo suyos. */
  season: number;
  currentSeason: number;
  /** La temporada actual lleva también campeonatos ya programados del año siguiente. */
  includesUpcoming: boolean;
  /** Temporadas elegibles (la más reciente primero) y campeonatos sin cerrar en cada una. */
  seasons: { year: number; openCompetitions: number }[];
}

export interface CompensationHubSummary extends CompensationHubSeasons {
  items: CompensationHubItem[];
  totalPendingKm: number;
  readyCount: number;
  /** Dinero confirmado en los campeonatos de la temporada listos para exportar. */
  confirmedTotal: number;
  /** Todo lo devengado, esté o no cerrado el kilometraje. */
  provisionalTotal: number;
}
