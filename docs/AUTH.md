# Auth y RBAC

## Login

- Ruta UI: `/sign-in`.
- Flujo: `POST /auth/password` (check rate-limit) → `POST /auth/login` (credenciales).
- El login real ocurre **en servidor** (`/api/v1/auth/login`): Supabase `signInWithPassword`, cookies de sesión y registro interno de fallos.
- Rate-limit: 5 fallos por IP+email cada 15 min. Las acciones públicas `fail`/`success` en `/auth/password` devuelven **403** (no manipulables desde cliente).
- Errores genéricos: no se diferencia cuenta inexistente, password erróneo o email sin confirmar.
- Sin registro público visible.
- Sin correos: la aplicación no envía ninguno (no hay SMTP propio). «¿Olvidaste tu contraseña?» explica a quién pedirla: a la gestión se la pone un administrador desde Usuarios; a un juez, su delegado le da un código nuevo.
- Sesión: cookies `sb-*-auth-token`, TTL app 7 días.
- **Correos transaccionales**: plantillas con branding AEP Tarima y URL `https://aep-tarima.vercel.app`. Fuente: `src/lib/auth/supabase-email-branding.ts` + `supabase/templates/`. Aplicar en remoto con `npm run supabase:email-branding` (requiere `SUPABASE_ACCESS_TOKEN`).

## Gestión de contraseñas

| Acción | Ruta | Quién | Verificación |
|---|---|---|---|
| Cambiar la propia | `POST /auth/change-password` | Cualquier rol autenticado | Exige la contraseña actual |
| Reset de otro usuario | `POST /admin/users/:id/password` | `canManageUsers` | Solo `super_admin` resetea a otro `super_admin` |

