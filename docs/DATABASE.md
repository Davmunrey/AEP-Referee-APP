# Base de datos

Supabase Postgres. Migraciones en `supabase/migrations`. Hallazgos del esquema y
decisiones abiertas: [AUDIT-DATABASE.md](./AUDIT-DATABASE.md).

**Producción:** proyecto `foaemadggmpbcrhtpems` (eu-west-2).

**Cómo se aplican.** Las `001`–`033` se ejecutaron a mano en el editor SQL (y las `023`–`025`, con el MCP de Supabase). A partir de la `034` las aplica sola la acción «Migraciones Supabase» en cada push a `main` que toque `supabase/migrations/`; ver [DEPLOY.md](./DEPLOY.md) para el secret que necesita y las salvaguardas que trae. **Estado en producción:** aplicadas hasta la `048` (2026-12-24).

**Reproducción en CI.** El job «Reproducir migraciones» levanta un Postgres 16 limpio y aplica la cadena completa `001`→última en cada PR (también sobre la forma que tiene producción), así que una migración que dependa de un esquema que no existe falla antes de llegar a `main`. Si existen `scripts/sql/antes-NNN.sql` y `despues-NNN.sql`, siembra datos antes de la migración `NNN` y comprueba después lo que hizo con ellos. En local: `bash scripts/replay-migrations.sh "postgresql://…"`.

Una migración nueva debe ser **idempotente** (`IF NOT EXISTS`, `OR REPLACE`, `ON CONFLICT`) y **no destructiva**: el workflow rechaza `DROP`, `TRUNCATE` y `DELETE`/`UPDATE` sin `WHERE`, y también `ALTER TYPE … ADD VALUE`, que no admite ir en la misma transacción que lo consume. Si de verdad hace falta borrar algo, aparta las filas antes en una tabla de cuarentena —como hace la `034` con las propuestas pendientes duplicadas— o aplícala a mano con copia previa.

## Tipos de ID

**Todos los IDs son `TEXT`, no `UUID`.** Los PKs usan `gen_random_uuid()::text` — se generan como UUID pero se almacenan como texto. Las FKs deben ser `TEXT NOT NULL REFERENCES`. Cualquier migración nueva debe seguir este patrón para evitar errores de tipo incompatible en Supabase (`foreign key constraint cannot be implemented — incompatible types: uuid and text`).

## Tablas críticas

| Tabla | Migración | Uso |
|---|---|---|
| `profiles` | 003 | Usuario app + rol |
| `referees` | 001 | Jueces (`domicilio`, `domicilio_lat`, `domicilio_lng`, `arbitraje_stats`, `arbitraje_stats_by_year`) |
| `competitions` | 001 | Campeonatos + plantilla JSON |
| `roster_assignments` | 008 | Slots asignados |
| `approval_proposals` | 001 | Propuestas aprobación |
| `promotion_requests` | 001, 023 | Ascensos + `review_comment` al rechazar |
| `judge_compensation_claims` | 024 | Compensación por juez × campeonato |
| `judge_compensation_duty_lines` | 024 | Desglose sesión × posición por claim |
| `exams` | 001 | Exámenes |
| `reports` | 001 | Informes |
| `regulation_rules` | 001 | Normativa (caché servidor 1 h) |
| `zones` | — | Zonas macro (caché servidor 1 h) |
| `referee_sanctions` | 014 | Sanciones |
| `competition_availability` | 019 | Jueces confirmados disponibles por campeonato |
| `app_sync_state` | 029 | Versión global para Realtime |
| `support_tickets`, `support_ticket_comments`, `support_ticket_attachments` | 035 | Zona de soporte (tickets, hilo y fotos en bucket privado) |

### `app_sync_state` (migration 029)

Tabla singleton (`id = 1`) con contador `version`. Triggers en 13 tablas operativas incrementan la versión en cada INSERT/UPDATE/DELETE. Los clientes autenticados escuchan cambios vía Supabase Realtime y refrescan la UI.

Tablas con trigger: `competitions`, `roster_assignments`, `approval_proposals`, `promotion_requests`, `referees`, `referee_sanctions`, `referee_exams`, `referee_reports`, `judge_compensation_claims`, `judge_compensation_duty_lines`, `competition_availability`, `activity_log`, `profiles`.

### `competition_availability` (migration 019)

Reemplaza `referee_availability` (eliminada en 019). Registra qué jueces confirmaron disponibilidad para un campeonato concreto.

