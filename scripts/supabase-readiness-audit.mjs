import { createClient } from "@supabase/supabase-js";
import { tablasVivas } from "./lib/migration-tables.mjs";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
// El repositorio es público y sus logs de CI también: de las cuentas se imprime
// cuántas son, nunca qué correos.
const allowedEmails = new Set(
  (process.env.READINESS_ALLOWED_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean),
);

const criticalTables = [
  "profiles",
  "referees",
  "competitions",
  "roster_assignments",
  "approval_proposals",
  "promotion_requests",
  "activity_log",
  "roster_history",
  "regulation_rules",
  "zones",
  "app_config",
  "health_snapshots",
  "referee_exams",
  "referee_reports",
  "referee_sanctions",
];

const failures = [];
const warnings = [];

function fail(id, detail) {
  failures.push({ id, detail });
}

function warn(id, detail) {
  warnings.push({ id, detail });
}

if (!url) fail("ENV-01", "NEXT_PUBLIC_SUPABASE_URL no configurada");
if (!anonKey) fail("ENV-02", "NEXT_PUBLIC_SUPABASE_ANON_KEY no configurada");
if (!serviceRoleKey) fail("ENV-03", "SUPABASE_SERVICE_ROLE_KEY no configurada");
if (allowedEmails.size === 0) fail("ENV-04", "READINESS_ALLOWED_EMAILS no configurada");

