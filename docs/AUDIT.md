# QA y seguridad

Última revisión: octubre 2026 (v2.4). Alcance: repo, CI GitHub, flujos de usuario recorridos pantalla a pantalla (escritorio y móvil a 375 px).

**Producción:** [https://aep-tarima.vercel.app](https://aep-tarima.vercel.app)

## Veredicto

App **operativa en producción** en Vercel. CI verde, **1233 tests** (1234 con 1 skip, 200 archivos, Vitest), lint OK, typecheck OK (tests incluidos), build OK. Migraciones en el repositorio y aplicadas en producción hasta `039`; el job «Reproducir migraciones» las aplica todas sobre un Postgres limpio en cada PR, y lo realmente aplicado en Supabase lo comprueba `npm run audit:remote`.

## QA operativo

| Área | Estado | Notas |
|---|---|---|
| Login | OK | `POST /auth/login` server-side; rate-limit IP+email |
| Dashboard | OK | KPIs, salud, recomendaciones; sincronización en vivo |
| Dashboard zonal | OK | `delegado_zona` acotado por macrozona |
| Campeonatos | OK | Alta, dedupe, import calendario con preview |
| Tarima | OK | Plantilla, cuadrante, asignación, imprevistos, badges compactos. Una tarima nueva arranca en «Plantilla» y no deja enviar a aprobación sin plantilla ni jueces |
| Realtime | OK | Cambios propagados entre usuarios (Supabase Realtime + poll 30 s) |
| Conflictos sesión | OK | Tarima+tarima bloqueado; tarima+pesaje forzable con confirmación |
| Imports horario | OK | Merge parcial de sesiones |
| Cuadrantes | OK | Parser por geometría; 4 formatos AEP |
| Normativa | OK | 4 pestañas en `/regulations` |
| Domicilio OSM | OK | Autocomplete API servidor; eliminar ubicación guardada |
| Compensación | OK | Hub batch, km manual, montaje sistema, export PDF IBAN efímero; liquidaciones pagadas bloqueadas (`423`) |
| Soporte | OK | Tickets con fotos, hilo de comentarios, adjuntos en bucket privado con URL firmada |
| Móvil | OK | Cajón de navegación; sin desbordes horizontales en ninguna ruta a 375 px |
| Ayuda | OK | Widget guía por rol + buscador local de temas (sin IA) |
| Usuarios / contraseñas | OK | Self-change + admin-reset |
| Ascensos / aprobaciones | OK | Decisión booleana obligatoria y motivo obligatorio al rechazar |
| Rendimiento | OK | Consultas optimizadas, caché estática, índices Postgres |

## Ciberseguridad

| Control | Estado |
|---|---|
| Auth middleware | OK |
| API `requireApiUser` | OK |
| RBAC mutaciones | OK |
| RBAC zona (`resolveZoneCode`) | OK — fail-closed |
| RLS Supabase | OK, deny-by-default |
| RLS endurecido (`033`) | OK — políticas permisivas eliminadas en `referee_sanctions` y `competition_availability`; solo servidor (`service_role`). Advisors sin los 2 WARN previos |
| Login brute force | OK — límites en memoria y compartidos en la base (`046`), con tope por IP sobre todos los e-mails |
| CSP | OK — páginas con nonce por petición y `strict-dynamic`, sin `unsafe-eval` ni `unsafe-inline` en `script-src`; la API conserva una política fija sin `unsafe-eval` (el cuadrante imprimible necesita script en línea). Comprobado sobre el build de producción por `tests/e2e/prod` y vigilado por la regla `CSP-01/02` de `audit:security` |
| IBAN compensación | OK — efímero, no persiste |
| Imports PDF/XLSX | OK — límites y preview; SheetJS 0.20.3 (sin los avisos de la 0.18.5) |
| RLS restos (`037`) | OK — sin políticas `USING (true)` en `activity_log`, `roster_history`, `referee_availability` |
| Tablas nuevas con RLS | OK — un test falla si una `CREATE TABLE` no activa RLS |
| Alta de cuentas (`038`) | OK — la bandera `invited` de los metadatos (que escribe el propio usuario) ya no activa la cuenta |
| Códigos de acceso (`046`) | OK — intentos fallidos y consumo del código en una sola sentencia; al canjear se cierran las sesiones abiertas |
| Textos de la API | OK — topes de longitud en todas las rutas de edición (`lib/api/text-limits`) |
| Datos personales en el repositorio | OK — recibos y cuadrantes reales retirados y purgados del historial (2026-11-22) |
| Adjuntos | OK — tipo por firma binaria, 5 MB, 5 por envío |
| Realtime `app_sync_state` | OK — solo SELECT authenticated |
| Contraseñas filtradas | OK — comprobación propia en el servidor contra Pwned Passwords; si el servicio no responde se acepta la contraseña y queda en el log. El toggle de Supabase exige el plan Pro y no se usa |

## Invariantes cubiertas por tests de regresión

Clases de fallo que la aplicación ya no puede volver a cometer en silencio.
Cada una tiene su fichero en `tests/regression-batch-*`.

| Invariante | Por qué importa |
|---|---|
| Una lectura fallida nunca se lee como «no hay nada» | `supabase-js` no lanza: devuelve `{data:null,error}`. Por esa vía un corte de red vaciaba el censo, levantaba una sanción, presentaba un hilo de soporte sin respuestas o imprimía un cuadrante sin un solo juez |
| Las lecturas grandes van paginadas | PostgREST corta en 1000 filas: el máximo de un id, un contador o un total se calculaba sobre un trozo arbitrario |
| El dinero pagado congela el puesto en la tarima | Por todas las puertas: asignar, liberar, vaciar, importar cuadrante, cambiar la plantilla y recalcular |
| Nadie pisa el trabajo de otro sin enterarse | Compare-and-set en huecos, liquidaciones, propuestas de aprobación y ascensos; 409 en vez de sobrescritura muda |
| Las zonas se comparan canonicalizadas | Las columnas `zona` de informes, ascensos y propuestas son texto libre con códigos legados anteriores a la 013 |
| La PII se recorta también en las páginas | El recorte por rol vivía solo en las rutas API, y quien entrega el censo al navegador es la página |
| Un `catch` que avisa no tira el mensaje del servidor | El servidor dice qué falta; enseñar un genérico deja al usuario sin salida |
| Paridad memoria/Supabase | El backend de desarrollo corta donde corta producción, no donde le apetece |
| Las fechas son del calendario español | El servidor corre en UTC; «hoy», el inicio de una sanción o qué campeonato es «próximo» se calculan en `Europe/Madrid` |
| Una fecha que no existe es un 400 | `2026-02-30` se rechaza en campeonatos, sanciones y exámenes en lugar de desbordarse al mes siguiente |
| La decisión de una revisión es booleana | `"false"` como texto se leía como aprobación |
| Las migraciones se reproducen enteras en CI | Una migración que asume un esquema que producción no tiene falla en el PR, no en `main` |

## Riesgos vivos (backlog)

- `xlsx` ya no tiene avisos: se instala la 0.20.3 desde el CDN oficial de SheetJS (npm no publica versiones nuevas).
- Varias dependencias transitivas se fuerzan a versiones corregidas con `overrides`: `postcss`, `sharp`, `brace-expansion`, `fast-uri` y `source-map-js`. `vite` se fija en la línea 8.1 (`~8.1.7`), porque con vite 8.3 npm 10.9 falla al resolver sus peers («Cannot read properties of null (reading 'edgesOut')»). `minimatch` sube a la 11 solo dentro de `@typescript-eslint/typescript-estree`. El aviso de `braces` (`GHSA-vfj7-8cjw-p6xm`) lo retiró GitHub el 2026-10-23 y ya no está en la lista permitida de `scripts/security-audit.mjs`.
- OCR/PDF depende de herramientas del entorno serverless en algunos casos.
- E2E profundo (import → cuadrante → export) pendiente.
- E2E smoke compensación pendiente.
- Actualizaciones mayores hechas el 2026-11-24 (cada una en su commit, con tests, build y e2e):
  - **Next 16**: `src/middleware.ts` pasa a `src/proxy.ts`; ESLint con configuración plana nativa. Las reglas nuevas de React (`react-hooks` 7) se corrigieron en lugar de desactivarlas (`src/hooks/use-prop-change.ts`, `use-is-client.ts`).
  - **ESLint 10**: `eslint-plugin-react`, `-import` y `-jsx-a11y` aún no lo declaran en sus peers (npm avisa); se comprobó que sus reglas disparan.
  - **TypeScript 7** para `npm run typecheck` (paquete `typescript-7`). El paquete `typescript` queda en 6.0 porque TS 7 no trae la API de JavaScript que usan `typescript-eslint` (admite < 6.1) y `next build`. Cuando la soporten, se quita el alias.
  - **Vitest 5**, **`@supabase/ssr` 0.12** (con las cabeceras anticaché al rotar la sesión), **`lucide-react` 1.x**, **`pdfkit` 0.21**.
  - **`pdf-parse`** sustituido por **`pdfjs-dist` 6** (su motor): la 2.x ya no da la posición de cada texto. Comparado con los 25 cuadrantes reales de 2026.
  - Se queda **`@types/node` 22**: los tipos deben coincidir con el Node que corre (22, `.nvmrc`), no con la última versión.

## Comandos verificación (mantenedores)

```bash
npm run verify
npm run e2e
npm run audit:remote
```

---

**Producción:** [https://aep-tarima.vercel.app](https://aep-tarima.vercel.app) · v2.4
