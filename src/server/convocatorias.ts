/**
 * Convocatorias: las reglas, igual para los dos backends.
 *
 * El almacenamiento (Supabase o memoria) solo guarda y lee; aquí se decide
 * quién puede lanzar qué, quién puede apuntarse a qué y hasta cuándo. Todo lo
 * que hace un juez pasa por aquí con SU ficha (`refereeId` de la sesión): el
 * portal nunca recibe de la petición a quién apuntar.
 */
import { entregarAvisos } from "@/server/avisos";
import { resolveZoneCode, zonesMatch } from "@/lib/aep-zones";
import { todayIso } from "@/lib/business-date";
import { isCompetitionPast } from "@/lib/competition-status";
import { UserFacingServiceError } from "@/lib/competitions/service-types";
import {
  bloqueoGeneral,
  bloqueoSesion,
  isConvocatoriaAbierta,
  zonaConvocada,
  type Convocatoria,
  type ConvocatoriaStaffView,
  type ConvocatoriaZona,
  type PortalConvocatoria,
  type SolicitudDeZona,
  type ZonaPendiente,
} from "@/lib/convocatorias";
import { isSanctionActive } from "@/lib/sanctions";
import type { ApprovalProposal, AssignmentsMap, Competition, RefereeSanction, RosterSession, SessionUser } from "@/lib/types";
import type { NuevaNotificacion } from "@/lib/notificaciones";
import { AEP_MACRO_ZONES, zoneUiName } from "@/lib/aep-zones";
import { addDaysIso } from "@/lib/business-date";
import { isRosterLockedByApproval } from "@/lib/roster-coverage";
import { etiquetaDia } from "@/lib/session-day";
import { sessionRoleEntries } from "@/lib/roster-template";
import { formatDateRange } from "@/lib/utils";
import { cuentasDeJueces, cuentasDeJuecesDeZona, delegadosDeZona, gestionNacional } from "@/server/destinatarios";
import { dataService } from "@/server/services";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_MENSAJE = 1000;
const MAX_NOTA = 500;

/** La convocatoria viva de un campeonato y sus inscripciones. */
export async function getConvocatoriaDeCampeonato(competitionId: string): Promise<ConvocatoriaStaffView | null> {
  const convocatoria = await dataService.getLiveConvocatoria(competitionId);
  if (!convocatoria) return null;
  return { convocatoria, inscripciones: await dataService.listInscripciones(convocatoria.id) };
}

export interface ConvocatoriaInput {
  sesiones: string[];
  cierraEl: string;
  mensaje?: string;
  /** Otras zonas a las que se abre desde el principio. */
  zonasExtra?: string[];
  /** Si a estos días del cierre faltan inscritos, se pide ayuda a las demás zonas. */
  ampliarDiasAntes?: number;
}

type Actor = { id: string; nombre: string; role: SessionUser["role"]; zona?: string };

/** Gestión nacional: abre zonas sin esperar a que su delegado acepte. */
const esNacional = (actor: Actor) => actor.role === "super_admin" || actor.role === "delegado_jueces";

function validarInput(input: ConvocatoriaInput, competition: Competition, template: RosterSession[]) {
  const enPlantilla = new Set(template.map((s) => s.sesion));
  const sesiones = [...new Set(input.sesiones)].filter((s) => enPlantilla.has(s));
  if (sesiones.length === 0) throw new UserFacingServiceError("Elige al menos una sesión de la plantilla.", 400);
  if (sesiones.length !== new Set(input.sesiones).size) {
    throw new UserFacingServiceError("Alguna sesión ya no está en la plantilla. Recarga la página.", 409);
  }
  if (!ISO_DATE.test(input.cierraEl)) throw new UserFacingServiceError("Fecha límite no válida.", 400);
  if (input.cierraEl < todayIso()) throw new UserFacingServiceError("La fecha límite no puede ser anterior a hoy.", 400);
  if (input.cierraEl > competition.fecha) {
    throw new UserFacingServiceError("La fecha límite tiene que ser anterior al campeonato.", 400);
  }
  const mensaje = input.mensaje?.trim() || undefined;
  if (mensaje && mensaje.length > MAX_MENSAJE) {
    throw new UserFacingServiceError(`El mensaje no puede pasar de ${MAX_MENSAJE} caracteres.`, 400);
  }
  return { sesiones, cierraEl: input.cierraEl, mensaje };
}

/** Lanzar la convocatoria de un campeonato. Quien llama ya comprobó el permiso. */
export async function crearConvocatoria(
  actor: Actor,
  competition: Competition,
  template: RosterSession[],
  input: ConvocatoriaInput,
): Promise<Convocatoria> {
  if (isCompetitionPast(competition)) throw new UserFacingServiceError("El campeonato ya se ha celebrado.", 400);
  const zona = resolveZoneCode(competition.zona);
  if (!zona) {
    throw new UserFacingServiceError("El campeonato no tiene zona: asígnale una para saber a qué jueces convocar.", 400);
  }
  const valid = validarInput(input, competition, template);
  const ampliar = input.ampliarDiasAntes;
  if (ampliar !== undefined && (!Number.isInteger(ampliar) || ampliar < 1 || ampliar > 60)) {
    throw new UserFacingServiceError("Los días para pedir ayuda a otras zonas van de 1 a 60.", 400);
  }
  const zonas: ConvocatoriaZona[] = [
    { zona, estado: "aceptada", origen: "propia", resueltaPor: actor.nombre },
    ...zonasNuevas(actor, zona, input.zonasExtra ?? [], "delegado"),
  ];
  const convocatoria = await dataService.insertConvocatoria({
    competitionId: competition.id,
    estado: "abierta",
    ...valid,
    ampliarDiasAntes: ampliar,
    zonas,
    creadaPor: actor.nombre,
    creadaPorId: actor.id,
  });
  await avisarZonas(convocatoria, competition, zonas);
  return convocatoria;
}

