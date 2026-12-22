# Ensayo de servicio C5 (WIP)

Solo para una base desechable sin red y sin datos de producción. No ejecutar contra Render ni producción.

El ensayo usa /var/run/postgresql, supabase_admin y c5_service_test. Verificar que ambos contenedores usan network=none, sin puertos, con listen_addresses vacío y cron.launch_active_jobs=off. No montar .env ni credenciales reales.

La base usada se restauró solo con esquema; omitió siete event triggers y no reproduce roles, permisos ni servicios completos. El ensayo verifica identidad y libro vacío, usa datos sintéticos en una transacción y hace ROLLBACK.

Verificar después los conteos y sesiones; las secuencias pueden avanzar. El directorio se montó como /testapp/test y quedó fuera de la suite automática.

PASS 1/1 (2026-12-22): el servicio cierra el mes de un lote sintético posteado y relee el balance cerrado dentro de una transacción con ROLLBACK. Para permitir el cierre, se adelanta Date.now del servicio 40 días y se restaura en finally; no se altera el reloj de PostgreSQL ni el lote finalizado. Configuración y auditoría son simuladas.

La prueba también usa un snapshot y límites artificiales para ejercitar la comparación. Tras el ensayo: periods=0, batches=0, entries=0 y otras sesiones=0; listen_addresses vacío y cron off. No valida HTTP, UI, roles/permisos reales ni C5 completo.

Lo anterior describe `accounting-periods.integration.spec.ts`.

## Transacciones con DbService real

`accounting-periods.tx.spec.ts` es un ensayo separado, fuera de la suite automática. Usa una URL fija por socket a `c5_tx_test_20261222`. Exige una base exclusivamente sintética y vacía, sin red, sin puertos ni credenciales reales, con cron desactivado. Verificar identidad y aislamiento antes de usarlo; nunca apuntarlo a producción ni a Render.

A diferencia del ensayo anterior, hace COMMIT de un cierre y una reapertura y deja un período sintético persistido. Prueba también el rechazo de cierre duplicado y un ROLLBACK deliberado. La base usada ya contiene el período REOPENED de 2026-11: no repetir sobre ella sin preparar un destino sintético nuevo y revisar el fixture y la URL fija. No borrar datos para hacer pasar la prueba.

PASS el 22-12-2026 contra esquema sintético: configuración y auditoría simuladas; sin lotes, entradas ni outbox persistidos y sin otros clientes de esa base al verificar. No valida HTTP, UI, roles reales, cierre con movimientos ni C5 completo.

## Estado general y pendientes de C5

Los archivos docs/c5-*-guard-wip.sql son borradores ya sustituidos por la migración 20261222010000 (ver el final); no usarlos. Los cambios de servicio, contrato y UI siguen locales; no se ha hecho commit ni despliegue.

El 22-12-2026 pasaron 15 pruebas unitarias simuladas y 7 HTTP con servicio simulado, usando ts-jest isolatedModules y sin comprobación de tipos. Las carreras de batch, entradas y pagos se ensayaron en READ COMMITTED con operaciones administrativas y fixtures; no por la API con roles reales.

El typecheck global del backend no pasó por errores de dependencias ajenas a accounting; el del frontend no terminó por memoria. El lint y typecheck focalizados de la página pasaron nuevamente después de añadir el aviso y las traducciones; no validan la UI en navegador ni versiones mezcladas.

Pendientes antes de considerar una migración: probar el flujo HTTP y UI con datos sintéticos y roles representativos, inventariar escritores y clientes alternativos, y validar versiones mezcladas. También revisar permisos efectivos y preparar migración y reversión específicas. No restaurar la copia completa sobre producción.

## Inventario parcial de escritores (22-12-2026)

En backend/src, la búsqueda literal encontró seis inserciones DRAFT en returns, admin, shipping-settlement, processor-payouts y seller-balance; esas rutas también llaman a post_ledger_batch. Las migraciones locales de payment_incidents, coupons_affiliates y refund_processor_clearing contienen inserciones y llamadas a esa función.

