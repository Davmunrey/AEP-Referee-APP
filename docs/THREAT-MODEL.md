# Modelo de amenazas

Qué protege AEP Tarima, de quién y con qué reglas. Es la referencia para revisar cualquier cambio que toque permisos, datos personales o dinero. Los controles, uno a uno, están en [AUTH.md](./AUTH.md), [DATABASE.md](./DATABASE.md#rls) y [AUDIT.md](./AUDIT.md).

> **Este repositorio es público.** Aquí no se describen debilidades sin corregir: se le cuentan en privado al propietario. Tampoco en issues, PR, commits ni registros de CI.

## Dónde corre

Navegador → Vercel (Next.js) → Supabase (Postgres, Auth, Storage). El navegador nunca lee tablas de negocio: todo pasa por `/api/v1` o por páginas de servidor, que usan la clave `service_role`. Esa clave salta la RLS, así que **los permisos de la aplicación son la barrera real** y la RLS cerrada es la red de seguridad.

Un push a `main` despliega y aplica las migraciones pendientes: quien escribe en `main` escribe en producción.

## Qué duele más si se filtra o se rompe

| Activo | Por qué |
|---|---|
| Clave `service_role`, cadena de la base y demás secretos | Acceso completo, sin permisos de por medio |
| Expediente disciplinario, exámenes e informes | Datos sensibles de personas concretas |
| Contacto y domicilio de los jueces | Datos personales; el domicilio, además, sitúa a alguien |
| Liquidaciones y pagos | Dinero, y la prueba de que se pagó |
| IBAN | Solo pasa por la petición del recibo: ni base de datos ni registros |
| Tarimas y su historial | Un campeonato sin jueces, o un arbitraje que no consta |

## Quién y cómo

| Actor | Intento plausible | Regla que lo frena |
|---|---|---|
| Anónimo en Internet | Probar contraseñas o códigos; averiguar quién es juez | Límites de intentos compartidos; respuestas idénticas exista o no la cuenta |
| Juez con cuenta | Llamar a la API de gestión o ver datos de otro juez | `requireJudgeUser`: actúa siempre con el `refereeId` de su sesión, nunca con uno recibido |
| Delegado de zona | Leer o tocar otra zona cambiando un id | Comprobación de zona en el servidor; sin zona reconocible no ve nada |
| Solo consulta o financiero | Llegar a datos que su pantalla no enseña | Recorte en el servidor, también en las páginas, no solo en la API |
| Quien envía un fichero | PDF, Excel o foto hechos para romper el lector o colar contenido | Firma, tamaño y límites; vista previa antes de aplicar |
| Dependencia comprometida | Una versión maliciosa que llega con una actualización | `npm audit` en cada PR; ninguna versión con menos de 7 días entra en el lockfile |
| Una persona con prisa, o un agente | Migración destructiva, script contra producción, dato real en un test | Reglas de [AGENTS.md](../AGENTS.md); migraciones idempotentes y no destructivas; revisión antes de fusionar |

## Al revisar un cambio

- Ruta nueva: ¿exige sesión, rol **y** zona? ¿Hay un test con el rol que no debe pasar?
- Dato nuevo hacia el navegador: ¿lo necesitan todos los roles que abren esa página?
- Tabla nueva: RLS activada y sin políticas para `anon` ni `authenticated`.
- Mensaje de error o registro: sin correos, nombres, IBAN ni textos de Postgres. Los registros de CI son públicos.
- Servicio externo nuevo: ¿qué dato sale? Se actualiza la sección de privacidad de `/docs` en el mismo cambio.
- `AEP_DOCS_CAPTURE` abre una sesión de administrador sin contraseña: solo funciona fuera de producción, y así debe seguir.

## Decisiones con contrapartida

Ya tomadas y documentadas; cambiarlas es cosa del propietario.

- Si el servicio de contraseñas filtradas no responde, la contraseña se acepta y queda en el registro ([AUTH.md](./AUTH.md)).
- Las direcciones se consultan en servicios públicos de OpenStreetMap, sin nombre ni otro dato del juez.
- Los avisos en el móvil salen vacíos: el servicio de cada navegador solo sabe que hay uno. El texto lo pide el dispositivo con la sesión de esa persona.
- No hay servicio externo de vigilancia de errores: se miran los registros de Vercel.