/** Zonas válidas, distintas de la propia, aceptadas o pendientes según quién las abre. */
function zonasNuevas(actor: Actor, propia: string, pedidas: string[], origen: "delegado" | "automatica"): ConvocatoriaZona[] {
  const codes = [
    ...new Set(pedidas.map((z) => resolveZoneCode(z) as string | undefined).filter((z): z is string => !!z && z !== propia)),
  ];
  // La ampliación automática siempre espera al delegado de la otra zona: así
  // lo decide la AEP para no meter jueces en un campeonato sin que su zona lo
  // sepa. Un nacional que abre a mano sí la acepta en el acto.
  const directa = origen === "delegado" && esNacional(actor);
  return codes.map((code) => ({
    zona: code,
    estado: directa ? "aceptada" : "pendiente",
    origen,
    resueltaPor: directa ? actor.nombre : undefined,
  }));
}

/** Abrir una convocatoria viva a más zonas. */
export async function abrirAOtrasZonas(
  actor: Actor,
  convocatoria: Convocatoria,
  competition: Competition,
  zonas: string[],
): Promise<Convocatoria> {
  if (!isConvocatoriaAbierta(convocatoria) || isCompetitionPast(competition)) {
    throw new UserFacingServiceError("La convocatoria ya está cerrada: reábrela antes de sumar zonas.", 409);
  }
  const propia = resolveZoneCode(competition.zona) ?? "";
  // Una zona que dijo que no se puede volver a pedir: sus circunstancias
  // cambian, y sin esto un rechazo por error no tenía vuelta atrás.
  const yaEstan = new Set(convocatoria.zonas.filter((z) => z.estado !== "rechazada").map((z) => z.zona));
  const nuevas = zonasNuevas(actor, propia, zonas, "delegado").filter((z) => !yaEstan.has(z.zona));
  if (nuevas.length === 0) throw new UserFacingServiceError("Esas zonas ya están en la convocatoria.", 400);
  await dataService.addConvocatoriaZonas(convocatoria.id, nuevas);
  const updated = (await dataService.getConvocatoria(convocatoria.id))!;
  const repetidas = new Set(convocatoria.zonas.filter((z) => z.estado === "rechazada").map((z) => z.zona));
  await avisarZonas(updated, competition, nuevas, repetidas);
  return updated;
}

/**
 * El delegado de la zona invitada (o la gestión nacional) acepta o rechaza
 * que sus jueces vean la convocatoria.
 */
export async function resolverZona(actor: Actor, convocatoriaId: string, zona: string, aceptar: boolean): Promise<void> {
  const code = resolveZoneCode(zona);
  if (!code) throw new UserFacingServiceError("Zona no válida.", 400);
  const puede = esNacional(actor) || (actor.role === "delegado_zona" && !!actor.zona && zonesMatch(actor.zona, code));
  if (!puede) throw new UserFacingServiceError("Solo el delegado de esa zona puede responder.", 403);
  const convocatoria = await dataService.getConvocatoria(convocatoriaId);
  if (!convocatoria || convocatoria.estado === "cancelada") {
    throw new UserFacingServiceError("La convocatoria ya no existe.", 404);
  }
  // Aceptar una convocatoria cerrada mandaría a sus jueces un «puedes
  // apuntarte» que ya no es verdad. Rechazarla sí se puede siempre.
  if (aceptar && !isConvocatoriaAbierta(convocatoria)) {
    throw new UserFacingServiceError("La convocatoria ya está cerrada.", 409);
  }
  const ok = await dataService.resolverConvocatoriaZona(convocatoriaId, code, aceptar ? "aceptada" : "rechazada", actor.nombre);
  if (!ok) throw new UserFacingServiceError("Esa petición ya estaba respondida.", 409);
  const data = await dataService.getCompetitionWithRoster(convocatoria.competitionId);
  const nombre = data?.competition.nombre ?? "un campeonato";
  if (aceptar && data) {
    await avisar(await cuentasDeJuecesDeZona(code), {
      tipo: "convocatoria-nueva",
      titulo: `Convocatoria: ${nombre}`,
      cuerpo: `Puedes apuntarte hasta el ${fechaLarga(convocatoria.cierraEl)}.`,
      href: `/portal/convocatorias/${convocatoria.id}`,
      clave: `conv:${convocatoria.id}:nueva`,
    });
  }
  if (convocatoria.creadaPorId) {
    await avisar([convocatoria.creadaPorId], {
      tipo: "zona-resuelta",
      titulo: `${zoneUiName(code)} ${aceptar ? "se suma" : "no se suma"} a la convocatoria`,
      cuerpo: `${nombre}: ${aceptar ? "sus jueces ya pueden apuntarse." : "su delegado ha rechazado la petición."}`,
      href: `/competitions/${convocatoria.competitionId}`,
    });
  }
}

/** Peticiones de sumarse que puede responder este usuario. */
export async function solicitudesParaUsuario(user: Actor): Promise<SolicitudDeZona[]> {
  let pendientes: ZonaPendiente[];
  if (esNacional(user)) pendientes = await dataService.listZonasPendientes();
  else if (user.role === "delegado_zona" && user.zona) {
    const code = resolveZoneCode(user.zona);
    pendientes = code ? await dataService.listZonasPendientes(code) : [];
  } else return [];
  if (pendientes.length === 0) return [];
  // Cada convocatoria y cada campeonato se leen una sola vez, todos a la vez.
  // Antes eran dos o tres viajes seguidos POR petición, y la portada esperaba
  // a todos: las pendientes de convocatorias ya cerradas no las resuelve nadie
  // y se acumulan (hasta 4 por ampliación automática, la misma convocatoria).
  const convocatorias = new Map(
    (await dataService.listConvocatoriasPorIds(pendientes.map((p) => p.convocatoriaId))).map((c) => [c.id, c]),
  );
  // Solo los campeonatos de las que siguen abiertas, como antes.
  const competitionIds = [
    ...new Set([...convocatorias.values()].filter((c) => isConvocatoriaAbierta(c)).map((c) => c.competitionId)),
  ];
  const competitions = new Map(
    await Promise.all(
      competitionIds.map(async (id) => [id, await dataService.getCompetitionWithRoster(id)] as const),
    ),
  );
  const out: SolicitudDeZona[] = [];
  // En el orden de `pendientes` (las más recientes primero).
  for (const p of pendientes) {
    const c = convocatorias.get(p.convocatoriaId);
    if (!c || !isConvocatoriaAbierta(c)) continue;
    const data = competitions.get(c.competitionId);
    if (!data || isCompetitionPast(data.competition)) continue;
    out.push({
      ...p,
      competitionId: c.competitionId,
      competitionName: data.competition.nombre,
      competitionZona: data.competition.zona,
      fecha: data.competition.fecha,
      cierraEl: c.cierraEl,
    });
  }
  return out;
}