En el catálogo de la copia aislada, payments tiene UNIQUE(order_id) y environment permite sólo TEST, LIVE o NULL. confirm_payment_capture y complete_zero_total_checkout vinculan order_id; el segundo crea un pago NO_CHARGE con environment NULL. Son rutas candidatas para probar con la guarda de clasificación.

Este inventario es parcial: las búsquedas literales pueden omitir SQL dinámico, otros clientes y funciones indirectas. Faltan validar permisos efectivos, roles y rutas reales con datos sintéticos, además de las carreras y versiones mixtas; no se han ejecutado estos RPC.

## HTTP GET con DbService real (22-12-2026)

`accounting-periods.http-db.spec.ts`, temporal y fuera de la suite automática, pasó 1/1 con Docker sin red y DbService real por socket a `c5_tx_test_20261222`. Se usó ts-jest isolatedModules sin comprobación de tipos, auditoría y jose simulados, y una URL Supabase sintética; no se montaron credenciales reales.

El ensayo cerró el periodo sintético 2025-09 y probó GET con snapshot comparable y sin `comparisonCriteria`. Después, la consulta de control devolvió batches=0, entries=0 y filas del periodo 2025-09=0. No valida UI, roles ni autenticación reales, cierre con movimientos o versiones mezcladas; no valida C5 completo.

## Revisión estática de clientes y versiones (22-12-2026)

La búsqueda literal `admin/accounting/periods` encontró la página de administración y pruebas. No cubre rutas compuestas dinámicamente, archivos excluidos ni clientes externos.

En los diffs locales, el backend nuevo devuelve 409 a un GET sin `comparisonContract=1` si el período cerrado no es comparable; cuando responde, `differences` sigue siendo un arreglo. La UI anterior usa `differences.length`. La UI nueva exige `comparisonAvailable === true` para mostrar diferencias y avisa si falta en un período cerrado: con backend anterior puede ocultar diferencias que éste devuelve.

Esto es una revisión estática, no una prueba de versiones mezcladas ni un inventario completo de clientes. Validar las combinaciones con datos sintéticos antes de cualquier migración o despliegue.

## Render estático de cierre UI (22-12-2026)

backend/test/accounting-close-ui.spec.cjs pasó 6/6 (1 suite, 2.068 s) con la página real y datos sintéticos forzados. Cubre payload sin comparisonAvailable, comparación no disponible, diferencias presentes o ausentes, período abierto y URL opt-in del contrato.

Se ejecutó con Jest del backend y React del frontend en una imagen local, con --projects apuntando a test/jest-accounting-ui.config.cjs, --pull=never, red deshabilitada, raíz y montajes de código y dependencias de solo lectura y tmpfs en /tmp; sin base de datos ni credenciales.

Es render estático con hooks y dependencias simulados: no prueba navegador, interacción o carga asíncrona, HTTP, roles o autenticación reales ni una instalación legacy. La función de consulta se invoca con un doble; no se hace una petición al renderizar. No valida versiones mixtas de extremo a extremo ni C5 completo.

## Roles en HTTP aislado (22-12-2026)

`backend/test/accounting-periods-auth.http.spec.ts` pasó 4/4 (1 suite, 17.093 s). En las cuatro rutas, con `AuthGuard` real en un módulo de prueba, se verificó 401 sin identidad, 403 para CUSTOMER/SELLER/SUPPORT/MODERATOR y acceso de ADMIN/SUPER_ADMIN al servicio simulado.

La identidad se inyecta sólo mediante middleware de prueba. Servicio, DB y `jose` son dobles; no se verifica JWT, MFA, AppModule completo, permisos efectivos ni roles reales. El primer arranque falló antes de ejecutar pruebas por `jose` ESM en Jest/CommonJS; se usó el doble para esta prueba que no ejerce JWT.

Ejecutado en imagen local con `--pull=never`, red deshabilitada, raíz y montajes de sólo lectura y tmpfs; sin socket DB ni credenciales. `ts-jest` usó isolatedModules, sin comprobar tipos. C5 sigue WIP; no valida el flujo integral ni autoriza migración o despliegue.

