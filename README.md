<h1 align="center">🏋️ AEP Tarima</h1>

<p align="center">
  <strong>Plataforma operativa de jueces de la Asociación Española de Powerlifting</strong><br/>
  <em>En producción sobre Vercel + Supabase · deploy continuo desde <code>main</code></em>
</p>

<p align="center">
  Campeonatos · Tarimas · Cuadrantes · Compensación · Normativa · Informes · Exámenes · Estadísticas
</p>

<p align="center">
  <a href="https://aep-tarima.vercel.app/"><img alt="Producción" src="https://img.shields.io/badge/entrar-aep--tarima.vercel.app-4f46e5?style=for-the-badge&logo=vercel&logoColor=white&labelColor=0d1117" /></a>
  <img alt="Versión" src="https://img.shields.io/badge/versión-v2.15-22c55e?style=for-the-badge&labelColor=0d1117" />
  <img alt="Tests" src="https://img.shields.io/badge/tests-1700%2B%20passing-16a34a?style=for-the-badge&logo=vitest&logoColor=white&labelColor=0d1117" />
</p>

<p align="center">
  <img alt="Next.js" src="https://img.shields.io/badge/Next.js%2015-black?style=flat-square&logo=next.js&logoColor=white" />
  <img alt="React" src="https://img.shields.io/badge/React%2019-149eca?style=flat-square&logo=react&logoColor=white" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript%20strict-3178c6?style=flat-square&logo=typescript&logoColor=white" />
  <img alt="Supabase" src="https://img.shields.io/badge/Supabase-3ecf8e?style=flat-square&logo=supabase&logoColor=white" />
  <img alt="Tailwind" src="https://img.shields.io/badge/Tailwind-38bdf8?style=flat-square&logo=tailwindcss&logoColor=white" />
  <img alt="Vercel" src="https://img.shields.io/badge/Vercel-000000?style=flat-square&logo=vercel&logoColor=white" />
</p>

---

## 🔗 Acceso