export interface ConvocatoriaPatch {
  estado?: "abierta" | "cerrada" | "cancelada";
  cierraEl?: string;
  mensaje?: string;
  sesiones?: string[];
}

export async function actualizarConvocatoria(
  convocatoria: Convocatoria,
  competition: Competition,
  template: RosterSession[],
  patch: ConvocatoriaPatch,
): Promise<Convocatoria> {
  if (convocatoria.estado === "cancelada" && patch.estado !== "abierta") {
    throw new UserFacingServiceError("La convocatoria está cancelada.", 409);
  }
  // Sin `sesiones` en el cambio, las guardadas que sigan en la plantilla: si
  // después se quitó una sesión de la plantilla, reabrir o cambiar la fecha no
  // puede quedar bloqueado por ella (el diálogo no reenvía las sesiones).
  const enPlantilla = new Set(template.map((x) => x.sesion));
  const merged = {
    sesiones: patch.sesiones ?? convocatoria.sesiones.filter((x) => enPlantilla.has(x)),
    cierraEl: patch.cierraEl ?? convocatoria.cierraEl,
    mensaje: patch.mensaje ?? convocatoria.mensaje,
  };
  // Reabrir o cambiar fechas y sesiones se valida igual que al lanzarla; cerrar
  // o cancelar no (se puede cerrar una convocatoria cuya fecha ya pasó).
  const reabre = patch.estado === "abierta" || patch.cierraEl !== undefined || patch.sesiones !== undefined;
  const valid = reabre ? validarInput(merged, competition, template) : { ...merged };
  const updated = await dataService.updateConvocatoria(convocatoria.id, {
    estado: patch.estado,
    cierraEl: patch.cierraEl !== undefined ? valid.cierraEl : undefined,
    sesiones:
      patch.sesiones !== undefined || (reabre && valid.sesiones.length !== convocatoria.sesiones.length)
        ? valid.sesiones
        : undefined,
    mensaje: patch.mensaje !== undefined ? (patch.mensaje.trim() || "") : undefined,
  });
  if (!updated) throw new UserFacingServiceError("La convocatoria ya no existe. Recarga la página.", 404);
  return updated;
}

/**
 * Lo que cambió en la convocatoria y afecta a quien ya se había apuntado: que
 * se cancele o que quiten una de sus sesiones. Cerrar el plazo o moverlo no cambia nada para quien ya está dentro.
 */
export async function notificarCambioDeConvocatoria(
  antes: Convocatoria,
  ahora: Convocatoria,
  competition: Competition,
): Promise<void> {
  if (isCompetitionPast(competition)) return;
  try {
    const cancelada = ahora.estado === "cancelada" && antes.estado !== "cancelada";
    const quitadas = new Set(antes.sesiones.filter((s) => !ahora.sesiones.includes(s)));
    if (!cancelada && quitadas.size === 0) return;
    // Quien ya está designado tiene que ir igual: cancelar la convocatoria no
    // toca la tarima aprobada, y este aviso le diría lo contrario. A quien está
    // en una sin aprobar sí se le avisa, y por eso el texto no da nada por hecho.
    const designados = new Set(await juecesYaDesignados(competition));
    const inscripciones = (await dataService.listInscripciones(ahora.id)).filter((i) => !designados.has(i.refereeId));
    if (cancelada) {
      await avisar(await cuentasDeJueces([...new Set(inscripciones.map((i) => i.refereeId))]), {
        tipo: "convocatoria-cambio",
        titulo: `Convocatoria cancelada: ${competition.nombre}`,
        cuerpo: `${fechasYSede(competition)}. Te habías apuntado: solo tendrás que ir si te llega una designación.`,
        href: "/portal/convocatorias",
      });
      return;
    }
    const afectados = inscripciones.filter((i) => quitadas.has(i.sesion)).map((i) => i.refereeId);
    await avisar(await cuentasDeJueces([...new Set(afectados)]), {
      tipo: "convocatoria-cambio",
      titulo: `Cambia la convocatoria: ${competition.nombre}`,
      cuerpo: "Se ha quitado una sesión a la que te habías apuntado. Mira si puedes ir a otra.",
      href: `/portal/convocatorias/${ahora.id}`,
    });
  } catch (err) {
    console.error("[convocatorias.notificarCambioDeConvocatoria]", err);
  }
}

// ── Portal ─────────────────────────────────────────────────────────────────

/**
 * Lo que una convocatoria enseña al juez y no depende de su ficha: el
 * campeonato, la plantilla y si esas fechas ya está designado en otro. Se
 * separa para pedirlo a la vez que su sanción y sus inscripciones.
 */