**Contraseñas filtradas**: toda contraseña elegida por una persona (cambio propio, reset, alta de cuenta y canje del código de juez) se comprueba en el servidor contra [Pwned Passwords](https://haveibeenpwned.com/Passwords) (`src/lib/security/pwned-passwords.ts`); si consta, responde 400 y no se guarda. Solo salen 5 caracteres de su SHA-1, nunca la contraseña. Es gratis y sin clave, y sustituye al «Leaked Password Protection» de Supabase, que exige el plan Pro. Si el servicio falla o tarda más de 2,5 s, la contraseña se acepta y queda `[pwned-passwords]` en el log. No revisa las contraseñas que ya existían.

## Roles

| Rol | Permisos |
|---|---|
| `super_admin` | Todo |
| `delegado_jueces` | Todo operativo nacional (jueces, tarimas, ascensos) |
| `delegado_zona` | Jueces, informes y tarimas de su zona; dashboard/analytics acotados |
| `responsable_financiero_jueces` | Compensación de gastos de jueces (lectura de tarimas/censo; export PDF). **No** edita tarima ni censo. Acceso principal: `/compensation` |
| `solo_ver` | Lectura |
| `juez` | Solo el **portal del juez** (`/portal`): su ficha, sus designaciones y las convocatorias. Sin acceso a nada de la gestión |

### Cuentas de juez

- Cada cuenta de juez va enlazada a su ficha del censo (`referees.user_id`, único). La crea un delegado con **Dar acceso** (en la ficha o en bloque desde el directorio): `auth.admin.createUser` con el e-mail de la ficha y una contraseña aleatoria que nadie conoce, **sin enviar nada**, y un **código de acceso**.
- **Código de acceso** (`judge_access_codes`, migración `045`): 8 símbolos sin ambigüedades (`K7QM-4TZP`), uno vivo por juez, guardado como SHA-256 ligado a la ficha, caduca a los 14 días, un solo uso y se anula tras 5 intentos fallidos. El delegado lo ve una vez y se lo pasa al juez (WhatsApp, en mano); el mensaje para copiar lleva el enlace `/sign-in?codigo=1`.
- El juez canjea el código en **Soy juez › Tengo un código** (`POST /auth/judge-code`, pública, con límite por e-mail y por IP): e-mail del censo + código + contraseña nueva. Después entra con e-mail y contraseña como cualquier cuenta y la cambia desde «Mi ficha». Si la olvida, su delegado le da un código nuevo.
- **Pedir acceso** (`POST /auth/judge-access`, pública): el juez sin código escribe su e-mail y llega un aviso a la campana de su delegado de zona (o de la gestión nacional). Responde siempre lo mismo y después de contestar, para no revelar quién es juez.
- `getSession()` es la sesión **de gestión** y devuelve `null` para un juez: las páginas del panel y `requireApiUser` lo dejan fuera sin comprobarlo una a una. El portal usa `getJudgeSession()`. Quien es de gestión y además tiene ficha enlazada por su e-mail obtiene las dos: en el panel conserva su rol y su zona, y en el portal solo es juez. Un juez que abre una página del panel va a `/portal` (`redirectSinAcceso`).
- Las cuentas de juez no aparecen en `/admin/users` ni se pueden editar desde ahí (`canAdministerUserWithRole`): se gestionan desde la ficha del juez. Retirar el acceso desactiva el perfil y corta la sesión en la siguiente petición.

## Guards

| Guard | Uso |
|---|---|
| `requireApiUser` | Toda API privada de gestión (403 para el rol `juez`) |
| `requireJudgeUser` | API del portal del juez (`juez`, o cuenta de gestión, con ficha enlazada; actúa siempre como juez) |
| `canEditRoster` | Campeonatos/tarima |
| `canApprove` | Aprobaciones |
| `canManageUsers` | Usuarios |
| `canManageJudges` | Jueces, exámenes, informes |
| `canManageCompensation` | Compensación y export de recibos (responsable financiero) |
| `canAdminJudges` | Delete juez/informe/sanción |
| `canManageSanctions` | Imponer, revocar y notificar sanciones (acotado a zona) |
| `canViewSanctions` | Leer el expediente disciplinario: nacional, o delegado en su zona |
| `canViewJudgeRecords` | Leer exámenes e informes: nacional y delegados (los de su zona). Financiero y `solo_ver`, no |
| `canSeeSanctionStatus` | Saber que un juez está sancionado (estado, avisos, actividad): nacional y delegados. Financiero y `solo_ver` lo ven «Inactivo» |
| `canAdminTickets` | Ver todos los tickets de soporte y cambiar su estado |
| `canAssignRole` / `canAdministerUserWithRole` | Qué roles puede dar o administrar cada gestor (solo super_admin toca a otro super_admin) |
| `canReviewPromotions` | Revisar ascensos |
| `assertRefereeInUserZone` | Lectura/mutación juez por zona |
| `assertCompetitionInUserZone` | Lectura/mutación campeonato por zona |

## Zona

`delegado_zona` queda limitado por `resolveZoneCode`. La UI oculta acciones fuera de scope; **servidor es fuente de verdad**.

Servidor restringe:

- Ficha juez, roster, historial y export por zona.
- Dashboard: competiciones, KPIs, calendario, intelligence, actividad filtrada.
- Analytics: agregaciones y top jueces de su zona.
- Exámenes y sanciones por zona en mutaciones.
- Sin zona asignada, o con una zona que no se reconoce: fail-closed (sin lectura nacional). Aplica también a listas, sanciones e historial disciplinario.

## Supabase

- `profiles` enlaza Auth user con rol app.
- Usuario inactivo no obtiene sesión app.
- El primer usuario de la base nace `super_admin`; los demás que se registren por su cuenta nacen **inactivos** como `solo_ver` (migración `038`: la bandera `invited` de los metadatos, que escribe el propio usuario, ya no activa la cuenta). Las cuentas reales se dan de alta desde `/admin/users`, que crea el perfil activo con su rol y zona.
- En producción desactivar signup público desde Supabase Auth.
- **Acceso a datos:** el cliente del navegador (clave anónima) solo se usa para auth y para leer/suscribirse a `app_sync_state`. Todo el resto de datos se lee/escribe desde el servidor con `service_role` (ignora RLS) + RBAC propio. El esquema está bloqueado por RLS "sin políticas" (ver [`DATABASE.md`](./DATABASE.md#rls); endurecido en migración 033).

**Producción:** [https://aep-tarima.vercel.app](https://aep-tarima.vercel.app) · v2.4 · Site URL y redirect URLs deben apuntar a este dominio Vercel.

## GitHub Secrets CI

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `READINESS_ALLOWED_EMAILS`
- `E2E_EMAIL`
- `E2E_PASSWORD`
