<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# AEP Tarima: cómo se trabaja aquí

Gestión de jueces de la Asociación Española de Powerlifting. Next.js 16, Supabase y Vercel. Código, interfaz, commits y documentación van en español.

## Tres cosas que no se pueden deshacer

1. **Un push a `main` es producción**: despliega y aplica las migraciones. Se trabaja en una rama con PR, y solo el propietario decide fusionar.
2. **El repositorio es público**, y los registros del CI también. Ni datos personales, ni secretos, ni debilidades sin corregir en código, tests, commits, PR o issues. Los datos de prueba son inventados (`@example.test`).
3. **No se toca la base real.** `npm run db:*`, `audit:remote`, `supabase:email-branding` y `npm run e2e` usan credenciales de producción: no se ejecutan sin permiso expreso. `scripts/replay-migrations.sh` borra la base que recibe.

## Antes de escribir

| Si tocas… | Lee |
|---|---|
| Qué hace la app o para quién | [docs/PRODUCT.md](docs/PRODUCT.md) |
| Pantallas o textos | [docs/DESIGN.md](docs/DESIGN.md) |
| Permisos, datos personales o dinero | [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md) y [docs/AUTH.md](docs/AUTH.md) |
| Servicios, parsers o sincronización | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Tablas o migraciones | [docs/DATABASE.md](docs/DATABASE.md) |
| Liquidaciones o recibos | [docs/JUDGE-COMPENSATION.md](docs/JUDGE-COMPENSATION.md) |

## Reglas del código

- Los permisos se comprueban en el servidor, con las funciones de `src/lib/permissions.ts` y `src/lib/auth/session.ts`. Sin zona reconocible no se ve nada.
- Un error de Supabase se lanza: nunca se convierte en lista vacía ni en 0. Las lecturas que crecen usan `fetchAllPagesOf`.
- Lo que cambie en `supabase-*.ts` cambia igual en su gemelo `memory-*.ts`: la demo y los e2e corren sobre la memoria.
- Las fechas de negocio salen de `src/lib/business-date.ts` (hora de Madrid), no de `new Date()`.
- Colores, tamaños y capas salen de los tokens; un test rechaza los valores sueltos.
- Una migración nueva es otro fichero numerado, repetible y no destructivo. Las ya aplicadas no se editan.
- Ninguna dependencia con menos de 7 días entra en el lockfile.

## Antes de entregar

1. `.claude/skills/verify/scripts/comprobar.sh rapido` mientras trabajas. No pasa por la interfaz: puede salir verde con un botón roto.
2. La skill [verify](.claude/skills/verify/SKILL.md) completa antes de la PR, mirando en la demo lo que has cambiado.
3. `/code-review medium` sobre el diff, y se corrige lo que encuentre. En el repositorio nada más revisa el código.
4. Si cambia algo que ve el usuario, se actualiza `docs/GUIA-USO.md` en la misma PR.
5. En la PR: qué cambia, si lleva migración, qué se ha comprobado y **qué no se ha podido probar**.