| | |
|---|---|
| **Aplicación** | [aep-tarima.vercel.app](https://aep-tarima.vercel.app) |
| **Login** | [/sign-in](https://aep-tarima.vercel.app/sign-in) |
| **Documentación** | [/docs](https://aep-tarima.vercel.app/docs) |

La plataforma **funciona íntegramente en Vercel + Supabase**. Cada push a `main` despliega solo. No hace falta entorno local para operar: delegados y comité entran directamente desde el navegador. Las cuentas las crea AEP Nacional (sin registro público), con correos de acceso y recuperación con branding AEP Tarima.

---

## ✨ ¿Qué es?

**AEP Tarima** centraliza toda la operativa de jueces de la Asociación Española de Powerlifting: campeonatos, tarimas, compensación económica, normativa, exámenes, informes, ascensos y estadísticas nacionales — en un único lugar, a nivel nacional y por zonas.

**Solo aplicación web** — sin app móvil ni manual PDF descargable. La documentación vive en `/docs` y en el widget de Ayuda. Diseñada para **varias temporadas y años naturales**: fechas ISO en competiciones, analítica por año y separación de **censo vigente vs histórico** de jueces.

### Capacidades principales

- 🗂️ **Un solo lugar** para gestionar jueces, campeonatos y cuadrantes a nivel nacional y por zonas.
- ⚡ **Selección rápida de jueces** — al elegir un hueco, ordena los candidatos por idoneidad **entre los disponibles** (la disponibilidad confirmada manda; zona, nivel y solapes desempatan).
- 🔄 **Sincronización en tiempo real** — tarima, aprobaciones y compensación se propagan a todos los conectados (Supabase Realtime + respaldo cada 30 s).
- 💶 **Panel de compensación** para el responsable financiero, con **recibo PDF** (logo, IBAN efímero) y organizador configurable.
- 📅 **Censo por año natural** — arbitrajes de cada juez desglosados por año, con vista de censo vigente e histórico.
- 📖 **Normativa integrada** — Guía AEP 2026, plazas en tarima, baremo de compensación y reglamento IPF.
- 🗺️ **OpenStreetMap gratuito** — autocomplete de domicilio (Photon en servidor) + geocodificación al guardar.
- 📄 **Import inteligente** de horarios y cuadrantes desde PDF con preview y selección granular.
- 🛡️ **Privacidad zonal** — los delegados de zona ven solo datos de su macrozona.
- 🔐 **Acceso solo por servidor** a los datos sensibles (Supabase `service_role` + RBAC); RLS endurecido en todas las tablas.
- 💸 **El dinero pagado no se mueve** — una liquidación pagada congela su importe y el puesto del juez en la tarima.
- 📱 **Usable en el móvil** — cajón de navegación y todas las pantallas sin desbordes a 375 px.
- 🆘 **Soporte interno** — tickets con fotos e hilo de comentarios en `/tickets`.

---

## 🆕 Novedades v2.2 → v2.4

> Historial completo de versiones desplegadas en [CHANGELOG.md](CHANGELOG.md) (también en la app, en `/docs` → Novedades).

| Novedad | Detalle |
|---|---|
| **Producto pulido (v2.4)** | Auditoría pantalla a pantalla: tarima nueva que arranca en «Plantilla», envío a aprobación que explica por qué no se puede, panel de jueces que dice qué oculta, navegación móvil, menú en cinco grupos, cifras sin inventar. |
| **Dinero congelado** | Una liquidación pagada no admite cambios de importe (`423`), no se recalcula ni se borra, y su juez no puede salir de la tarima. |
| **Cero silencios (v2.3)** | Una lectura que falla es un error, no una lista vacía; todas las lecturas grandes paginan; las fechas son del calendario español; los permisos zonales son *fail-closed*. |
| **Migraciones automáticas (v2.2)** | Se aplican solas al llegar a `main` y el CI reproduce la cadena completa sobre un Postgres limpio en cada PR. |
| **Rendimiento** | ~105 kB de JS compartido por página, sin SDK de terceros, e índices en todas las claves ajenas (migración `039`). |
| **Soporte** | Tickets internos con fotos, hilo de comentarios y adjuntos privados. |

---

## 🧭 De un vistazo

| Área | Capacidades |
|---|---|
| **Campeonatos** | Alta manual, import calendario anual PDF/CSV, edición inline, deduplicación |
| **Tarima** | Plantilla, import horario/cuadrante PDF, drag-and-drop, selección rápida, imprevistos, badges de nivel compactos (R/N/I/II) |
| **Compensación** | Panel `/compensation`, km manual, montaje del sistema, multi-club, recibo PDF, IBAN efímero, organizador configurable |
| **Jueces** | Directorio, ficha, arbitrajes por año, domicilio OSM, sanciones, historial |
| **Portal del juez** | `/portal`: cada juez entra con su e-mail y la contraseña que crea con un **código de acceso** que le da su delegado (sin correos), y ve sus designaciones sesión a sesión; acceso en bloque desde el directorio o petición del propio juez (aviso al delegado); **convocatorias** por sesión lanzadas desde la tarima, abiertas a otras zonas (con aceptación de su delegado y ampliación automática), confirmación de la designación y avisos en la campana |
| **Disponibilidad** | Por campeonato; la selección rápida y el filtro «confirmados» trabajan sobre ella |
| **Normativa** | `/regulations` — Guía AEP, plazas, compensación, IPF |
| **Export cuadrante** | PDF formato oficial AEP, Excel, WhatsApp |
| **Exámenes / Informes / Ascensos** | Gestión nacional y zonal |
| **Estadísticas** | Histórico por año natural, KPIs, export CSV |
| **Documentación** | `/docs` web + widget Ayuda (guía por rol + buscador local) |
| **Soporte** | `/tickets`: incidencias, mejoras y dudas con fotos; hilo con los administradores |
| **Usuarios** | Gestión de roles, reset de contraseñas |

## 👥 Roles

| Rol | Alcance |
|---|---|
| `super_admin` | Control total |
| `delegado_jueces` | Autoridad nacional (jueces, tarimas, ascensos, usuarios) |
| `delegado_zona` | Campeonatos, tarimas y jueces de su zona |
| `responsable_financiero_jueces` | Panel de compensación y recibos PDF (lectura de tarimas/censo) |
| `solo_ver` | Solo lectura |

---

## 🏗️ Stack (producción)

```
Navegador
  └── Vercel — Next.js 16 App Router (React 19)
        └── /api/v1  →  Route Handlers
              └── dataService  →  Supabase Postgres (service role + RBAC)
                    └── Realtime: app_sync_state (migración 029)
```

| Capa | Tecnología |
|---|---|
| **Hosting** | Vercel (deploy automático desde `main`) |
| **Base de datos** | Supabase Postgres — migraciones `001`–`048`, aplicadas solas al llegar a `main` |
| **Auth** | Supabase email/contraseña — sin registro público |
| **UI** | Tailwind CSS, Radix UI, Lucide |
| **Geocoding** | Photon + Nominatim/OSRM — todo en servidor |
| **Realtime** | Supabase Realtime en `app_sync_state` |
| **Tests** | Vitest — más de 1700 tests, 240 archivos · Playwright (smoke) · reproducción de migraciones en CI |
| **Observabilidad** | Registros de Vercel (errores de servidor con su referencia); sin servicios de terceros de analítica ni de errores |

---

## 🗄️ Base de datos (Supabase)

Migraciones recientes:

| Migración | Contenido |
|---|---|
| `024`–`027` | Compensación jueces, rol financiero, multi-club, montaje del sistema |
| `028` | Eliminación `device_tokens` (app iOS descontinuada) |
| `029` | **Realtime** — `app_sync_state` + triggers en 13 tablas operativas |
| `030` | **Índices** — `roster_assignments(competition_id, referee_id)`, `referees(nivel, estado)` |
| `031` | **Organizador de recibo** — tercer tipo `custom` (personalizable) además de `club`/`aep` |
| `032` | **Arbitrajes por año** — `referees.arbitraje_stats_by_year` (JSONB, desglose por año natural) |
| `033` | **Seguridad RLS** — elimina políticas permisivas en `referee_sanctions` y `competition_availability` |
| `034` | Override del importe de viaje, geocodificación cacheada, anti propuestas duplicadas |
| `035` | **Soporte** — tickets, comentarios y adjuntos (bucket privado) |
| `036` | **Integridad** — borrar un campeonato no arrastra sus liquidaciones; índice en `activity_log` |
| `037` | **Seguridad RLS** — últimas políticas permisivas (`activity_log`, `roster_history`…) |
| `038` | Alta de cuentas sin la bandera `invited` controlada por el usuario |
| `039` | **Índices** en claves ajenas que no tenían ninguno |
| `040`–`046` | **Portal del juez** — cuentas, convocatorias, avisos, códigos de acceso y límites de intentos |
| `047` | El historial de un juez no se borra con su ficha |
| `048` | Al terminar una sanción, el juez vuelve al estado que tenía |

Estado en producción: migraciones hasta `048` aplicadas en el proyecto Supabase `foaemadggmpbcrhtpems` (eu-west-2). Desde la `034` las aplica el workflow «Migraciones Supabase» en cada push a `main` ([docs/DEPLOY.md](./docs/DEPLOY.md)).

> **Modelo de seguridad:** todo el acceso a datos de la app pasa por el servidor con la clave `service_role`. El cliente del navegador (clave anónima) solo se usa para auth y para el contador de sincronización `app_sync_state`. Por eso el esquema sigue el patrón «RLS habilitado, sin políticas» = bloqueado a todo lo que no sea el servidor.

---

## 📚 Documentación del repositorio

| Doc | Contenido |
|---|---|
| [Producto](./docs/PRODUCT.md) | Para quién es, principios y qué no hace |
| [Modelo de amenazas](./docs/THREAT-MODEL.md) | Qué se protege, de quién y qué revisar en cada cambio |
| [Guía de uso](./docs/GUIA-USO.md) | Flujos operativos con capturas |
| [Deploy](./docs/DEPLOY.md) | Vercel, variables, CI, Supabase |
| [Compensación](./docs/JUDGE-COMPENSATION.md) | Baremo, km manual, recibos, organizador, panel hub |
| [Arquitectura](./docs/ARCHITECTURE.md) | Capas, servicios, parsers, realtime |
| [API](./docs/API.md) | Referencia `/api/v1` |
| [Auth/RBAC](./docs/AUTH.md) | Roles y permisos |
| [Base de datos](./docs/DATABASE.md) | Tablas, RLS, migraciones |
| [Auditoría de la BD](./docs/AUDIT-DATABASE.md) | Hallazgos del esquema y decisiones pendientes |
| [Rutas](./docs/ROUTES.md) | Mapa de páginas |
| [Componentes](./docs/COMPONENTS.md) | Inventario UI |
| [Diseño](./docs/DESIGN.md) | Tokens y principios UX |
| [Convenciones de import/export](./docs/CONVENTIONS-IMPORTS.md) | Plantillas de datos |
| [Auditoría](./docs/AUDIT.md) | QA y seguridad |
| [Production readiness](./docs/PRODUCTION-READINESS.md) | Gates de calidad |

---

## 🛠️ Mantenedores (CI / releases)

El despliegue es automático en Vercel. Para validar cambios antes de merge:

```bash
npm run verify    # audit (prod + seguridad) + lint + typecheck (tests incluidos) + test + build
```

Detalle de variables, Supabase y checklist de release: [docs/DEPLOY.md](./docs/DEPLOY.md).

---

<p align="center">
  <sub>AEP Tarima · v2.15 · Uso interno AEP · <a href="https://aep-tarima.vercel.app/">aep-tarima.vercel.app</a></sub>
</p>