Índices en `competition_id` y `referee_id`. RLS: bloqueada a cliente (anon y authenticated); solo servidor con `service_role` (ver [RLS](#rls)). La política permisiva de `authenticated` se eliminó en **033**.

### Compensación de jueces (migrations 024–027)

| Tabla / columna | Uso |
|---|---|
| `referees.domicilio`, `domicilio_lat`, `domicilio_lng` | Domicilio del juez; borrable desde ficha (NULL en los tres campos) |
| `competitions.sede_direccion`, `sede_lat`, `sede_lng`, `ambito` | Destino; baremo |
| `competitions.compensation_clubs` (JSONB, **026**) | Varios clubes organizadores (nombres + correos) |
| `competitions.compensation_organizer` (**031**) | Tipo de organizador del recibo. CHECK `IN ('club','aep','custom')` |
| `judge_compensation_claims` | Una fila por juez × campeonato (sin IBAN) |
| `judge_compensation_duty_lines` | Desglose sesión × posición (`role_key`, `role_label`) |
| `judge_compensation_claims.is_computer_setup` | Montaje del ordenador (pago aparte) |

**025** — rol `responsable_financiero_jueces` y metadatos del recibo.

**027** — montaje sistema y roles en duty lines.

**028** — elimina tabla `device_tokens` (app iOS descontinuada).

**031** — organizador del recibo con tercer tipo `custom` (personalizable): reutiliza `compensation_clubs` (nombres + correos) para cabecera y correos de devolución. Cambio aditivo sobre `club`/`aep`; el CHECK pasa a `compensation_organizer IN ('club','aep','custom')`.

### Arbitrajes por año natural (migration 032)

`referees.arbitraje_stats_by_year` (JSONB) desglosa los arbitrajes por año natural: `{ "2024": {…}, "2025": {…}, … }`. Permite separar censo vigente vs histórico y analítica por año. El agregado histórico (suma de todos los años) sigue en `referees.arbitraje_stats`.

### Migraciones 034–050 (aplicadas por el workflow)

| Migración | Contenido |
|---|---|
| `034` | Override manual del importe de viaje (`travel_amount_override`), coordenadas de domicilio cacheadas e índice único anti propuestas pendientes duplicadas (las duplicadas se apartan antes a una tabla de cuarentena). |
| `035` | Zona de soporte: `support_tickets`, `support_ticket_comments`, `support_ticket_attachments` + bucket privado. RLS activada sin políticas. |
| `036` | Salida de [AUDIT-DATABASE.md](./AUDIT-DATABASE.md): borrar un campeonato ya no arrastra sus liquidaciones (FK sin `CASCADE`), índice en `activity_log`, triggers de tiempo real en las tablas de Soporte y RLS en la tabla de cuarentena de la `034`. |
| `037` | RLS: retira las últimas políticas `USING (true)` para `authenticated` (`activity_log`, `roster_history`, `referee_availability`…). |
| `038` | El alta de una cuenta ya no se activa por la bandera `invited` de los metadatos, que escribía el propio usuario. |
| `039` | Índices en claves ajenas sin índice: `promotion_requests.referee_id`, `support_ticket_attachments.comment_id`, `referee_sanctions.impuesta_por_id`, `referees.active_sanction_id` (parciales donde la columna admite NULL). |
| `040` | Valor `juez` en el tipo `user_role` (solo esto en el fichero: `ADD VALUE` no puede convivir en la misma transacción con su uso). |
| `041` | Cuentas de juez: `referees.user_id` pasa a índice **único** (una cuenta por juez) e índice por `lower(email)` para la petición de acceso. |
| `042` | Convocatorias: `convocatorias` (una viva por campeonato, `sesiones TEXT[]`, `cierra_el`), `convocatoria_zonas` (zona × estado aceptada/pendiente/rechazada × origen) y `convocatoria_inscripciones` (juez × sesión, PK compuesta). RLS sin políticas y disparadores de tiempo real.
| `043` | `designacion_respuestas` (juez × campeonato: confirmada/rechazada + motivo) y `notificaciones` (por usuario; índice único **completo** `(user_id, clave)` para no repetir avisos —uno parcial no lo puede usar el `ON CONFLICT` de PostgREST—; índice de no leídas). RLS sin políticas y tiempo real.
| `044` | Tiempo real solo con cambios reales: `notificaciones` deja de avisar (son de cada usuario) y `convocatoria_inscripciones` / `designacion_respuestas` pasan a disparadores `FOR EACH ROW` (una sentencia sin filas no refresca a nadie).
| `045` | `judge_access_codes`: código de acceso de cada juez al portal (uno vivo por ficha; SHA-256, caducidad, intentos fallidos). Sustituye a las invitaciones por correo. RLS sin políticas.
| `046` | Límites de intentos compartidos entre instancias (`rate_limit_hits` con clave SHA-256; funciones `rate_limit_hit`/`peek`/`clear`), contador atómico de intentos fallidos de un código (`judge_code_fail`) y `cerrar_sesiones_de_usuario` (borra `auth.sessions` y `auth.refresh_tokens` de una cuenta al canjear un código). Solo `service_role` puede ejecutarlas.
| `047` | El historial de un juez no se borra con su ficha (`ON DELETE RESTRICT`) e índice único `promotion_requests_one_pending`: una solicitud de ascenso pendiente por juez. Detalle abajo.
| `048` | `referees.estado_previo` y `disp_previo`: cómo estaba la ficha antes de la sanción en curso, para devolverla igual al terminar. Solo añade columnas. |
| `049` | `revisar_propuesta_de_tarima(...)`: aprobar o rechazar una tarima en una transacción. Crea la función y asegura las dos columnas de la 022. |
| `050` | Avisos en el móvil: `push_dispositivos` (navegador × cuenta) y `push_claves` (una fila, la crea la aplicación; no se cambia, porque desactivaría todos los dispositivos). RLS sin políticas. |

### Migración 047: qué pasa al borrar un juez

| Tabla que apunta a `referees` | Al borrar la ficha |
|---|---|
| `referee_sanctions`, `judge_compensation_claims`, `referee_exams`, `referee_reports` | **Se rechaza** (`RESTRICT`, antes `CASCADE`) |
| `roster_assignments`, `promotion_requests` | Se rechaza (sin `ON DELETE`, como siempre) |
| `competition_availability`, `convocatoria_inscripciones`, `designacion_respuestas`, `judge_access_codes` | Caen con ella: son datos operativos |

Un juez con historial que deja de arbitrar se marca como inactivo.

Si había varias solicitudes de ascenso pendientes de un mismo juez, queda la más reciente y las demás se guardan enteras en `promotion_requests_duplicadas_047`. Revisarlas:

```sql
SELECT archivada_en, fila FROM promotion_requests_duplicadas_047;
```

**Revertirla.** Revertir la PR no cambia la base: hace falta una migración nueva con esto (el workflow la admite):

```sql
DROP INDEX IF EXISTS promotion_requests_one_pending;
INSERT INTO promotion_requests
  SELECT (jsonb_populate_record(NULL::promotion_requests, fila)).*
  FROM promotion_requests_duplicadas_047
  ON CONFLICT (id) DO NOTHING;

-- Repetir para judge_compensation_claims, referee_exams y referee_reports.
ALTER TABLE referee_sanctions DROP CONSTRAINT referee_sanctions_referee_id_fkey;
ALTER TABLE referee_sanctions ADD CONSTRAINT referee_sanctions_referee_id_fkey
  FOREIGN KEY (referee_id) REFERENCES referees(id) ON DELETE CASCADE;
```

### Índices de rendimiento (migration 030)

| Índice | Tabla | Columna(s) |
|---|---|---|
| `roster_assignments_competition_id_idx` | `roster_assignments` | `competition_id` |
| `roster_assignments_referee_id_idx` | `roster_assignments` | `referee_id` |
| `referees_nivel_idx` | `referees` | `nivel` |
| `referees_estado_idx` | `referees` | `estado` |

Detalle funcional compensación: [`JUDGE-COMPENSATION.md`](./JUDGE-COMPENSATION.md).

## RLS

Modelo: **todo el acceso a datos de la app va por el servidor con la clave `service_role`** (que ignora RLS) y RBAC propio en los route handlers. El cliente del navegador (clave anónima) solo se usa para **auth** y para **leer/suscribirse a `app_sync_state`** (contador de sincronización). Por eso el patrón general del esquema es "RLS habilitado sin políticas" = bloqueado a todo lo que no sea el servidor.

`app_sync_state`: SELECT para `authenticated`; mutaciones solo vía triggers SECURITY DEFINER.

**Endurecimiento (migration 033):** se eliminaron las últimas políticas permisivas `USING (true)` / `WITH CHECK (true)` para el rol `authenticated` en `referee_sanctions` (datos disciplinarios) y `competition_availability`, que las dejaban abiertas a cualquier usuario autenticado vía la clave anónima. Ahora esas tablas quedan bloqueadas como el resto del esquema (RLS on, sin políticas para anon/authenticated): solo accesibles desde el servidor con `service_role`. Sin impacto funcional.

**Toda tabla nueva nace con RLS activada:** un test recorre las migraciones y falla si una `CREATE TABLE` no va acompañada de `ENABLE ROW LEVEL SECURITY` (desde el PR #177).

Contraseñas filtradas: comprobación propia en el servidor contra Pwned Passwords (ver `docs/AUTH.md`). El «Leaked Password Protection» de Supabase exige el plan Pro y no se usa.

## Compat legacy

Migraciones iniciales conservan nombres históricos `event_*`; runtime usa `competition_*`. No reescribir historial de migraciones si producción ya las aplicó.

## Backup

```bash
npm run db:backup
npm run db:backup:verify
npm run db:restore:dry-run
```

Backups van a `backups/`, ignorado por git. Ejecutar desde entorno con credenciales Supabase (mantenedores).

---

**Producción:** [https://aep-tarima.vercel.app](https://aep-tarima.vercel.app) · v2.4
