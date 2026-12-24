import { macroZoneName, normalizeZoneInput, resolveZoneCode } from "@/lib/aep-zones";
import {
  buildSanctionMailto,
  daysUntil,
  isSanctionActive,
  resolveSanctionEndDate,
  todayIso,
  zoneLabel,
} from "@/lib/sanctions";
import { canSeeSanctionStatus, SANCTION_ACTIVITY } from "@/lib/permissions";
import type {
  RefereeSanction,
  SanctionAlert,
  SanctionDurationPreset,
  SessionUser,
  ZoneDelegate,
} from "@/lib/types";
import { createAdminClient } from "@/lib/supabase/admin";
import { mapSanction, sanctionToDbRow } from "@/server/db/sanction-mappers";
import { nextSeqId } from "@/server/store";
// La bitácora tiene un único punto de escritura, que además registra el fallo
// cuando el insert no entra. Estas dos líneas lo hacían a mano y en silencio:
// una sanción impuesta o revocada podía no dejar rastro sin que nadie se
// enterase, que es exactamente lo contrario de lo que sirve un registro.
import { pushActivity } from "@/server/services/supabase-helpers";
import { zoneVisibilityFilter } from "@/lib/zone-scope";

function db() {
  return createAdminClient();
}

async function findZoneDelegates(zona: string): Promise<ZoneDelegate[]> {
  const supabase = db();
  const zone = normalizeZoneInput(zona) ?? zona;
  const { data, error } = await supabase
    .from("profiles")
    .select("id, nombre, email, zona, activo, role")
    .eq("role", "delegado_zona")
    .eq("activo", true);
  // La lista de delegados y el mailto se congelan en la fila de la sanción y
  // no se vuelven a calcular nunca: con un fallo de lectura la sanción quedaba
  // guardada para siempre sin nadie a quien avisar y con el botón «Notificar»
  // apuntando a la nada.
  if (error) throw new Error(`profiles: ${error.message}`);
  return (data ?? [])
    .filter((p) => resolveZoneCode(String(p.zona)) === resolveZoneCode(zone))
    .map((p) => ({
      id: String(p.id),
      nombre: String(p.nombre),
      email: String(p.email),
    }));
}

/** La columna no existe: PostgREST (caché del esquema) y Postgres. */
const COLUMNA_INEXISTENTE = new Set(["PGRST204", "42703"]);

/**
 * Escribe la ficha. La app y la migración 048 se despliegan a la vez y sin
 * orden: hasta que existan sus columnas se guarda lo demás, porque dejar la
 * ficha sin sincronizar con la sanción es peor que perder el estado previo.
 */
async function actualizarFicha(refereeId: string, cambio: Record<string, unknown>): Promise<void> {
  const escribir = (c: Record<string, unknown>) => db().from("referees").update(c).eq("id", refereeId);
  let { error } = await escribir(cambio);
  if (error && COLUMNA_INEXISTENTE.has(error.code)) {
    const { estado_previo: _e, disp_previo: _d, ...resto } = cambio;
    ({ error } = await escribir(resto));
  }
  if (error) throw new Error(`referees: ${error.message}`);
}

async function markRefereeSanctioned(
  refereeId: string,
  sanctionId: string,
): Promise<void> {
  const supabase = db();
  const { data: ficha, error: readError } = await supabase
    .from("referees")
    .select("estado, disp")
    .eq("id", refereeId)
    .maybeSingle();
  if (readError) throw new Error(`referees: ${readError.message}`);
  // Se guarda cómo estaba para devolverlo igual al terminar. Con una segunda
  // sanción encima la ficha ya dice «Sancionado»: se conserva lo guardado.
  const previo =
    ficha && ficha.estado !== "Sancionado"
      ? { estado_previo: ficha.estado, disp_previo: ficha.disp }
      : {};
  await actualizarFicha(refereeId, {
    ...previo,
    estado: "Sancionado",
    disp: false,
    active_sanction_id: sanctionId,
  });
}