async function vistaBase(convocatoria: Convocatoria, refereeId: string) {
  // El mapa de ocupación solo necesita el id del campeonato: se pide junto a
  // la tarima, no después. Su error se aplaza: como antes, un campeonato que
  // no existe o ya pasó devuelve `null` sin depender de él.
  const busyPromise = dataService.getRefereeBusyMap(convocatoria.competitionId);
  busyPromise.catch(() => undefined);
  const data = await dataService.getCompetitionWithRoster(convocatoria.competitionId);
  if (!data || isCompetitionPast(data.competition)) return null;
  const { competition, roster } = data;
  // Solo designaciones de tarimas APROBADAS: un borrador de otro delegado no
  // se enseña al juez (el mismo criterio que «Mis sesiones»).
  const busy = (await busyPromise)[refereeId] ?? [];
  // Todas a la vez, pero se elige igual que el bucle de antes (que iba una a
  // una): la primera aprobada en el orden del mapa, y un fallo de lectura solo
  // cuenta si el bucle habría llegado a esa.
  const others = await Promise.allSettled(busy.map((b) => dataService.getCompetition(b.competitionId)));
  let designadoEn: string | undefined;
  for (const [i, b] of busy.entries()) {
    const other = others[i]!;
    if (other.status === "rejected") throw other.reason;
    if (other.value && isRosterLockedByApproval(other.value.aprobacion)) {
      designadoEn = b.competitionName;
      break;
    }
  }
  return { convocatoria, competition, template: roster.template, designadoEn };
}

function vistaParaJuez(
  base: NonNullable<Awaited<ReturnType<typeof vistaBase>>>,
  ctx: {
    referee: import("@/lib/types").Referee;
    sanciones: RefereeSanction[];
    inscritas: Set<string>;
  },
): PortalConvocatoria {
  const { convocatoria, competition, template, designadoEn } = base;
  // Una sanción que aún no ha empezado no bloquea al juez hoy, pero sí para un
  // campeonato que cae dentro de ella.
  const enEsasFechas = ctx.sanciones.some(
    (s) => s.status === "activa" && s.fechaInicio <= competition.fechaFin && s.fechaFin >= competition.fecha,
  );
  const general =
    bloqueoGeneral({ referee: ctx.referee, tieneSancionActiva: ctx.sanciones.some(isSanctionActive) }) ??
    (enEsasFechas ? "Tienes una sanción en las fechas de este campeonato." : undefined);
  const byKey = new Map(template.map((s) => [s.sesion, s]));
  return {
    id: convocatoria.id,
    competitionId: competition.id,
    competitionName: competition.nombre,
    tipo: competition.tipo,
    sede: competition.sede,
    zona: competition.zona,
    fecha: competition.fecha,
    fechaFin: competition.fechaFin,
    cierraEl: convocatoria.cierraEl,
    mensaje: convocatoria.mensaje,
    otraZona: !zonesMatch(competition.zona, ctx.referee.zona),
    abierta: isConvocatoriaAbierta(convocatoria),
    bloqueo: general,
    aviso: designadoEn ? `Esas fechas ya estás designado en ${designadoEn}. Apúntate solo a las sesiones a las que llegues.` : undefined,
    sesiones: convocatoria.sesiones.map((key) => {
      const s = byKey.get(key);
      return {
        session: key,
        nombre: s?.nombre || key,
        dia: etiquetaDia(s?.dia, template, competition),
        horarioCompeticion: s?.horarioCompeticion ?? "",
        horarioPesaje: s?.horarioPesaje ?? "",
        inscrito: ctx.inscritas.has(key),
        bloqueo: bloqueoSesion(s),
      };
    }),
  };
}

/**
 * La parte de la vista que depende del juez (sanción e inscripciones), a la
 * vez que la de cada convocatoria. La ficha llega ya leída: antes se volvía a
 * pedir aquí, y las vistas no empezaban hasta tenerlo todo.
 */
async function contextoYBases(refereeId: string, convocatorias: Convocatoria[]) {
  const [sanciones, mias, bases] = await Promise.all([
    dataService.listRefereeSanctions(refereeId),
    dataService.listInscripcionesDeJuez(refereeId, convocatorias.map((c) => c.id)),
    Promise.all(convocatorias.map((c) => vistaBase(c, refereeId))),
  ]);
  return { sanciones, mias, bases };
}

/** Las convocatorias abiertas para el juez (su zona, aceptada). */
export async function convocatoriasParaJuez(refereeId: string): Promise<PortalConvocatoria[]> {
  const referee = await dataService.getReferee(refereeId);
  if (!referee) return [];
  const abiertas = await dataService.listConvocatoriasAbiertasParaZona(referee.zona, todayIso());
  // Sin convocatorias no se lee ni la sanción: su fallo no tumba la lista vacía.
  if (abiertas.length === 0) return [];
  const { sanciones, mias, bases } = await contextoYBases(refereeId, abiertas);
  const views = bases
    .filter((b): b is NonNullable<typeof b> => b !== null)
    .map((b) =>
      vistaParaJuez(b, {
        referee,
        sanciones,
        inscritas: new Set(mias.filter((i) => i.convocatoriaId === b.convocatoria.id).map((i) => i.sesion)),
      }),
    );
  return views.sort((a, b) => a.fecha.localeCompare(b.fecha));
}

/** Una convocatoria concreta, si el juez la puede ver. */
export async function convocatoriaParaJuez(refereeId: string, convocatoriaId: string): Promise<PortalConvocatoria | null> {
  const [convocatoria, referee] = await Promise.all([
    dataService.getConvocatoria(convocatoriaId),
    dataService.getReferee(refereeId),
  ]);
  // Una convocatoria que no llega a su zona no existe para él (404, no 403:
  // no se confirma que exista). Se comprueba antes de leer nada más.
  if (!convocatoria || !referee || !zonaConvocada(convocatoria, referee.zona)) return null;
  if (convocatoria.estado === "cancelada") return null;
  const { sanciones, mias, bases } = await contextoYBases(refereeId, [convocatoria]);
  const base = bases[0];
  if (!base) return null;
  return vistaParaJuez(base, { referee, sanciones, inscritas: new Set(mias.map((i) => i.sesion)) });
}

