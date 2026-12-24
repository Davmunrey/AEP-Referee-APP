import { isSessionUser, requireApiUser } from "@/lib/api/auth";
import { loadCompetitionForRosterWrite } from "@/lib/api/roster-mutation-guard";
import { jsonError, jsonOk, jsonRouteError, readOrError } from "@/lib/api/route-utils";
import { computeRosterCoverage } from "@/lib/roster-coverage";
import { contar } from "@/lib/plural";
import { dataService } from "@/server/services";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(_request: Request, context: RouteContext) {
  const user = await requireApiUser();
  if (!isSessionUser(user)) return user;

  const { id } = await context.params;
  const comp = await loadCompetitionForRosterWrite(id, user, "roster.submit");
  if (comp instanceof Response) return comp;
  // «Sin plantilla» y «no se pudo leer la tarima» llevan a acciones distintas:
  // la primera se arregla definiéndola, la segunda reintentando.
  const roster = await readOrError("roster.submit.read", "No se pudo cargar la tarima", () =>
    dataService.getRoster(id),
  );
  if (roster instanceof Response) return roster;
  if (!roster || roster.template.length === 0) {
    return jsonError("Define una plantilla antes de enviar a aprobación", 400);
  }
  const coverage = computeRosterCoverage(roster.template, roster.assignments, comp.requeridos);
  if (coverage.confirmados === 0) {
    return jsonError("No puedes enviar una tarima sin jueces asignados", 400);
  }
  if (coverage.openSlots > 0) {
    return jsonError(`Completa todos los huecos antes de enviar (${coverage.openSlots} pendientes)`, 400);
  }

  // Importar un cuadrante o una sanción posterior no pasan por la comprobación
  // de cada hueco: antes de enviar se miran todos a la vez.
  const sancionados = await readOrError("roster.submit.sanciones", "No se pudieron comprobar las sanciones", () =>
    dataService.juecesSancionadosEntre(comp.fecha, comp.fechaFin),
  );
  if (sancionados instanceof Response) return sancionados;
  const afectados = new Set(Object.values(roster.assignments).filter((id) => sancionados.includes(id)));
  if (afectados.size > 0) {
    return jsonError(
      `Hay ${contar(afectados.size, "juez", "jueces")} con sanción en las fechas del campeonato. Sustitúyelos antes de enviar`,
      400,
    );
  }

  let proposal;
  try {
    proposal = await dataService.submitRoster(id, user.nombre, user.id);
  } catch (err) {
    return jsonRouteError("roster.submit", err, "No se pudo enviar la propuesta");
  }
  if (!proposal) return jsonError("No se pudo enviar la propuesta", 500);
  return jsonOk({
    message: "Propuesta enviada a aprobación nacional",
    proposal,
  });
}