async function releaseSanctionedReferee(refereeId: string): Promise<void> {
  const supabase = db();
  const { data: ficha, error: readError } = await supabase
    .from("referees")
    .select("*")
    .eq("id", refereeId)
    .maybeSingle();
  if (readError) throw new Error(`referees: ${readError.message}`);
  // Si alguien lo pasó a «Inactivo» durante la sanción, esa decisión se
  // respeta: solo se limpian los datos de la sanción.
  const vuelve =
    ficha?.estado === "Sancionado"
      ? { estado: ficha.estado_previo ?? "Activo", disp: ficha.disp_previo ?? true }
      : {};
  await actualizarFicha(refereeId, {
    ...vuelve,
    active_sanction_id: null,
    estado_previo: null,
    disp_previo: null,
  });
}

/**
 * Deja la ficha del juez acorde con las sanciones que le quedan vivas.
 *
 * `fallbackActiveSanctionId` es la sanción que el llamante acaba de crear: si
 * la lectura falla sabemos que hay al menos una activa aunque no podamos ver
 * cuál vence más tarde.
 */
async function syncRefereeAfterSanctionChange(
  refereeId: string,
  options?: { fallbackActiveSanctionId?: string },
): Promise<void> {
  const supabase = db();
  const { data: active, error } = await supabase
    .from("referee_sanctions")
    .select("id")
    .eq("referee_id", refereeId)
    .eq("status", "activa")
    .lte("fecha_inicio", todayIso())
    .gte("fecha_fin", todayIso())
    .order("fecha_fin", { ascending: false })
    .limit(1)
    .maybeSingle();

  // Un fallo de lectura no es «no le queda ninguna sanción»: por esa vía se
  // liberaba —estado Activo, disp true, sin sanción activa en la ficha— a un
  // juez todavía sancionado, y el PATCH de la ficha, que sí lo comprueba, ya
  // no tenía nada que impedir. El juez volvía a aparecer como designable.
  if (error) {
    if (options?.fallbackActiveSanctionId) {
      await markRefereeSanctioned(refereeId, options.fallbackActiveSanctionId);
      return;
    }
    throw new Error(`referee_sanctions: ${error.message}`);
  }

  if (active?.id) {
    await markRefereeSanctioned(refereeId, String(active.id));
    return;
  }

  await releaseSanctionedReferee(refereeId);
}

// El barrido de expiración corre como máximo una vez cada 5 min por instancia:
// se ejecutaba en CADA listado de jueces y cada dashboard (2 consultas extra por
// request en el caso común "nada que expirar"). La deriva máxima de 5 min es
// irrelevante para sanciones cuya granularidad es de días.
const EXPIRE_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
let lastExpireSweepAt = 0;
/**
 * Jueces cuya sanción ya se marcó «cumplida» pero cuya ficha no se pudo
 * sincronizar. Soltar la marca de barrido no bastaba: el siguiente barrido
 * solo busca sanciones «activa», y esa ya no lo es, así que a ese juez no lo
 * volvía a tocar nadie. Se quedaba «Sancionado» para siempre, sin sanción
 * viva debajo, y por tanto fuera de cualquier tarima.
 */
const pendingRefereeSync = new Set<string>();

async function resyncPendingReferees(): Promise<void> {
  if (pendingRefereeSync.size === 0) return;
  const ids = [...pendingRefereeSync];
  const results = await Promise.allSettled(ids.map((rid) => syncRefereeAfterSanctionChange(rid)));
  results.forEach((r, i) => {
    if (r.status === "fulfilled") pendingRefereeSync.delete(ids[i]!);
  });
}

/**
 * Aplica las sanciones programadas cuyo día de inicio ya ha llegado: las que
 * están en vigor y cuyo juez todavía no tiene ninguna puesta en la ficha.
 */
async function aplicarProgramadas(): Promise<void> {
  const supabase = db();
  const hoy = todayIso();
  const { data: enVigor, error } = await supabase
    .from("referee_sanctions")
    .select("id, referee_id")
    .eq("status", "activa")
    .lte("fecha_inicio", hoy)
    .gte("fecha_fin", hoy);
  if (error) throw new Error(`referee_sanctions: ${error.message}`);
  const ids = [...new Set((enVigor ?? []).map((s) => String(s.referee_id)))];
  if (ids.length === 0) return;
  const { data: fichas, error: refError } = await supabase
    .from("referees")
    .select("id, active_sanction_id")
    .in("id", ids);
  if (refError) throw new Error(`referees: ${refError.message}`);
  // Sin sanción en la ficha, o con una que ya no está en vigor.
  const vigentes = new Set((enVigor ?? []).map((s) => String(s.id)));
  const sinMarcar = (fichas ?? []).filter((r) => !vigentes.has(String(r.active_sanction_id)));
  await Promise.all(sinMarcar.map((r) => syncRefereeAfterSanctionChange(String(r.id))));
}