/** El juez se apunta a una sesión. Devuelve la convocatoria actualizada. */
export async function apuntarse(
  refereeId: string,
  convocatoriaId: string,
  sesion: string,
  nota?: string,
): Promise<PortalConvocatoria> {
  const vista = await convocatoriaParaJuez(refereeId, convocatoriaId);
  if (!vista) throw new UserFacingServiceError("Esta convocatoria no está disponible para ti.", 404);
  if (!vista.abierta) throw new UserFacingServiceError("La convocatoria ya está cerrada.", 409);
  if (vista.bloqueo) throw new UserFacingServiceError(vista.bloqueo, 409);
  const s = vista.sesiones.find((x) => x.session === sesion);
  if (!s) throw new UserFacingServiceError("Esa sesión no está en la convocatoria.", 400);
  if (s.bloqueo) throw new UserFacingServiceError(s.bloqueo, 409);
  const notaLimpia = nota?.trim() || undefined;
  if (notaLimpia && notaLimpia.length > MAX_NOTA) {
    throw new UserFacingServiceError(`La nota no puede pasar de ${MAX_NOTA} caracteres.`, 400);
  }
  await dataService.insertInscripcion({ convocatoriaId, refereeId, sesion, nota: notaLimpia });
  return { ...vista, sesiones: vista.sesiones.map((x) => (x.session === sesion ? { ...x, inscrito: true } : x)) };
}

/** El juez se retira de una sesión (solo mientras la convocatoria siga abierta). */
export async function retirarse(refereeId: string, convocatoriaId: string, sesion: string): Promise<PortalConvocatoria> {
  const vista = await convocatoriaParaJuez(refereeId, convocatoriaId);
  if (!vista) throw new UserFacingServiceError("Esta convocatoria no está disponible para ti.", 404);
  // Cerrada, el delegado ya está montando la tarima con lo apuntado: retirarse
  // es avisarle a él, no borrar la fila sin que se entere.
  if (!vista.abierta) {
    throw new UserFacingServiceError("La convocatoria ya está cerrada. Si no puedes ir, avisa a tu delegado.", 409);
  }
  await dataService.deleteInscripcion(convocatoriaId, refereeId, sesion);
  return { ...vista, sesiones: vista.sesiones.map((x) => (x.session === sesion ? { ...x, inscrito: false } : x)) };
}


// ── Avisos ─────────────────────────────────────────────────────────────────

function fechaLarga(iso: string): string {
  return formatDateRange(iso, iso);
}

/**
 * Manda el mismo aviso a varias personas. Un fallo aquí se registra y no
 * rompe lo que lo provocó: lanzar una convocatoria no puede fallar porque la
 * campana no se pudo escribir.
 */
async function avisar(userIds: string[], n: Omit<NuevaNotificacion, "userId">): Promise<boolean> {
  const unicos = [...new Set(userIds.filter(Boolean))];
  if (unicos.length === 0) return true;
  try {
    await entregarAvisos(unicos.map((userId) => ({ ...n, userId })));
    return true;
  } catch (err) {
    console.error("[convocatorias.avisar]", err);
    return false;
  }
}

/** Avisa a los jueces de las zonas aceptadas y a los delegados de las pendientes. */
async function avisarZonas(
  convocatoria: Convocatoria,
  competition: Competition,
  zonas: ConvocatoriaZona[],
  /** Zonas que ya la rechazaron: su aviso anterior no puede tapar al nuevo. */
  repetidas: ReadonlySet<string> = new Set(),
): Promise<boolean> {
  let ok = true;
  try {
    for (const z of zonas) {
      if (z.estado === "aceptada") {
        const enviado = await avisar(await cuentasDeJuecesDeZona(z.zona), {
          tipo: "convocatoria-nueva",
          titulo: `Convocatoria: ${competition.nombre}`,
          cuerpo: `${fechaLarga(competition.fecha)} · ${competition.sede}. Puedes apuntarte hasta el ${fechaLarga(convocatoria.cierraEl)}.`,
          href: `/portal/convocatorias/${convocatoria.id}`,
          clave: `conv:${convocatoria.id}:nueva`,
        });
        ok &&= enviado;
      } else if (z.estado === "pendiente") {
        // Sin delegado en esa zona, la petición la ve la gestión nacional.
        const delegados = await delegadosDeZona(z.zona);
        const enviado = await avisar(delegados.length ? delegados : await gestionNacional(), {
          tipo: "zona-solicitada",
          titulo: `${competition.nombre} pide jueces de ${zoneUiName(z.zona)}`,
          cuerpo:
            z.origen === "automatica"
              ? `Faltan inscritos y la convocatoria pide ayuda a las demás zonas. Acepta para que tus jueces la vean.`
              : `${competition.zona ? zoneUiName(competition.zona) : "Otra zona"} quiere abrir su convocatoria a tus jueces. Acepta para que la vean.`,
          href: "/",
          clave: `conv:${convocatoria.id}:zona:${z.zona}${repetidas.has(z.zona) ? `:${Date.now()}` : ""}`,
        });
        ok &&= enviado;
      }
    }
  } catch (err) {
    console.error("[convocatorias.avisarZonas]", err);
    return false;
  }
  return ok;
}

// ── Revisión periódica (ampliación automática y recordatorio de cierre) ────

let ultimaRevision = 0;
const CADA = 5 * 60 * 1000;

/** Plazas de una sesión (competición + pesaje). */
function plazasDeSesion(session: RosterSession | undefined): number {
  if (!session) return 0;
  return sessionRoleEntries(session).reduce((a, r) => a + Math.max(0, Math.floor(Number(r.slots) || 0)), 0);
}

/**
 * Corre una vez al día (cron de Vercel) y además cuando alguien abre el panel,
 * una tarima o el portal, como mucho cada 5 minutos por instancia. Lo que
 * escribe es condicional (`ampliada_at IS NULL`, claves de aviso únicas), así
 * que dos instancias a la vez no duplican nada. Devuelve `false` si falló algo,
 * también un aviso.
 *
 * `diaria` (el cron) no espera esos 5 minutos y además repite los avisos de
 * ampliación que no llegaran a salir; los que salieron no se duplican.
 */