if (failures.length === 0) {
  const admin = createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const anon = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  for (const table of criticalTables) {
    const { count, error } = await admin
      .from(table)
      .select("*", { count: "exact", head: true });
    if (error) fail("DB-01", `${table}: ${error.message}`);
    else if ((count ?? 0) === 0 && table !== "health_snapshots") {
      warn("DB-02", `${table}: 0 filas`);
    }
  }

  // Migraciones aplicadas a mano en el editor SQL de Supabase: aviso NO
  // bloqueante si faltan, para no romper CI pero recordar que hay que
  // aplicarlas. Van aquí y NO en `criticalTables` a propósito: allí una tabla
  // ausente es fallo duro, y eso dejaría la rama en rojo por una migración
  // pendiente en vez de por un problema de código.
  const schemaChecks = [
    {
      id: "SCHEMA-01",
      detail: "columna referees.user_id (migración 021) no accesible",
      run: () => admin.from("referees").select("user_id", { head: true }).limit(1),
    },
    {
      id: "SCHEMA-02",
      detail: "columna approval_proposals.submitted_by_id (migración 022) no accesible",
      run: () => admin.from("approval_proposals").select("submitted_by_id", { head: true }).limit(1),
    },
    {
      id: "SCHEMA-03",
      detail:
        "columna judge_compensation_claims.travel_amount_override (migración 034) no accesible",
      run: () =>
        admin.from("judge_compensation_claims").select("travel_amount_override", { head: true }).limit(1),
    },
    {
      id: "SCHEMA-04",
      detail: "columnas referees.domicilio_lat/lng (migración 034) no accesibles",
      run: () => admin.from("referees").select("domicilio_lat", { head: true }).limit(1),
    },
    {
      id: "SCHEMA-05",
      detail: "tabla support_tickets (migración 035) no accesible",
      run: () => admin.from("support_tickets").select("id", { head: true }).limit(1),
    },
    {
      id: "SCHEMA-06",
      detail: "tabla support_ticket_comments (migración 035) no accesible",
      run: () => admin.from("support_ticket_comments").select("id", { head: true }).limit(1),
    },
    {
      id: "SCHEMA-07",
      detail: "tabla support_ticket_attachments (migración 035) no accesible",
      run: () => admin.from("support_ticket_attachments").select("id", { head: true }).limit(1),
    },
    // Las dos consultas con incrustaciones del corte por temporada
    // (supabase-seasons.ts y loadHubSeasonRows). Los tests usan un doble: aquí
    // se comprueba que PostgREST las acepta. Leen un campeonato y no lo imprimen.
    {
      id: "SCHEMA-08",
      detail: "campeonatos con sus asignaciones (estadísticas y compensación) no accesibles",
      run: () =>
        admin
          .from("competitions")
          .select("*, roster_assignments(slot_key, referee_id, cross_zone)")
          .limit(1),
    },
    {
      id: "SCHEMA-09",
      detail: "temporadas del panel de compensación no accesibles",
      run: () =>
        admin
          .from("competitions")
          .select(
            "id, fecha, roster_assignments(competition_id), claims:judge_compensation_claims(status), open_claims:judge_compensation_claims(status)",
          )
          .in("open_claims.status", ["borrador", "enviado", "aprobado"])
          .limit(1, { referencedTable: "roster_assignments" })
          .limit(1, { referencedTable: "claims" })
          .limit(1, { referencedTable: "open_claims" })
          .limit(1),
    },
    {
      id: "SCHEMA-10",
      detail: "jueces sin liquidación guardada (panel de compensación) no accesibles",
      run: () =>
        admin
          .from("competitions")
          .select("id, roster_assignments(referee_id), claims:judge_compensation_claims(referee_id)")
          .limit(1),
    },
  ];
  for (const check of schemaChecks) {
    const { error } = await check.run();
    if (error) warn(check.id, `${check.detail}: ${error.message}`);
  }

  const { data: activeProfiles, error: profileError } = await admin
    .from("profiles")
    .select("email, role, zona, activo")
    .eq("activo", true);
  if (profileError) {
    fail("AUTH-01", `profiles: ${profileError.message}`);
  } else {
    const unexpected = (activeProfiles ?? [])
      .map((profile) => String(profile.email ?? "").toLowerCase())
      .filter((email) => !allowedEmails.has(email));
    if (unexpected.length) {
      fail(
        "AUTH-02",
        `Cuentas activas fuera de READINESS_ALLOWED_EMAILS: ${unexpected.length}. Compáralas con la pantalla Usuarios`,
      );
    }
  }

  // La clave anónima va en el navegador: se prueba a leer con ella TODAS las
  // tablas que dejan vivas las migraciones, no una lista escrita a mano.
  //
  // Antes eran cuatro de veintitrés, y la lista no había crecido con el
  // esquema: quedaban fuera, entre otras, las tres de tickets —conversaciones
  // de soporte en texto libre—, las liquidaciones y la bitácora.
  //
  // Dos límites que conviene tener presentes al leer un OK:
  //   · Una tabla VACÍA pasa la prueba aunque esté abierta, porque no hay fila
  //     que devolver. Por eso existe además RLS-02 en la auditoría estática,
  //     que no depende de que haya datos.
  //   · Un error no es un aprobado. Con RLS denegando, PostgREST devuelve lista
  //     vacía, no error; cualquier otra cosa —tabla ausente, caché de esquema
  //     rancia— se avisa en vez de tragarse en silencio.
  for (const table of tablasVivas()) {
    const { data, error } = await anon.from(table).select("*").limit(1);
    if (error) {
      warn("RLS-02", `${table}: no se pudo comprobar la lectura anónima: ${error.message}`);
      continue;
    }
    if (Array.isArray(data) && data.length > 0) {
      fail("RLS-01", `${table}: anon puede leer filas; revisar políticas RLS`);
    }
  }
}

if (warnings.length) {
  console.log("Avisos:");
  for (const item of warnings) console.log(`- ${item.id}: ${item.detail}`);
}

if (failures.length) {
  console.error("Supabase readiness: FAIL");
  for (const item of failures) console.error(`- ${item.id}: ${item.detail}`);
  process.exit(1);
}

console.log("Supabase readiness: OK");
console.log(`Tables checked: ${criticalTables.length}`);
console.log(`Allowed active emails: ${allowedEmails.size}`);