/** Jueces con una sanción que cae, aunque sea un día, entre esas fechas. */
export async function juecesSancionadosEntre(desde: string, hasta: string): Promise<string[]> {
  const { data, error } = await db()
    .from("referee_sanctions")
    .select("referee_id")
    .eq("status", "activa")
    .lte("fecha_inicio", hasta)
    .gte("fecha_fin", desde);
  // Un fallo de lectura no es «nadie está sancionado».
  if (error) throw new Error(`referee_sanctions: ${error.message}`);
  return [...new Set((data ?? []).map((s) => String(s.referee_id)))];
}

export async function expireStaleSanctions(options?: { force?: boolean }): Promise<number> {
  const now = Date.now();
  if (!options?.force && now - lastExpireSweepAt < EXPIRE_SWEEP_INTERVAL_MS) return 0;
  lastExpireSweepAt = now;

  // Primero lo que quedó a medias la vez anterior.
  await resyncPendingReferees();
  // Un fallo aquí no tumba el listado que lanza el barrido: se suelta la marca
  // al final para volver a intentarlo en el siguiente.
  const aplicadas = await aplicarProgramadas().then(
    () => true,
    (err) => {
      console.error("[sanctions.aplicarProgramadas]", err);
      return false;
    },
  );
  if (!aplicadas) lastExpireSweepAt = 0;

  const supabase = db();
  const today = todayIso();
  const { data: expired, error: readError } = await supabase
    .from("referee_sanctions")
    .select("id, referee_id")
    .eq("status", "activa")
    .lt("fecha_fin", today);

  // La marca de barrido se pone antes de trabajar para evitar estampidas, pero
  // si el barrido no llega a hacerse hay que soltarla: si no, un fallo puntual
  // dejaba a los jueces «Sancionado» cinco minutos más de lo debido en cada
  // reintento.
  if (readError) {
    lastExpireSweepAt = 0;
    return 0;
  }

  if (!expired?.length) return 0;

  const ids = expired.map((r) => r.id);
  const { error: updateError } = await supabase
    .from("referee_sanctions")
    .update({ status: "cumplida", updated_at: new Date().toISOString() })
    .in("id", ids);
  // Sin esto se sincronizaban los jueces a «Activo» con las sanciones todavía
  // activas en la base de datos, y el siguiente barrido volvía a darles la
  // vuelta.
  if (updateError) {
    lastExpireSweepAt = 0;
    return 0;
  }

  const refereeIds = [...new Set(expired.map((r) => String(r.referee_id)))];
  // El barrido corre dentro del listado de jueces y del dashboard: si la ficha
  // de uno no se puede sincronizar, no se tumba la pantalla entera. Lo que sí
  // se hace es soltar la marca para que el siguiente listado vuelva a
  // intentarlo en vez de esperar cinco minutos.
  const synced = await Promise.allSettled(
    refereeIds.map((rid) => syncRefereeAfterSanctionChange(rid)),
  );
  synced.forEach((r, i) => {
    if (r.status === "rejected") pendingRefereeSync.add(refereeIds[i]!);
  });
  if (pendingRefereeSync.size > 0) {
    lastExpireSweepAt = 0;
  }
  return expired.length;
}

export async function listRefereeSanctions(
  refereeId: string,
): Promise<RefereeSanction[]> {
  const supabase = db();
  const { data, error } = await supabase
    .from("referee_sanctions")
    .select("*")
    .eq("referee_id", refereeId)
    .order("created_at", { ascending: false });
  // Una lista vacía por error de lectura presenta como limpio a un juez
  // sancionado: es justo la información por la que se consulta.
  if (error) throw new Error(`referee_sanctions: ${error.message}`);
  return (data ?? []).map((r) => mapSanction(r as Record<string, unknown>));
}