export async function revisarConvocatorias(now = Date.now(), { diaria = false } = {}): Promise<boolean> {
  if (!diaria && now - ultimaRevision < CADA) return true;
  ultimaRevision = now;
  let ok = true;
  try {
    const hoy = todayIso();
    for (const c of await dataService.listConvocatoriasParaAmpliar()) {
      if (!c.ampliarDiasAntes || hoy < addDaysIso(c.cierraEl, -c.ampliarDiasAntes) || hoy > c.cierraEl) continue;
      const data = await dataService.getCompetitionWithRoster(c.competitionId);
      if (!data) continue;
      const inscripciones = await dataService.listInscripciones(c.id);
      const porSesion = new Map<string, number>();
      for (const i of inscripciones) porSesion.set(i.sesion, (porSesion.get(i.sesion) ?? 0) + 1);
      const faltan = c.sesiones.some((key) => (porSesion.get(key) ?? 0) < plazasDeSesion(data.roster.template.find((s) => s.sesion === key)));
      if (!faltan) continue;
      if (!(await dataService.marcarConvocatoriaAmpliada(c.id))) continue;
      const propia = resolveZoneCode(data.competition.zona) ?? "";
      const yaEstan = new Set(c.zonas.map((z) => z.zona));
      const otras = AEP_MACRO_ZONES.map((z) => z.id as string).filter((code) => code !== propia && !yaEstan.has(code));
      const nuevas = zonasNuevas({ id: "", nombre: "Ampliación automática", role: "solo_ver" }, propia, otras, "automatica");
      await dataService.addConvocatoriaZonas(c.id, nuevas);
      ok = (await avisarZonas(c, data.competition, nuevas)) && ok;
    }

    // Recordatorio: cierra mañana, a quien aún no se ha apuntado a nada.
    const manana = addDaysIso(hoy, 1);
    for (const c of await dataService.listConvocatoriasAbiertas(hoy)) {
      const sinRespuesta = diaria ? c.zonas.filter((z) => z.estado === "pendiente" && z.origen === "automatica") : [];
      if (c.cierraEl !== manana && sinRespuesta.length === 0) continue;
      const data = await dataService.getCompetitionWithRoster(c.competitionId);
      if (!data) continue;
      ok = (await avisarZonas(c, data.competition, sinRespuesta)) && ok;
      if (c.cierraEl !== manana) continue;
      const apuntados = new Set((await dataService.listInscripciones(c.id)).map((i) => i.refereeId));
      const referees = await dataService.getReferees();
      const zonas = c.zonas.filter((z) => z.estado === "aceptada").map((z) => z.zona);
      const pendientes = referees.filter(
        (r) => !apuntados.has(r.id) && r.estado === "Activo" && r.disp && zonas.some((z) => zonesMatch(r.zona, z)),
      );
      const enviado = await avisar(await cuentasDeJueces(pendientes.map((r) => r.id)), {
        tipo: "convocatoria-cierra",
        titulo: `Mañana cierra: ${data.competition.nombre}`,
        cuerpo: "Si vas a poder ir a alguna sesión, apúntate hoy.",
        href: `/portal/convocatorias/${c.id}`,
        // Con la fecha en la clave: si se alarga el plazo, hay recordatorio nuevo.
        clave: `conv:${c.id}:cierra:${c.cierraEl}`,
      });
      ok &&= enviado;
    }
    return ok;
  } catch (err) {
    console.error("[convocatorias.revisar]", err);
    // Se repite al minuto, no en cada página: si la base va mal, no ayuda.
    ultimaRevision = now - CADA + 60_000;
    return false;
  }
}

// ── Designación ────────────────────────────────────────────────────────────

const PLANTILLA_CAMBIADA = "Plantilla actualizada";

/** Puestos de cada juez, ordenados, para comparar dos tarimas. */
function puestosPorJuez(assignments: AssignmentsMap): Map<string, string> {
  const out = new Map<string, string[]>();
  for (const [slot, refereeId] of Object.entries(assignments)) {
    if (refereeId) out.set(refereeId, [...(out.get(refereeId) ?? []), slot]);
  }
  return new Map([...out].map(([id, slots]) => [id, slots.sort().join("|")]));
}

/** La tarima que estaba aprobada antes de esta propuesta, si la hubo. */
export function aprobacionAnterior(
  propuestas: ApprovalProposal[],
  competitionId: string,
  aprobacionId: string,
): ApprovalProposal | undefined {
  return propuestas
    .filter((p) => p.competitionId === competitionId && p.id !== aprobacionId && p.status === "aprobado")
    .sort((a, b) => (b.reviewedAt ?? b.submittedAt).localeCompare(a.reviewedAt ?? a.submittedAt))[0];
}

/** Entradas que devuelve `getRosterHistory`: con la lista llena puede faltar lo anterior. */
const MAX_HISTORIAL = 200;

/**
 * Borra las respuestas que ya no valen y devuelve quién sigue confirmado. Si
 * algo no se puede leer, se pregunta a todos: repetir una pregunta es mejor
 * que quedarse sin avisar a nadie.
 */
async function confirmacionesQueSiguen(
  competitionId: string,
  ahora: Map<string, string>,
  antes: Map<string, string>,
  aprobadaEl: string | undefined,
): Promise<Set<string>> {
  const siguen = new Set<string>();
  const desde = Date.parse(aprobadaEl ?? "");
  if (!Number.isNaN(desde)) {
    try {
      const [respuestas, historial] = await Promise.all([
        dataService.getDesignacionRespuestas(competitionId),
        dataService.getRosterHistory(competitionId),
      ]);
      const recientes = historial.filter((h) => !(Date.parse(h.at) < desde));
      const plantillaIgual =
        recientes.length < MAX_HISTORIAL && !recientes.some((h) => h.action === PLANTILLA_CAMBIADA);
      if (plantillaIgual) {
        for (const [id, r] of Object.entries(respuestas)) {
          if (r.estado === "confirmada" && ahora.has(id) && ahora.get(id) === antes.get(id)) siguen.add(id);
        }
      }
      await dataService.clearDesignacionRespuestas(
        competitionId,
        Object.keys(respuestas).filter((id) => !siguen.has(id)),
      );
      return siguen;
    } catch (err) {
      console.error("[convocatorias.confirmacionesQueSiguen]", err);
    }
  }
  await dataService
    .clearDesignacionRespuestas(competitionId)
    .catch((err) => console.error("[convocatorias.borrarRespuestas]", err));
  return new Set();
}

