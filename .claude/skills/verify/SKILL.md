---
name: verify
description: Comprueba un cambio en AEP Tarima de punta a punta - dependencias, todas las comprobaciones del CI sin secretos y la app en marcha con datos inventados. Úsala antes de abrir o actualizar una PR, o cuando pidan verificar, probar o ver la app.
---

# Comprobar AEP Tarima

Todo corre en local con datos inventados. **Nunca** contra Supabase: no uses `npm run e2e`, `audit:remote`, `supabase:email-branding` ni `db:*`, ni crees un `.env.local` con claves reales.

Los comandos se lanzan desde la raíz. `V=.claude/skills/verify/scripts`.

## 1. Dependencias

```bash
$V/instalar.sh
```

Hace `npm ci`. Si la red no llega a `cdn.sheetjs.com`, deja la `xlsx` 0.18.5 de npm solo en `node_modules`; `package.json` y el lockfile no cambian, y no deben cambiar. Si avisa de eso, va en el informe.

## 2. Comprobaciones

```bash
$V/comprobar.sh rapido     # ~30 s: auditorías, lint, tipos y tests
$V/comprobar.sh completo   # ~2 min: + migraciones, e2e, build y e2e de producción
```

- `rapido` no pasa por la interfaz: un botón que llama a una ruta que no existe lo deja en verde. Antes de entregar, `completo`.
- Sale con 1 si algo falla y con 3 si algo no se ha podido ejecutar (por ejemplo, sin Postgres). Un 3 no es un verde.
- La demo del paso 3 tiene que estar parada: Next no admite dos `next dev` en la misma carpeta.
- Si falla algo, corrige y repite solo eso: `npx vitest run tests/x.test.ts`, o `npm run e2e:local -- gestion` (con `PLAYWRIGHT_EXECUTABLE_PATH=/opt/pw-browsers/chromium` en los contenedores de Claude). Un test no se salta ni se relaja para llegar al verde.

## 3. Ver el cambio en marcha

```bash
$V/demo.sh arrancar        # http://localhost:3199, sesión de super admin
$V/demo.sh parar
```

Los datos viven en memoria: reiniciar la demo los deja como al principio. Hay cinco jueces (`j001`–`j005`), `evt-docs-001` (tarima a medias) y `evt-docs-002` (propuesta pendiente de aprobar). Con la cookie `aep-captura-rol=juez` se entra como la jueza `j001`.

Para mirar una pantalla, guarda esto en un fichero **fuera del repositorio** y ejecútalo con `node`:

```js
const { chromium, devices } = require("playwright"); // si no lo encuentra: require("@playwright/test") desde el repositorio
(async () => {
  const b = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH });
  const base = "http://localhost:3199";
  const mesa = await b.newPage({ viewport: { width: 1440, height: 900 } });
  mesa.on("pageerror", (e) => console.log("ERROR", e.message));
  await mesa.goto(`${base}/competitions/evt-docs-001`);
  await mesa.screenshot({ path: "/tmp/tarima.png" });
  const juez = await b.newContext({ ...devices["iPhone 13"] });
  await juez.addCookies([{ name: "aep-captura-rol", value: "juez", url: base }]);
  const movil = await juez.newPage();
  await movil.goto(`${base}/portal`);
  await movil.screenshot({ path: "/tmp/portal.png" });
  await b.close();
})();
```

**Abre las capturas y míralas**: en escritorio, en móvil y, si tocaste estilos, en oscuro.

Los tres recorridos que más importan. Los e2e cubren enteros los dos primeros; del portal solo comprueban que carga. A mano se repite el que toque tu cambio:

1. **Designar.** `/competitions/evt-docs-001` → clic en un hueco → clic en un juez → recargar. Sigue ahí y la cobertura sube.
2. **Compensar.** `/compensation` → Abrir → km de un juez → Recibo → Marcar pagada. La fila pagada ya no se edita; Deshacer pago la reabre.
3. **Portal del juez.** `/portal` con la cookie, en móvil: designaciones, convocatorias y «Mis sesiones».

## 4. Casos límite

Lo que respondía la API de la demo al escribir esto. `B=http://localhost:3199/api/v1`:

| Prueba | Debe dar |
|---|---|
| `PATCH $B/competitions/evt-docs-001` con `{"fecha":"2026-02-30"}` | 400: esa fecha no existe |
| `POST $B/competitions/evt-docs-001/roster/assign` con `{"slotKey":"S1_central_0","refereeId":"j001"}` | 400: ya está en esa sesión |
| Lo mismo con `"slotKey":"S9_central_0"` | 400: el hueco no existe |
| `POST $B/competitions/evt-docs-002/roster/assign` con `{"slotKey":"S1_central_0","refereeId":"j001"}` | 423: pendiente de aprobación |
| `GET $B/competitions/evt-docs-001` con la cookie de juez | 403 |
| `GET $B/competitions/no-existe` | 404 |

Según el cambio, prueba también: lista vacía, texto muy largo, doble clic en guardar, dos pestañas sobre la misma tarima y un ancho de 375 px.

## 5. Lo que aquí no se puede probar

- **Sanciones y Usuarios**: la demo responde 503. Solo tienen tests.
- **Los demás roles** (delegado de zona, financiero, solo consulta): la demo solo entra como super admin o juez. Un cambio de permisos necesita su test por rol; míralo en `tests/session-rbac.test.ts`.
- **Supabase real**: consultas, RLS, Auth y tiempo real. El CI lo prueba después de fusionar.

## 6. Informe

Qué se ejecutó y con qué resultado, qué recorriste a mano, qué falló y **qué no se ha podido probar**. Para la demo antes de terminar.