export async function getActiveSanction(
  refereeId: string,
): Promise<RefereeSanction | undefined> {
  const list = await listRefereeSanctions(refereeId);
  return list.find((s) => isSanctionActive(s));
}

export async function getRefereeSanction(
  sanctionId: string,
): Promise<RefereeSanction | undefined> {
  const supabase = db();
  const { data, error } = await supabase
    .from("referee_sanctions")
    .select("*")
    .eq("id", sanctionId)
    .maybeSingle();
  // Un fallo de lectura no es «esa sanción no existe». Se contestaba 404, y
  // quien había impuesto la sanción se encontraba con que había desaparecido.
  if (error) throw new Error(`referee_sanctions: ${error.message}`);
  return data ? mapSanction(data as Record<string, unknown>) : undefined;
}

export async function createRefereeSanction(input: {
  refereeId: string;
  refereeName: string;
  zona: string;
  motivo: string;
  fechaInicio: string;
  duration: SanctionDurationPreset;
  fechaFinCustom?: string;
  notas?: string;
  impuestaPor: SessionUser;
}): Promise<RefereeSanction> {
  const supabase = db();
  const fechaFin = resolveSanctionEndDate(
    input.fechaInicio,
    input.duration,
    input.fechaFinCustom,
  );
  const zona = normalizeZoneInput(input.zona) ?? input.zona;
  const delegates = await findZoneDelegates(zona);
  const id = nextSeqId("san");

  const draft: RefereeSanction = {
    id,
    refereeId: input.refereeId,
    refereeName: input.refereeName,
    zona,
    motivo: input.motivo.trim(),
    fechaInicio: input.fechaInicio,
    fechaFin,
    status: "activa",
    impuestaPorId: input.impuestaPor.id,
    impuestaPorNombre: input.impuestaPor.nombre,
    notas: input.notas?.trim() || undefined,
    delegateNotify: {
      delegates,
      mailtoUrl: "",
    },
  };
  draft.delegateNotify.mailtoUrl = buildSanctionMailto(delegates, draft);

  const row = {
    id,
    ...sanctionToDbRow(draft),
    impuesta_por_id: input.impuestaPor.id,
    created_at: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from("referee_sanctions")
    .insert(row)
    .select()
    .single();
  if (error) throw error;

  // Si aún no ha empezado, la ficha no se toca: el barrido la aplica en su día.
  const empezada = isSanctionActive(draft);
  // La sanción ya está guardada: si la ficha del juez no llega a marcarse,
  // queda designable con una sanción viva encima. Se avisa en claro en vez de
  // devolver un alta aparentemente correcta.
  try {
    if (empezada) await syncRefereeAfterSanctionChange(input.refereeId, { fallbackActiveSanctionId: id });
  } catch (syncError) {
    const detail = syncError instanceof Error ? syncError.message : String(syncError);
    throw new Error(
      `La sanción se guardó, pero no se pudo marcar al juez como sancionado (${detail}). Revisa su ficha antes de designarlo.`,
    );
  }

  await pushActivity({
    tipo: "cambio",
    actor: input.impuestaPor.nombre,
    accion: `${SANCTION_ACTIVITY.impuesta} ${input.refereeName} hasta ${fechaFin}`,
    evento: zoneLabel(zona),
    hace: "ahora",
  });

  return mapSanction(data as Record<string, unknown>);
}

export async function revokeRefereeSanction(
  sanctionId: string,
  actor: SessionUser,
  motivoRevocacion?: string,
): Promise<RefereeSanction | undefined> {
  const supabase = db();
  const { data: existing, error: readError } = await supabase
    .from("referee_sanctions")
    .select("*")
    .eq("id", sanctionId)
    .maybeSingle();
  if (readError) throw new Error(`referee_sanctions: ${readError.message}`);
  if (!existing) return undefined;

  // Revocar dos veces no vuelve a apilar la nota de revocación: el reintento
  // tras un fallo al sincronizar la ficha es la vía normal de recuperación.
  if (String(existing.status) === "revocada") {
    await syncRefereeAfterSanctionChange(String(existing.referee_id));
    return mapSanction(existing as Record<string, unknown>);
  }

  const now = new Date().toISOString();
  const patch = sanctionToDbRow({
    status: "revocada",
    revocadaPorNombre: actor.nombre,
    revocadaAt: now,
    notas: motivoRevocacion?.trim()
      ? `${String(existing.notas ?? "").trim()}\nRevocación: ${motivoRevocacion}`.trim()
      : String(existing.notas ?? "") || undefined,
  });

  const { data, error } = await supabase
    .from("referee_sanctions")
    .update(patch)
    .eq("id", sanctionId)
    .select()
    .single();
  // Una escritura fallida se devolvía como «no encontrada», y la sanción
  // seguía activa mientras la pantalla decía que ya no estaba.
  if (error) throw new Error(`referee_sanctions: ${error.message}`);
  if (!data) return undefined;

  await syncRefereeAfterSanctionChange(String(existing.referee_id));

  await pushActivity({
    tipo: "cambio",
    actor: actor.nombre,
    accion: `${SANCTION_ACTIVITY.revocada} ${existing.referee_name}`,
    evento: zoneLabel(String(existing.zona)),
    hace: "ahora",
  });

  return mapSanction(data as Record<string, unknown>);
}

export async function markSanctionDelegateNotified(
  sanctionId: string,
): Promise<RefereeSanction | undefined> {
  const supabase = db();
  const { data: existing, error: readError } = await supabase
    .from("referee_sanctions")
    .select("*")
    .eq("id", sanctionId)
    .maybeSingle();
  if (readError) throw new Error(`referee_sanctions: ${readError.message}`);
  if (!existing) return undefined;

  const current = mapSanction(existing as Record<string, unknown>);
  const delegateNotify = {
    ...current.delegateNotify,
    notifiedAt: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from("referee_sanctions")
    .update(sanctionToDbRow({ delegateNotify }))
    .eq("id", sanctionId)
    .select()
    .single();
  // Ídem: si el aviso no se ha podido marcar, decirlo. Darlo por «no
  // encontrada» hacía que el delegado avisara dos veces o ninguna.
  if (error) throw new Error(`referee_sanctions: ${error.message}`);
  if (!data) return undefined;
  return mapSanction(data as Record<string, unknown>);
}

export async function getSanctionAlerts(
  user?: SessionUser,
  options?: { skipExpire?: boolean },
): Promise<SanctionAlert[]> {
  if (!options?.skipExpire) {
    await expireStaleSanctions();
  }
  if (user && !canSeeSanctionStatus(user.role)) return [];
  const supabase = db();
  const { data, error } = await supabase
    .from("referee_sanctions")
    .select("*")
    .eq("status", "activa")
    .lte("fecha_inicio", todayIso())
    .gte("fecha_fin", todayIso())
    .order("fecha_fin", { ascending: true });
  // Ídem: sin sanciones activas la aplicación da por bueno asignar a
  // cualquiera.
  if (error) throw new Error(`referee_sanctions: ${error.message}`);

  // Ver `zone-scope`: `resolveZoneCode` devuelve `undefined` tanto para «este
  // usuario no tiene restricción» como para «es delegado de zona y su zona NO
  // se reconoce», y con `if (userZone && …)` los dos casos se saltaban el
  // filtro. Un delegado con la zona mal escrita en su perfil veía en su panel
  // las sanciones disciplinarias de TODAS las zonas —nombre del juez, zona y
  // fecha de fin—, y no tenía por qué notarlo: el censo y el listado de
  // campeonatos sí fallan cerrados, así que su panel salía vacío salvo por
  // esto. Es el dato más sensible que guarda la aplicación.
  const visibleEnZona = zoneVisibilityFilter(user);

  const alerts: SanctionAlert[] = [];
  for (const row of data ?? []) {
    const s = mapSanction(row as Record<string, unknown>);
    const z = resolveZoneCode(s.zona);
    if (!visibleEnZona(s.zona)) continue;

    const daysLeft = daysUntil(s.fechaFin);
    alerts.push({
      id: s.id,
      refereeId: s.refereeId,
      refereeName: s.refereeName,
      zona: s.zona,
      zonaName: macroZoneName(z ?? s.zona),
      fechaFin: s.fechaFin,
      daysLeft,
      kind: daysLeft <= 7 ? "por_vencer" : "activa",
    });
  }
  return alerts;
}