/**
 * Tras aprobar la tarima: aviso a quien entra o cambia de puesto, y a quien
 * deja de estar respecto a la tarima aprobada antes (`anterior`).
 *
 * Quien ya confirmó y conserva los mismos puestos no tiene que repetirlo. Un
 * «no puedo» sí se vuelve a preguntar: si sigue en la tarima, algo se habló.
 * Y si la plantilla cambió entre medias, sus horas pueden ser otras, así que
 * se pregunta a todos.
 */
export async function notificarDesignacion(
  competitionId: string,
  aprobacionId: string,
  anterior?: ApprovalProposal,
): Promise<void> {
  try {
    const data = await dataService.getCompetitionWithRoster(competitionId);
    if (!data) return;
    const { competition } = data;
    const ahora = puestosPorJuez(data.roster.assignments);
    const antes = puestosPorJuez(anterior?.assignments ?? {});
    const confirmados = await confirmacionesQueSiguen(competitionId, ahora, antes, anterior?.reviewedAt);

    await avisar(await cuentasDeJueces([...ahora.keys()].filter((id) => !confirmados.has(id))), {
      tipo: "designacion",
      titulo: `Designado en ${competition.nombre}`,
      cuerpo: `${fechasYSede(competition)}. Mira tus sesiones y confirma que vas.`,
      href: "/portal/sesiones",
      clave: `desig:${competitionId}:${aprobacionId}`,
    });
    if (isCompetitionPast(competition)) return;
    await avisar(await cuentasDeJueces([...antes.keys()].filter((id) => !ahora.has(id))), {
      tipo: "designacion-retirada",
      titulo: `Ya no estás designado en ${competition.nombre}`,
      cuerpo: `${fechasYSede(competition)}. La tarima ha cambiado y no tienes que ir. Si tienes dudas, habla con tu delegado.`,
      href: "/portal/sesiones",
      clave: `desig-baja:${competitionId}:${aprobacionId}`,
    });

    // Quien se apuntó y no ha entrado lo sabe ya, y no la víspera. Una vez por
    // convocatoria: reabrir y aprobar otra vez la tarima no lo repite.
    const convocatoria = await dataService.getLiveConvocatoria(competitionId);
    if (!convocatoria) return;
    const apuntados = new Set((await dataService.listInscripciones(convocatoria.id)).map((i) => i.refereeId));
    await avisar(await cuentasDeJueces([...apuntados].filter((id) => !ahora.has(id) && !antes.has(id))), {
      tipo: "no-seleccionado",
      titulo: `Esta vez no estás en ${competition.nombre}`,
      cuerpo: `${fechasYSede(competition)}. La tarima ya está cerrada. Gracias por apuntarte; si hay una baja, tu delegado puede llamarte.`,
      href: "/portal/convocatorias",
      clave: `noselec:${convocatoria.id}`,
    });
  } catch (err) {
    console.error("[convocatorias.notificarDesignacion]", err);
  }
}

/** El delegado que envió la propuesta se entera de la respuesta y del motivo. */
export async function notificarPropuestaRevisada(propuesta: ApprovalProposal, revisorId: string): Promise<void> {
  try {
    const destinatarios = propuesta.submittedById
      ? [propuesta.submittedById]
      : await delegadosDeZona(propuesta.zona);
    const aprobada = propuesta.status === "aprobado";
    const motivo = propuesta.comment?.trim();
    await avisar(destinatarios.filter((id) => id !== revisorId), {
      tipo: "propuesta-revisada",
      titulo: `Tarima ${aprobada ? "aprobada" : "rechazada"}: ${propuesta.competitionName}`.slice(0, 200),
      cuerpo: (motivo || (aprobada ? "Los jueces ya han recibido su designación." : "Revísala y vuelve a enviarla.")).slice(0, 1000),
      href: `/competitions/${propuesta.competitionId}`,
      clave: `propuesta:${propuesta.id}:${propuesta.reviewedAt ?? propuesta.status}`,
    });
  } catch (err) {
    console.error("[convocatorias.notificarPropuestaRevisada]", err);
  }
}

function fechasYSede(c: Pick<Competition, "fecha" | "fechaFin" | "sede">): string {
  return `${formatDateRange(c.fecha, c.fechaFin || c.fecha)} · ${c.sede}`;
}

/**
 * Cambió la fecha o la sede con la tarima ya aprobada. Lo que confirmaron los
 * jueces era para otro día u otro sitio: se les avisa y se vuelve a preguntar.
 * Si lo cambia un delegado de zona, la gestión nacional también se entera.
 *
 * Con la tarima reabierta solo se borran las respuestas: el aviso, ya con la
 * fecha nueva, sale al volver a aprobarla.
 */