## Comprobación de tipos focalizada (22-12-2026)

`tsc --noEmit` sobre `backend/test/accounting-periods*.ts` y sus imports terminó con exit 0. Se usaron opciones explícitas ES2022/CommonJS, decoradores, strict, `strictPropertyInitialization=false`, `useUnknownInCatchVariables=false` y `skipLibCheck`; no se usó el tsconfig completo. Imagen local con `--pull=never`, red deshabilitada, raíz y montajes de código y dependencias de solo lectura, sin DB ni credenciales. Esto comprueba tipos, no ejecuta pruebas ni sustituye el typecheck global.

El typecheck global del backend con su tsconfig terminó con exit 2: falta `@anthropic-ai/sdk` y hay errores TS7006 en servicios de catálogo y vendedor. No se instalaron dependencias; no implica PASS global ni C5 completo.

## Línea base UI aislada (22-12-2026)

`backend/test/accounting-close-ui-baseline.spec.cjs` pasó 4/4 (1 suite, 2.412 s) con `page.tsx` extraída de HEAD `c1bf2146505301bee9082abdb8778e3a548314f4`. La consulta no añade el opt-in; un error forzado selecciona la rama de error; las diferencias suministradas producen aviso. Un 200 contrafactual sin comparación disponible no muestra el aviso nuevo.

