# Compensación de gastos de jueces (AEP)

Fuente normativa: [Criterios Compensación Gastos Jueces (31/10/2025)](https://powerliftingspain.es/wp-content/uploads/2025/10/20251031_Criterios-Compensacion-Gastos-Jueces.pdf).

## Responsable

La compensación económica la gestiona el rol **`responsable_financiero_jueces`** (Responsable Financiero Jueces), **no** el delegado de zona ni el delegado de jueces. El `super_admin` puede intervenir como respaldo administrativo.

## Objetivo

Calcular y gestionar la compensación económica por campeonato de cada juez asignado en tarima: funciones por **posición en tarima** (Central, Lateral, Ordenador, Pesaje, etc.), desplazamiento, alojamiento, **montaje del sistema informático** (aparte) y responsable de competición.

## Baremo vigente (código: `src/lib/judge-compensation/rates.ts`)

| Concepto | AEP-3 | AEP-2 | AEP-1 | EPF/IPF |
|---|---:|---:|---:|---:|
| Pesaje | 15 € | 15 € | 20 € | 20 € |
| Sesión (tarima) | 30 € | 30 € | 40 € | 40 € |
| Montaje sistema | Importe manual (Liftingcast / OpenLifter / Goodlift) |
| Km ida+vuelta | 0,13 €/km | | | |
| Alojamiento / día | 25 € | | | |
| Responsable competición | 20 € / campeonato | 20 € | 20 €* | 0 € |

\* AEP-1 responsable: puede ser 20 €/día o dos responsables — decisión del Presidente del Comité (override manual).

### Reglas de negocio

1. **Funciones en tarima**: una línea por **sesión × posición** (`S1` Central, `S1` Ordenador, `S1` Pesaje…). Ocupar la posición ordenador/liftingcast durante el campeonato se paga como cualquier otra función de tarima.
2. **Montaje del sistema informático**: caso aparte — checkbox **Mont.** + importe manual. Es montar/configurar Liftingcast, OpenLifter o Goodlift, **no** ocupar la plaza de ordenador en sesión.
3. **Desplazamiento**: solo si el juez viaja **exclusivamente como juez**. Un vehículo compartido → **un solo** desplazamiento pagado en kilometraje (`shared_vehicle_passenger` en pasajeros).
4. **Km**: **introducción manual** por juez (ida+vuelta, enteros). No se usa geocodificación de sede ni cálculo automático en compensación.
5. **Comparte vehículo**: **solo exime el cobro de kilometraje**; los km siguen siendo obligatorios y se usan para calcular alojamiento.
6. **Alojamiento**: ida+vuelta **> 150 km** y **≥ 2 funciones**. 25 € × días de campeonato. Aplica aunque el juez comparta vehículo.
7. **Internacional EPF/IPF**: hotel oficial fuera de este cálculo; `ambito: epf|ipf` en competición.

## Recibo PDF (export por juez)

El recibo se exporta como **PDF con logo AEP** (logo empotrado en base64, `src/lib/judge-compensation/receipt-logo.ts`), con estilo alineado a los recibos reales AEP/club. La cabecera y los **correos del pie (devolución) varían según el organizador** elegido para el campeonato.

### Tres opciones de organizador (`compensationOrganizer`)

| Tipo | Cabecera | Devolución (pie) |
|---|---|---|
| **Club(es) organizador(es)** (`club`) | Nombre del/los club(es) + línea de afiliación AEP | `compensationClubEmail` del/los club(es) |
| **Asociación Española de Powerlifting** (`aep`) | Membrete AEP nacional | JuecesAEP@gmail.com, con copia a TesoreroAEP@gmail.com y PresidenteAEP@gmail.com |
| **Personalizable** (`custom`) | Nombres introducidos a mano | Correos introducidos a mano |

- **Club(es)**: uno o varios clubes organizadores desde el listado curado AEP, cada uno con sus e-mails de devolución.
- **AEP**: membrete y correos nacionales fijos.
- **Personalizable**: introduces **nombres y correos a mano** (reutiliza el mismo almacén JSONB `compensation_clubs` que la opción club, migración `031`). Útil cuando organiza una entidad que no está en el listado de clubes.

Campos del campeonato (`compensationOrganizer`, `compensationClubName`/`compensation_clubs`, `compensationClubEmail`, `compensationVolunteer`) configuran el texto del recibo. Código: `receipt-document.ts` (`buildHeaderLines`, `buildReturnEmailLine`).

### IBAN — no se almacena

El **número de cuenta (IBAN) no existe en la base de datos ni en perfiles de juez**. Solo se solicita al pulsar **Exportar recibo**; viaja en la petición HTTP, se inserta en el PDF generado y **no se persiste ni se registra** en logs.

```
POST /api/v1/competitions/:id/compensation/:refereeId/export
Body: { "iban": "ES28 0182 …" }   ← efímero
→ application/pdf
```

Código: `src/lib/judge-compensation/receipt-document.ts`, `receipt-pdf.ts`, `iban.ts`.

## Modelo de datos (migrations `024`–`027`, `031`, `034`, `036`)

| Tabla / columna | Uso |
|---|---|
| `referees.domicilio`, `domicilio_lat`, `domicilio_lng` | Referencia del juez (opcional; km manual en compensación). Borrables desde ficha con «Eliminar ubicación» → `NULL` en los tres campos |
| `competitions.ambito`, `compensation_*` | Baremo y metadatos del recibo. `compensation_organizer` admite `club` / `aep` / `custom` (migración `031`) |
| `judge_compensation_claims` | Una fila por juez × campeonato; `is_computer_setup`, `computer_setup_amount`; `travel_amount_override` (importe de viaje fijado a mano, `034`). Borrar el campeonato ya no borra sus liquidaciones (`036`) |
| `judge_compensation_duty_lines` | Desglose por sesión × posición (`role_key`, `role_label`) |

Estados del claim: `borrador` → `enviado` → `aprobado` → `pagado` / `rechazado`.

### Marcar y deshacer un pago

Lo hace quien gestiona la compensación (`canManageCompensation`: `super_admin` y `responsable_financiero_jueces`). La pantalla pasa directamente de cualquier estado abierto a `pagado`; `enviado` y `aprobado` solo se usan por API.

- **Marcar**: exige los km completos (`422`) y que no esté rechazada (`409`). La pantalla envía `expectedTotalAmount`, el total que se confirmó: si el servidor calcula otro, `409` y no se marca. Se guarda primero el desglose y después el estado. No se puede cambiar el importe en la misma petición (`422`).
- **Deshacer**: vuelve a `borrador` y sigue otra vez a la tarima. Un juez fuera de tarima vuelve a `aprobado`, porque recalcular borra los borradores de quien ya no está. `review_comment` conserva importe, quién pagó, quién lo deshizo y cuándo. No va al registro de actividad del inicio: lo leen roles que no ven compensación.
- Reglas en `src/lib/judge-compensation/payment.ts`, comunes a los dos backends.

### Liquidación pagada = congelada

Cuando una liquidación pasa a `pagado`, el dinero ya ha salido y nada puede cambiarlo por la puerta de atrás:

- El importe y el desglose que se enseñan son los guardados al pagar, aunque después cambien el baremo, el tipo o las fechas del campeonato.
- `PATCH` solo admite `status`, `reviewComment` y `travelNotes`; cualquier campo que afecte al importe responde **`423`** (`CompensationClaimPaidError`).
- **Recalcular** y **calcular distancias** saltan las pagadas; las huérfanas (juez que ya no está en la tarima) se borran solo si no están pagadas.
- En la tarima, el juez pagado no puede salir de su hueco: ni asignando a otro, ni liberando, ni vaciando, ni importando un cuadrante, ni cambiando la plantilla.
- Dos personas editando la misma liquidación no se pisan: la escritura compara la versión leída y responde `409` si cambió.

## Arquitectura

```
Roster assignments + template
        ↓
classifyDuties()  →  duty lines (posición tarima por sesión)
        ↓
Km manual por juez  →  ida+vuelta enteros
        ↓
calculateClaim()  →  importes (+ ordenador manual si aplica)
        ↓
judge_compensation_claims (persistido, sin IBAN)
        ↓
Export PDF + IBAN introducido al vuelo
```

## API

| Método | Ruta | Permiso |
|---|---|---|
| `GET` | `/compensation/hub` | `canManageCompensation` — panel central de una temporada (`?year=`) |
| `GET` | `/competitions/:id/compensation` | `canManageCompensation` |
| `POST` | `/competitions/:id/compensation/recalculate` | `canManageCompensation` — en paralelo acotado (6), salta las pagadas |
| `POST` | `/competitions/:id/compensation/:refereeId/distance` | `canManageCompensation` — km con OSRM para un juez |
| `POST` | `/competitions/:id/compensation/distances` | `canManageCompensation` — km de todos (salta las pagadas) |
| `PATCH` | `/competitions/:id/compensation/:refereeId` | `canManageCompensation` — km, comparte, ordenador, resp. (`423` si está pagada y se toca el importe) |
| `POST` | `/competitions/:id/compensation/:refereeId/export` | `canManageCompensation` — body `{ iban }` |

## UI

- **Panel central** `/compensation` — lista los campeonatos con jueces de la temporada elegida, km pendientes y enlace directo. Por defecto, la actual y lo ya programado para después. Un aviso cuenta los campeonatos de otras temporadas sin cerrar: con alguna liquidación en borrador, enviada o aprobada, o con algún juez en tarima sin la suya guardada.
- Página `/competitions/[id]/compensation` (solo responsable financiero / super_admin).
- **Mont.** para montaje del sistema (Liftingcast / OpenLifter / Goodlift), con importe manual. Distinto de la posición ordenador en tarima.
- Desglose por **Sx** con la **posición real** (Juez Central, Pesaje, Lateral…); columna funciones tipo `S1(Cent+Pz) · S2`.
- Organizador del recibo con selector de 3 opciones (club(es) organizador(es) / Asociación Española de Powerlifting / personalizable). Clubes desde listado curado (~180 clubes AEP en `src/lib/aep-clubs-curated.ts`); la opción personalizable acepta nombres y correos a mano.
- Totales bloqueados hasta completar todos los km (modo `none` exento); mientras tanto se muestra el total provisional.
- La tarjeta del organizador se pliega cuando ya está guardado. Las filas pagadas se ven con el distintivo «pagada» y no son editables.
- Exportar recibo → modal con IBAN → PDF con logo AEP (sin desglose línea a línea en el PDF; desglose en pantalla).
- Baremo también en **Normativa** → pestaña Compensación de jueces.

Ver captura: `docs/images/10-compensacion.png`.

## Tests

- `tests/judge-compensation.test.ts` — baremo, ordenador manual y totales.
- `tests/judge-compensation-km.test.ts` — km manual, comparte y alojamiento.
- `tests/judge-compensation-breakdown.test.ts` — desglose por posición en tarima.
- `tests/judge-compensation-receipt.test.ts` — texto del recibo e IBAN efímero.
- `tests/compensation-hub.test.ts` — panel central.

---

**Producción:** [https://aep-tarima.vercel.app](https://aep-tarima.vercel.app) · v2.4