export async function notificarCambioDeCampeonato(
  actor: Pick<Actor, "nombre" | "role">,
  antes: Competition,
  ahora: Competition,
): Promise<void> {
  if (isCompetitionPast(ahora)) return;
  const antesTexto = fechasYSede(antes);
  if (antesTexto === fechasYSede(ahora)) return;
  try {
    await dataService.clearDesignacionRespuestas(ahora.id);
    if (!isRosterLockedByApproval(antes.aprobacion)) return;
    const data = await dataService.getCompetitionWithRoster(ahora.id);
    if (!data) return;
    const ids = [...new Set(Object.values(data.roster.assignments).filter(Boolean))];
    await avisar(await cuentasDeJueces(ids), {
      tipo: "designacion-cambio",
      titulo: `Cambia ${ahora.nombre}`,
      cuerpo: `Ahora: ${fechasYSede(ahora)}. Antes: ${antesTexto}. Confirma otra vez si puedes ir.`,
      href: "/portal/sesiones",
    });
    if (actor.role === "delegado_zona") {
      await avisar(await gestionNacional(), {
        tipo: "designacion-cambio",
        titulo: `${actor.nombre} ha cambiado ${ahora.nombre}, ya aprobado`,
        cuerpo: `Ahora: ${fechasYSede(ahora)}. Antes: ${antesTexto}.`,
        href: `/competitions/${ahora.id}`,
      });
    }
  } catch (err) {
    console.error("[convocatorias.notificarCambioDeCampeonato]", err);
  }
}

/**
 * A quién se le dijo que iba: la tarima si está aprobada o, si se reabrió
 * después, la última que se aprobó.
 */
export async function juecesYaDesignados(competition: Competition): Promise<string[]> {
  const assignments = isRosterLockedByApproval(competition.aprobacion)
    ? (await dataService.getCompetitionWithRoster(competition.id))?.roster.assignments
    : aprobacionAnterior(await dataService.getApprovals(), competition.id, "")?.assignments;
  return [...new Set(Object.values(assignments ?? {}).filter(Boolean))];
}

/** El campeonato se eliminó: quienes estaban designados no tienen que ir. */
export async function notificarCampeonatoEliminado(competition: Competition, refereeIds: string[]): Promise<void> {
  if (isCompetitionPast(competition)) return;
  try {
    await avisar(await cuentasDeJueces(refereeIds), {
      tipo: "designacion-retirada",
      titulo: `Anulado: ${competition.nombre}`,
      cuerpo: `${fechasYSede(competition)}. El campeonato se ha eliminado y no tienes que ir.`,
      href: "/portal/sesiones",
    });
  } catch (err) {
    console.error("[convocatorias.notificarCampeonatoEliminado]", err);
  }
}

/**
 * El juez confirma o rechaza su designación. Solo en una tarima aprobada en
 * la que esté, y antes de que acabe el campeonato.
 */
export async function responderDesignacion(
  refereeId: string,
  competitionId: string,
  estado: "confirmada" | "rechazada",
  motivo?: string,
): Promise<void> {
  const data = await dataService.getCompetitionWithRoster(competitionId);
  const asignado = !!data && Object.values(data.roster.assignments).includes(refereeId);
  if (!data || !asignado || !isRosterLockedByApproval(data.competition.aprobacion)) {
    throw new UserFacingServiceError("No tienes una designación aprobada en ese campeonato.", 404);
  }
  if (isCompetitionPast(data.competition)) throw new UserFacingServiceError("El campeonato ya se ha celebrado.", 409);
  const limpio = motivo?.trim() || undefined;
  if (estado === "rechazada" && !limpio) {
    throw new UserFacingServiceError("Cuéntale a tu delegado por qué no puedes ir.", 400);
  }
  if (limpio && limpio.length > MAX_NOTA) throw new UserFacingServiceError(`Máximo ${MAX_NOTA} caracteres.`, 400);
  const anterior = (await dataService.getRespuestasDeJuez(refereeId))[competitionId];
  await dataService.setDesignacionRespuesta(competitionId, refereeId, { estado, motivo: limpio });
  // Solo al pasar a «no puedo»: repetir la misma respuesta no vuelve a llenar
  // la campana de la gestión.
  if (estado === "rechazada" && anterior?.estado !== "rechazada") {
    const referee = await dataService.getReferee(refereeId);
    const delegados = data.competition.zona ? await delegadosDeZona(data.competition.zona) : [];
    await avisar([...delegados, ...(await gestionNacional())], {
      tipo: "designacion-rechazada",
      titulo: `${referee?.nombre ?? "Un juez"} no puede ir a ${data.competition.nombre}`,
      cuerpo: limpio,
      href: `/competitions/${competitionId}`,
    });
  }
}

/**
 * Se ha sancionado a un juez que ya está en tarimas de campeonatos que caen
 * dentro de la sanción. Nadie lo quita solo: se avisa a quien puede
 * sustituirlo, el delegado de cada campeonato y la gestión nacional.
 */
export async function avisarTarimasConSancionado(
  sancion: Pick<RefereeSanction, "id" | "refereeId" | "refereeName" | "fechaInicio" | "fechaFin">,
): Promise<string[]> {
  const perfil = await dataService.getJudgeProfile(sancion.refereeId);
  const afectados = (perfil?.competitionHistory ?? []).filter(
    (c) => !isCompetitionPast(c) && c.fecha <= sancion.fechaFin && (c.fechaFin || c.fecha) >= sancion.fechaInicio,
  );
  for (const c of afectados) {
    // Si falla la lectura de un delegado, la gestión nacional se entera igual,
    // y los demás campeonatos también se avisan.
    const [delegados, nacional] = await Promise.allSettled([
      dataService.getCompetition(c.competitionId).then((x) => (x?.zona ? delegadosDeZona(x.zona) : [])),
      gestionNacional(),
    ]);
    for (const r of [delegados, nacional]) {
      if (r.status === "rejected") console.error("[convocatorias.avisarTarimasConSancionado]", r.reason);
    }
    await avisar([delegados, nacional].flatMap((r) => (r.status === "fulfilled" ? r.value : [])), {
      tipo: "designado-sancionado",
      titulo: `Hay que sustituir a ${sancion.refereeName}`,
      cuerpo: `Tiene una sanción en las fechas de ${c.competitionName} (${fechaLarga(c.fecha)}) y está en su tarima.`,
      href: `/competitions/${c.competitionId}`,
      clave: `sancion:${sancion.id}:${c.competitionId}`,
    });
  }
  return afectados.map((c) => c.competitionName);
}