La página de HEAD se montó sobre la ruta local sólo dentro del runner. Se usaron `jest-accounting-ui-baseline.config.cjs` y los dobles de `accounting-close-ui.fixture.cjs`. Imagen local con `--pull=never`, red deshabilitada, raíz y montajes RO, tmpfs, sin DB ni credenciales. Hooks, datos y error forzados: no hay HTTP real, navegador, interacción asíncrona ni instalación desplegada. No valida la matriz real de versiones mezcladas ni completa C5.`

## Importes de snapshots versionados (22-12-2026)

En `backend/test/accounting-periods.spec.ts`, tres casos sintéticos con `closing`, `debits` o `credits` malformados fallaron antes de la corrección: el servicio indicaba comparación disponible (15/18 pasaron). El servicio ahora exige el formato canónico de `numeric(18,2)::text` para esos importes de snapshots versión 1; si no cumple, no compara. Tras el cambio la suite pasó 18/18 (1 suite, 14.067 s).

Ensayo con DB simulada, `ts-jest` en `isolatedModules` sin comprobar tipos, imagen local `--pull=never`, red deshabilitada, raíz y montajes de sólo lectura, tmpfs y sin DB ni credenciales reales. No valida datos históricos reales, HTTP/UI, permisos ni C5 completo.

Tras esta corrección, se repitió el typecheck focalizado de `test/accounting-periods*.ts` y sus imports con las opciones explícitas arriba: exit 0. No sustituye el typecheck global, que sigue sin pasar en el entorno anterior.

## Ruta Bearer con dobles (22-12-2026)

En `backend/test/accounting-periods-token-path.http.spec.ts`, AuthGuard real en un módulo de prueba rechazó ausencia de credenciales, rechazo sintético del verificador y claim anónimo antes de consultar DB; CUSTOMER resuelto recibió 403 y ADMIN 200. Se comprobó que issuer y audience se pasan al doble de verificación. PASS 5/5 (1 suite; Jest 18.358 s).

El verificador JOSE, la DB y el servicio son dobles con identidades sintéticas. No se verifica firma, JWKS, MFA, permisos efectivos, AppModule completo ni flujo real. Runner con imagen local `--pull=never`, red deshabilitada, raíz y montajes de solo lectura, tmpfs, sin DB ni credenciales reales; `ts-jest` en `isolatedModules`, sin comprobar tipos. No completa C5.

Tras añadir este test, el typecheck focalizado de `test/accounting-periods*.ts` y sus imports terminó con exit 0 en el mismo entorno aislado y con opciones explícitas. No sustituye el typecheck global, que sigue fallido.

## Snapshot malformado con PostgreSQL sintético (22-12-2026)

En `accounting-periods.integration.spec.ts`, tras cerrar y releer el mes de un lote sintético, se corrompió en una copia del snapshot versionado cada uno de `closing`, `debits` y `credits`. Cada lectura devolvió `comparisonAvailable=false` y `differences=[]`. PASS 1/1 (1 suite; Jest 9.406 s).

El ensayo usó PostgreSQL sintético por socket en una transacción con ROLLBACK; configuración y auditoría simuladas, Date.now del servicio adelantado y restaurado. Antes y después: periods=0, batches=0, entries=0, otras sesiones=0, listen vacío y cron off. Runner sin red, montajes y raíz de solo lectura, sin credenciales reales; ts-jest isolatedModules sin typecheck. No valida HTTP/UI, permisos reales, datos históricos ni C5 completo.


## Clave de comparación (22-12-2026)

En `backend/test/accounting-periods.spec.ts`, una moneda de snapshot sintética corrupta `USD:A` con código `B` y una fila viva `USD` con código `A:B` colisionaban en la clave delimitada. Antes del cambio, la prueba recibió `[]`: FAIL 1/19, con 18 casos previos aprobados (Jest 14.894 s).

La prueba llama a `diff` directamente con filas simuladas, sin DB ni datos reales. En el esquema sintético, `currencies.code` exige tres mayúsculas; no se infieren reglas de otro entorno. El caso no demuestra una incidencia real.

`diff` usa ahora `JSON.stringify([currency, code])`; la reejecución pasó 19/19 (1 suite; Jest 29.309 s), incluido el caso de delimitador. Runner local sin red, montajes de solo lectura, sin DB ni credenciales reales; `ts-jest` isolatedModules sin typecheck. No valida C5 completo.

El typecheck focalizado posterior sobre `test/accounting-periods*.ts` y sus imports terminó con exit 0 usando opciones explícitas, imagen local sin red y montajes de solo lectura. No sustituye el typecheck global, antes fallido, ni valida el flujo real.

## HTTP con AuthGuard y PostgreSQL sintético (22-12-2026)

`accounting-periods-auth-db.http.spec.ts` pasó 1/1 (1 suite; Jest 24.797 s): POST sin identidad respondió 401, CUSTOMER sintético 403 y ADMIN sintético 201; los GET cubrieron snapshot comparable y no comparable con y sin opt-in. El servicio y DbService usaron PostgreSQL sintético por socket; el guard fue real en un módulo de prueba.

Antes y después: batches=0, entries=0, período 2025-09=0 y otras sesiones=0. El contenedor de DB estaba en network none, sin puertos, listen vacío y cron off. Se limpió sólo el período de prueba por fecha y nota exacta. Runner con imagen local --pull=never, sin red, raíz y montajes de código/dependencias/prueba de solo lectura y tmpfs.

Identidades inyectadas por middleware de prueba, JOSE, DB del guard, configuración y auditoría simulados; ts-jest isolatedModules sin typecheck. No valida JWT/JWKS, MFA, AppModule, permisos efectivos, UI ni C5 integral. En esa ejecución no se ensayó reapertura HTTP.

Ampliación posterior (22-12-2026): PASS 1/1, Jest 16.043 s (suite 12.911 s). El POST de reapertura devolvió 401 sin identidad, 403 para CUSTOMER sintético y 201 para ADMIN sintético; se comprobaron REOPENED, las notas de cierre y reapertura, y el GET posterior. Son las mismas condiciones y limitaciones del ensayo anterior. Antes y después: batches, entries, período objetivo y otras sesiones en cero; listen vacío y cron off.

Typecheck focalizado del test HTTP/AuthDB y sus imports: exit 0 con tsc --noEmit y opciones explícitas, en imagen local sin red, socket ni credenciales y con montajes de solo lectura. No sustituye el typecheck global, previamente fallido.

## HTTP con backend de línea base HEAD (22-12-2026)

`accounting-periods-baseline-db.http.spec.ts` pasó 1/1 (1 suite; Jest 14.273 s, suite 13.083 s). Se montaron sólo dentro del runner el servicio y controlador extraídos de HEAD `c1bf2146505301bee9082abdb8778e3a548314f4`. Con AuthGuard y DB sintética por socket, los POST de cierre y reapertura denegaron identidad ausente y CUSTOMER sintético y aceptaron ADMIN sintético. Los GET con y sin `comparisonContract=1` devolvieron 200, `differences: []` y no incluyeron `comparisonAvailable`.

Antes y después: batches=0, entries=0, periodo 2025-09=0 y otras sesiones=0; listen vacío y cron off. DB sin red ni puertos. Runner con imagen local, red none, raíz y montajes RO, tmpfs y socket sintético. Limpieza restringida al periodo y nota de prueba.

Identidades de middleware, JOSE, DB del guard, configuración y auditoría simulados; ts-jest isolatedModules sin typecheck. No valida una versión desplegada, UI/interacción, matriz extremo a extremo, JWT/JWKS, MFA, AppModule ni permisos efectivos. Para reproducir, montar ambos archivos HEAD sobre el runner. C5 sigue WIP.

Typecheck focalizado del test baseline y sus imports: exit 0 con tsc --noEmit y opciones explícitas, usando los archivos HEAD montados en solo lectura en imagen local sin red, socket ni credenciales. No sustituye el typecheck global, previamente fallido.

## Snapshot versionado con tuplas duplicadas (22-12-2026)

En `backend/test/accounting-periods.spec.ts`, un snapshot sintético versionado con la misma tupla `currency`/`code` duplicada produjo `comparisonAvailable=true` antes del cambio. El servicio exige ahora tuplas únicas; si hay duplicados, no compara (`comparisonAvailable=false`, `differences=[]`).

Reejecución del 22-12-2026 con el Jest local del backend (configuración de `package.json`, no el runner en contenedor): unitarias 20/20, HTTP con dobles 16/16 (3 suites: auth, contract y token-path) y render de UI 6/6. No valida C5 completo.

## Guardas SQL juntas con roles representativos (22-12-2026)

`guards-roles.sh` instala los tres borradores `docs/c5-*-guard-wip.sql` como `postgres` en `c5_tx_test_20261222` y los prueba dentro de una transacción con ROLLBACK. PASS 19/19. El script comprueba antes que el contenedor no tiene red ni puertos, y después que conteos, roles y cuerpos de las funciones no cambiaron.

Resultados:

- Guarda actual: bloquea a la API en un mes cerrado, pero `service_role` no puede postear ningún lote, ni con el mes abierto, porque no tiene permiso sobre `nx_accounting_periods` y la función es SECURITY INVOKER. El borrador (SECURITY DEFINER) lo corrige.
- Guarda de entradas actual: permite sacar una entrada de un lote POSTED moviéndola a otro DRAFT. El borrador lo impide.
- Con los borradores: la API y `service_role` postean con el mes abierto y reciben `ACCOUNTING_PERIOD_CLOSED` con el mes cerrado; también se bloquea postear antes de un cierre posterior.
- Pagos: vincular un pago TEST a un pedido con asientos ya cerrados se bloquea; a un pedido sin asientos, o con un pago LIVE, se permite.

Alcance real de la guarda de pagos: `environment` ya es inmutable y los pagos no se pueden borrar, así que sólo actúa al vincular `order_id` por primera vez. `confirm_payment_capture` y `complete_zero_total_checkout` crean el pedido y lo vinculan en la misma transacción; por lectura del código, no deberían verse bloqueados. No se han ejecutado estos RPC.

Aislamiento: la búsqueda literal en `backend/src` y las migraciones, y en las funciones `public` de la copia, no encontró REPEATABLE READ ni SERIALIZABLE. No cubre clientes externos ni la configuración por defecto de producción.

**Roles en producción (confirmado el 22-12-2026).** La API entra como `rd_api_runtime`, miembro de `nexovax_api_runtime`. Una consulta de sólo lectura a `pg_roles` en BovedaNegra, autorizada por el usuario, devolvió BYPASSRLS activo en `rd_api_runtime` y `postgres`, e inactivo en `nexovax_api_runtime`. Coincide con lo que supone el ensayo: la API ve y escribe `nx_accounting_periods` aunque tenga RLS sin políticas, y las funciones SECURITY DEFINER propiedad de `postgres` también la leen. No se consultó nada más de producción.

Límites del ensayo: pedidos y pagos se crean sin su cadena de checkout, con triggers y cuatro FK de `payments` desactivados sólo para el fixture; se concede CREATE en `public` a `postgres` dentro de la transacción. No prueba carreras, COMMIT ni versiones mezcladas.

## Migración y reversión (22-12-2026)

Preparadas y ensayadas en local (aplicación en producción: ver el final):

- `supabase/migrations/20261222010000_nexovax_accounting_period_guards.sql`
- `supabase/rollbacks/20261222010000_nexovax_accounting_period_guards.down.sql` (a mano; no moverla a `supabase/migrations`)

Diferencias con los borradores: la guarda de pagos pasa a llamarse `nx_guard_payment_classification` (trigger `trg_payments_closed_period`), actúa sólo en INSERT y en cambios de `order_id` o `environment` (borrar pagos ya está prohibido) e indica el mes cerrado. `lock_timeout` de 5 s para no bloquear el checkout. La migración se detiene con `ENTRY_GUARD_UNKNOWN_VERSION` si la guarda de entradas no es la original conocida ni la nueva, porque la original no está en este repositorio.

Ensayos en la base sintética sin red:

- `guards-roles.sh`, PASS 21/21 con ROLLBACK: roles, migración aplicada dos veces y reversión. Sustituye a la versión de 19 comprobaciones que instalaba los borradores.
- `guards-migration.sh`, PASS 10/10 con COMMIT en un clon desechable que crea y borra (`c5_migration_check`), unos 22 s. Antes de migrar, un lote se cuela mientras otra sesión está cerrando el mes; después, espera y se rechaza. Un cierre espera al lote en curso y lo ve. Lo mismo se comprueba en ambos sentidos al vincular un pago TEST. REPEATABLE READ se rechaza. Tras revertir, el volcado de esquema es idéntico al inicial.

- `guards-service.sh`, PASS 1/1 con el backend local y 1/1 con el de HEAD (`c1bf214`), en paralelo y cada uno en un clon desechable migrado. Con movimientos reales por HTTP: cierre, 409 `ACCOUNTING_PERIOD_CLOSED` al postear con el mes cerrado, reapertura, posteo, y un cierre pedido durante un posteo que espera y lo incluye en el balance guardado.

En `guards-migration.sh` el cierre se simula en SQL con el mismo bloqueo que usa el servicio; en `guards-service.sh` cierra el servicio real, adelantando sólo su comprobación de fin de mes. Este último usa AuthGuard con identidades inyectadas, configuración y auditoría simuladas, `supabase_admin` como usuario de base y ts-jest isolatedModules sin comprobar tipos. Falta la pantalla en un navegador y su combinación con el backend anterior.

**Producción, comprobado el 22-12-2026** con una consulta de sólo lectura autorizada: el cuerpo de las dos funciones que se reemplazan coincide con el de la copia (`833e9f62eed6bc3fe1338a8608a722fa` y `aa3808c38a036b98871342048e6109dd`) y el aislamiento por defecto es `read committed`. La huella cubre el cuerpo, no los permisos ni las opciones de la función. Repetir justo antes de migrar si pasa tiempo:

    select proname, md5(prosrc), current_setting('default_transaction_isolation') from pg_proc
     where proname in ('enforce_ledger_entry_draft_batch', 'nx_guard_closed_accounting_period') order by 1;

## Meses anteriores con sólo pedidos TEST (22-12-2026)

Con pagos LIVE y `excludeTestOrders`, un mes que sólo tenía pedidos TEST no salía en la lista de meses, pero sí bloqueaba el cierre del siguiente (`PERIOD_EARLIER_OPEN`), sin salida desde la pantalla. El fallo era anterior a C5. `checks` aplica ahora a los meses anteriores el mismo filtro que `months()`.

En `backend/test/accounting-periods.spec.ts` las dos pruebas del filtro fallaron antes del cambio y pasan después. Con el servicio y un clon sintético desechable: octubre se cierra con septiembre sólo TEST; noviembre sigue bloqueado si octubre, con movimientos reales, está abierto; y septiembre sigue bloqueando si no se excluyen los TEST o si los pagos aún no son LIVE.

Pendientes detectados en la misma revisión: cambiar la zona horaria con meses cerrados dejaba huecos o solapes entre meses (corregido, ver el final), y pasar de pruebas a LIVE puede dejar un saldo inicial distinto del saldo final del mes anterior, sin aviso.

## Suite automática y línea base (22-12-2026)

Jest 30 recoge también `*.spec.cjs`, y el CI del backend no instala el frontend. Por eso `backend/package.json` excluye `test/accounting-close-ui*` de la suite automática; esas pruebas se ejecutan con sus propias configuraciones (`--config test/jest-accounting-ui.config.cjs`). Donde este documento dice «HEAD» como línea base se refiere al commit `c1bf214`, fijado también en `guards-service.sh`.

## Aplicada en producción (22-12-2026)

La migración se aplicó en BovedaNegra con autorización del usuario; allí quedó registrada como `20261222221540 nexovax_accounting_period_guards`, mientras que el archivo local usa `20261222010000`. Es repetible, así que volver a ejecutarla no cambia nada. Antes se comprobó que cuerpo, permisos, opciones, propietario y triggers de las dos funciones originales eran los ensayados. Después, el cuerpo de las tres funciones instaladas coincide con el archivo y los tres triggers están activos. No se hizo ninguna prueba de escritura en producción.

## Zona horaria con meses cerrados

`SettingsService.update` rechaza con 409 `PERIOD_TIME_ZONE_LOCKED` un cambio de zona si algún mes cerrado usa otra distinta. Los demás ajustes del cierre se siguen guardando y siempre se puede volver a la zona de los meses cerrados. La comprobación toma el mismo bloqueo que el cierre, y `close` lee ahora la configuración dentro de ese bloqueo en lugar de la copia en memoria (hasta 30 s).

`backend/test/period-close-time-zone.spec.ts`: las pruebas del rechazo y del bloqueo fallaron antes del cambio y pasan después. Con los servicios reales y un clon sintético desechable: rechazo con un mes cerrado, cambio permitido tras reabrirlo, cierre correcto desde un servidor con la zona antigua en memoria, y cambio pedido durante un cierre que espera y se rechaza.

## Asientos de prueba sin pedido

Con cobros reales, el cierre excluye los pedidos TEST, pero contaba como real todo asiento sin `order_id`. En producción (consulta de solo lectura del 22-12-2026) entraban así las reclasificaciones de reembolsos de prueba de la migración `20261207080000`: US$ 414.52 de más en los débitos de `BANK_CASH` y en los créditos de `PROCESSOR_CLEARING` de diciembre. Los reembolsos originales sí tenían pedido y quedaban fuera, de modo que solo se veía la mitad del movimiento.

`realBatch` (`backend/src/common/live-orders.ts`) busca el origen de un asiento sin pedido en su pago, en `metadata.environment` (depósitos de Stripe) o en la cuenta de cobro del retiro. Lo que no tiene origen que consultar (ajustes de saldo, pagos de impuestos, deudas) sigue contando como real.

`accounting-periods-test-batches.integration.spec.ts` reproduce esos importes en PostgreSQL sintético, dentro de una transacción con ROLLBACK: falla con el código anterior (débitos de banco 660.75 en lugar de 169.23) y pasa con la corrección. Las restricciones de las tablas se retiran dentro de esa transacción para rellenar solo las columnas que lee el informe.

La respuesta del mes incluye además `sales`: los pedidos con dinero cobrado o devuelto en el mes, con lo cancelado separado de lo que sigue vendido. Los pedidos TEST aparecen marcados y nunca suman como venta. Cuenta por fecha del asiento, así que un reembolso posterior sale en el mes en que se hizo. La pantalla sigue funcionando con una API que todavía no envíe `sales`.
