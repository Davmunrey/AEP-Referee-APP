import { applyCoverageToCompetition } from "@/lib/roster-coverage";
import { normalizeCompetitionTemplate } from "@/lib/roster-template";
import type { SeasonRange } from "@/lib/season";
import type { AssignmentsMap, Competition, RosterSession, SessionUser } from "@/lib/types";
import { zoneScopeOf } from "@/lib/zone-scope";
import { assignmentsFromRows, mapCompetition } from "@/server/db/mappers";
import { db, fetchAllPagesOf } from "./supabase-helpers";

/** Un campeonato con lo que hace falta para calcular sobre su tarima. */
export interface SeasonCompetition {
  /** Con la cobertura viva aplicada, igual que en `getCompetitions`. */
  competition: Competition;
  template: RosterSession[];
  assignments: AssignmentsMap;
  /** Plazas cubiertas por jueces de otra zona. */
  crossZoneSlots: number;
}

/**
 * Campeonatos visibles para `user` dentro de `range`, con plantilla y
 * asignaciones en una sola consulta. Mismo orden, mismo filtro de zona y misma
 * incrustación que `getCompetitions`, pero sin leer las demás temporadas.
 */
export async function loadSeasonCompetitions(
  user: SessionUser | undefined,
  range: SeasonRange,
): Promise<SeasonCompetition[]> {
  const scope = zoneScopeOf(user);
  if (scope.kind === "unresolved") return [];
  let query = db()
    .from("competitions")
    .select("*, roster_assignments(slot_key, referee_id, cross_zone)")
    .gte("fecha", range.from)
    .order("fecha")
    .order("id");
  if (range.before) query = query.lt("fecha", range.before);
  if (scope.kind === "zone") query = query.eq("zona", scope.code);
  const rows = await fetchAllPagesOf<Record<string, unknown>>("competitions", (from, to) =>
    query.range(from, to),
  );
  return rows.map((row) => {
    const base = mapCompetition(row);
    const template = normalizeCompetitionTemplate(
      (row.template as RosterSession[] | null) ?? null,
      base.tipo,
    );
    const embedded = (row.roster_assignments ?? []) as {
      slot_key: string;
      referee_id: string;
      cross_zone?: boolean;
    }[];
    const assignments = assignmentsFromRows(embedded);
    return {
      competition: applyCoverageToCompetition(base, template, assignments),
      template,
      assignments,
      crossZoneSlots: embedded.filter((a) => a.cross_zone === true).length,
    };
  });
}

/** Fechas de los campeonatos visibles: de aquí salen las temporadas elegibles. */
export async function loadCompetitionDates(user: SessionUser | undefined): Promise<string[]> {
  const scope = zoneScopeOf(user);
  if (scope.kind === "unresolved") return [];
  let query = db().from("competitions").select("fecha").order("fecha").order("id");
  if (scope.kind === "zone") query = query.eq("zona", scope.code);
  const rows = await fetchAllPagesOf<{ fecha: string }>("competitions", (from, to) =>
    query.range(from, to),
  );
  return rows.map((r) => String(r.fecha));
}
