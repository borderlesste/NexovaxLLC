# Auditoría 2026-12-02: correcciones y sugerencias

## Corregido en esta revisión

| Área | Problema | Corrección |
|---|---|---|
| Cupones (lógica) | Los cupones de monto fijo, de descuento máximo y de compra mínima guardaban la moneda en que se crearon, pero al aplicarlos no se comparaba con la moneda actual. Si el administrador cambiaba USD → EUR, un cupón de «10 USD» descontaba 10 EUR. | `CouponsService.evaluate` rechaza el cupón con «El cupón no es válido en la moneda actual del marketplace.». Al guardarlo de nuevo, la tienda lo publica en la moneda vigente. |
| Cupones (optimización) | Al editar un cupón se comparaban las condiciones con `JSON.stringify`, pero `jsonb` devuelve las claves en otro orden. Por eso cada guardado publicaba una versión nueva de la regla aunque nada hubiera cambiado. | La comparación ordena las claves e incluye la moneda. |
| Carrito (i18n) | «Este producto ya no está disponible» / «Solo quedan N unidades» llegaban en español desde la API y se mostraban sin traducir en inglés, francés y criollo haitiano. | La página del carrito arma el aviso con `t()` a partir de `purchasable` y `stock`, y los diccionarios tienen las traducciones. |
| Tareas programadas | 13 tareas repetían el mismo bloque. Ninguna impedía que una ejecución lenta se solapara con la siguiente, ni con otra instancia de la API (sondeo de rastreo, recomendaciones, liberación de fondos…). | `JobsService.run()` centraliza `DISABLE_JOBS`, el registro de errores y un bloqueo doble: en memoria para esta instancia y con `nx_purchase_claims` para varias instancias, con caducidad si el proceso muere. |
| Legal: acceso y portabilidad | No había forma de que una persona obtuviera una copia de sus datos (GDPR arts. 15 y 20, CCPA «right to know», leyes similares). | `GET /api/me/data-export` (sesión verificada al momento, 3 por minuto, `no-store`) y la tarjeta «Descargar mis datos» en Cuenta → Seguridad. Devuelve un JSON con perfil, direcciones, pedidos, opiniones, favoritos, tiendas seguidas, políticas aceptadas, reportes, mensajes enviados, notificaciones y solicitudes de eliminación, sin hashes, cifrados ni tokens. |
| Legal: edad | El registro no pedía declarar la mayoría de edad. | La casilla del registro dice ahora «…y declaro que soy mayor de edad». La aceptación guarda `ageDeclared: true` como evidencia. |
| Hardcodeado | Las páginas legales mostraban «Identificación fiscal (EIN)», una etiqueta solo de EE. UU., en un marketplace internacional. La página de políticas tenía su propio mapa de idiomas (`es-US`), distinto del común (`es-419`). | La etiqueta ahora es «Identificación fiscal» (el ejemplo del panel dice «EIN, NIF, RFC, RNC…»), y la página usa `intlLocale()`. |

Pruebas nuevas: `backend/test/coupon-currency-and-jobs.spec.ts` (10 casos). Estado: typecheck del backend y del frontend sin errores, y 255 pruebas del backend en verde (la suite de Postgres sigue omitida sin base de datos).

## Sugerencias para la próxima implementación

### Prioridad alta

1. **Datos del vendedor visibles al comprador (DSA art. 30-31 en la UE y normas de consumo).** La página pública de la tienda no muestra la razón social, la dirección ni el contacto del comerciante. Agregar una sección «Información del vendedor» con los datos que el vendedor profesional acepte publicar (las personas físicas pueden mostrar solo país y correo de contacto).
2. **ESLint del frontend.** `next lint` no tiene configuración: pide crearla de forma interactiva y CI no lo ejecuta. Migrar a la CLI de ESLint (`npx @next/codemod@canary next-lint-to-eslint-cli .`) y agregar el paso «Lint» a `.github/workflows/ci.yml`.
3. **Contador de límites de frecuencia compartido.** El README ya lo advierte: con más de una instancia en Render, los límites viven en memoria de cada proceso. Mover el almacenamiento del throttler a Redis o a Postgres antes de escalar horizontalmente.
4. **Monedas sin decimales o con tres decimales (JPY, CLP, KWD…).** `toStripeAmount` trunca los céntimos en monedas sin decimales, PayPal exige montos enteros en JPY/HUF/TWD y el formato de los correos solo trata CLP como caso especial. Antes de permitir esas monedas en Administración → Configuración, modelar la precisión por moneda de punta a punta, o bloquearlas en el selector.
5. **Avisos del carrito en la API.** La API sigue enviando `issue` en español por compatibilidad. Cambiarlo por un código (`UNAVAILABLE`, `LOW_STOCK` + `stock`) y quitar el texto cuando ya no lo use ningún cliente.

### Prioridad media

6. **Exportación de datos asíncrona.** Hoy es síncrona y limitada a 5 000 filas por sección. Si aparecen cuentas grandes (vendedores con miles de pedidos), generarla en segundo plano, guardarla en Storage privado y enviar un enlace de un solo uso por correo. Registrar también cada exportación en la auditoría.
7. **Retención de datos documentada y automatizada.** Ya se purgan los eventos de analítica (90 días) y los documentos de identidad. Faltan plazos para `email_deliveries`, `integration_webhook_receipts`, notificaciones leídas y reportes cerrados. Definirlos en la política de privacidad y agregar una tarea en `JobsService`.
8. **Gestión de consentimiento más granular.** El banner solo distingue «necesarias» y «analítica». Si se agregan píxeles de publicidad (Meta, TikTok), hace falta una tercera categoría «publicidad», denegada por defecto, y el registro de la prueba de consentimiento.
9. **Comisiones de Stripe y PayPal en el libro mayor.** El README indica que no se registran como gasto. Registrarlas a partir del `balance_transaction` (Stripe) y de `seller_receivable_breakdown` (PayPal) da márgenes reales en los dashboards.
10. **Consultas N+1 en el panel.** `PoliciesService.adminList` hace dos consultas por política, y `CouponsService.evaluate` una por código. Son pocas filas, pero conviene unirlas en una sola consulta con `json_agg` cuando crezcan.

### Prioridad baja / mejoras de producto

11. **Pago contra entrega** (aparece como «No disponible en esta versión»): definir el flujo de conciliación con la transportadora antes de activarlo.
12. **Accesibilidad (WCAG 2.2 AA):** auditar con axe/Playwright el checkout, el registro y el editor de productos. Las obligaciones de accesibilidad en la UE (European Accessibility Act) rigen desde junio de 2025.
13. **Política de privacidad:** revisar que el texto publicado en Administración → Políticas legales mencione la nueva descarga de datos, la declaración de mayoría de edad y los encargados del tratamiento (Supabase, Stripe, PayPal, Shippo, Resend, Cloudflare, Vercel, Sentry, Google Analytics).
14. **Pruebas E2E de pago en CI** con las claves de prueba de Stripe y PayPal, en un proyecto Supabase de staging separado (sin tocar la base de producción, que se limpió de datos de prueba el 2026-11-14).

## Segunda parte: trabajo sobre las sugerencias

| # | Estado | Qué se hizo | Qué falta |
|---|---|---|---|
| 1 | Hecho | La tienda muestra «Información del vendedor» (pestaña «Acerca de», enlazada desde «Sobre la tienda»). Un vendedor profesional ve su nombre legal, el tipo de entidad y el país de registro. Un particular (`INDIVIDUAL`, o el código antiguo `PERSONA_FISICA`) solo muestra que es particular y su país, nunca su nombre, con un aviso de que algunos derechos del consumidor no aplican entre particulares. | El registro no pide dirección comercial ni número de registro mercantil, y el DSA (art. 30) exige recogerlos de los vendedores profesionales y verificarlos. |
| 2 | Hecho | `frontend/eslint.config.mjs` (reglas de Next: core web vitals, hooks, jsx-a11y y TypeScript), `pnpm lint` = `eslint .` y paso «Lint» en CI. Corregidos imports sin usar, dependencias de hooks y directivas sobrantes: 0 errores y 0 avisos. `next build` ya no repite el lint. | `no-explicit-any` está desactivado (≈500 usos, ver deuda técnica). |
| 3 | Hecho, opcional | `RATE_LIMIT_STORE=postgres` guarda los contadores en `nx_rate_limits`, una tabla `unlogged` con ventana fija y una sola consulta por petición. Si Postgres falla, la instancia vuelve a contar en memoria en lugar de rechazar peticiones. Sin la variable, todo sigue igual. | Activar `RATE_LIMIT_STORE=postgres` en Render antes de usar más de una instancia (la migración ya está aplicada). |
| 4 | Hecho en parte | Ya no se puede elegir CLP (sin decimales) como moneda del marketplace. El checkout no ofrece PayPal en monedas que PayPal no acepta (DOP, COP, PEN, ARS), y el servidor también lo bloquea. Stripe rechaza un monto con céntimos en una moneda sin decimales, en vez de truncarlo. Una sola lista de monedas sin decimales para cobrar y para mostrar. | Si se quieren CLP o JPY, falta modelar la precisión por moneda en precios, impuestos y descuentos. |
| 5 | Hecho | La línea del carrito trae `issueCode` (`UNAVAILABLE` / `LOW_STOCK` + `stock`), y la web lo usa. | Quitar el texto `issue` (marcado como obsoleto) cuando ningún cliente lo lea. |
| 6 | Hecho en parte | Cada descarga queda en la auditoría (`PRIVACY.DATA_EXPORT.GENERATED`, con el número de filas por sección y sin los datos). | Sigue siendo síncrona, lo cual basta con los volúmenes actuales. |
| 7 | Hecho | Nueva función `nx_apply_data_retention`. Una tarea diaria a las 4 a. m. borra el registro de correos de más de 365 días, vacía el contenido de los webhooks procesados de más de 90 días (el registro del evento se conserva) y borra las notificaciones leídas de más de 365 días. Los plazos se cambian en Admin → Configuración → Seguridad. Hoy no hay datos tan antiguos: los más viejos son del 2026-11-14. | Poner los plazos en la política de privacidad (la migración ya está aplicada; la tarea empieza a correr con el próximo despliegue de la API). |
| 8 | No hace falta aún | No hay píxeles de publicidad, solo GA4, y GA4 ya niega `ad_storage`, `ad_user_data` y `ad_personalization`. | Agregar la categoría «Publicidad» cuando se instale un píxel. |
| 9 | Pendiente | — | Necesita probar contra Stripe y PayPal en modo de pruebas para validar los asientos contables. |
| 10 | Hecho | Políticas legales del panel: 3 consultas en total (antes, 1 + 2 por política). Cupones: una sola consulta para todos los códigos escritos. | — |
| 11 | Pendiente | — | Es una decisión de producto. |
| 12 | Parcial | ESLint ya aplica las reglas de accesibilidad jsx-a11y de Next. | Auditoría con axe en el navegador (checkout, registro, editor de productos). |
| 13 | Pendiente (texto) | Abajo hay un texto propuesto. | Publicarlo desde Admin → Políticas legales. |
| 14 | Pendiente | — | Necesita un proyecto Supabase de staging, y depende de la deuda n.º 1 (esquema base fuera del repositorio). |

Pruebas nuevas: `backend/test/audit-followups-2026-12-02.spec.ts` (17 casos). Estado: 272 pruebas del backend en verde, typecheck del backend y del frontend sin errores, lint del frontend sin errores ni avisos. No se corrió `next build` ni se probó en el navegador.

### Migraciones (aplicadas en Supabase el 2026-12-02)

1. `20261202100000_nexovax_shared_rate_limits.sql`: tabla `nx_rate_limits`. Solo se usa con `RATE_LIMIT_STORE=postgres`.
2. `20261202110000_nexovax_data_retention.sql`: función `nx_apply_data_retention`.

Quedaron registradas en el historial de migraciones de Supabase. Solo la API (`nexovax_api_runtime` / `rd_api_runtime`) puede usar la tabla y la función; `anon`, `authenticated` y `service_role` no. Se probaron con el usuario de la API dentro de una transacción deshecha: el contador sube de 1 a 2, y la retención hoy no afectaría ninguna fila.

### Texto propuesto para la política de privacidad (sugerencia 13)

> **Tus derechos y cómo ejercerlos.** Desde «Mi cuenta → Seguridad» puedes descargar una copia de tus datos (perfil, direcciones, pedidos, opiniones, mensajes, notificaciones y políticas aceptadas) en un archivo JSON, y solicitar la eliminación de tu cuenta. Registramos cada descarga en nuestro registro de auditoría.
>
> **Edad mínima.** Para crear una cuenta debes declarar que eres mayor de edad según la ley de tu país.
>
> **Cuánto tiempo guardamos los datos.** El registro de correos enviados, 365 días. El contenido que nos envían los procesadores de pago y envío, 90 días (conservamos el registro del evento). Las notificaciones leídas, 365 días. Los documentos de identidad de vendedores, 30 días tras la decisión. Los eventos de analítica, 90 días. Los pedidos y los datos contables, el plazo que exija la ley fiscal.
>
> **Encargados del tratamiento.** Supabase (base de datos y archivos), Stripe y PayPal (pagos), Shippo (envíos), Resend (correo), Cloudflare (protección contra bots), Vercel y Render (alojamiento), Sentry (errores) y Google Analytics (analítica, solo si aceptas las cookies).

Ajusta los plazos si los cambias en Admin → Configuración → Seguridad. Comprueba también que la lista de encargados coincide con los contratos vigentes.

## Deuda técnica (medida el 2026-12-02)

| Indicador | Valor |
|---|---|
| Código | Backend: 27,8 mil líneas. Frontend: 22,3 mil (sin diccionarios). Pruebas del backend: 3,4 mil (36 archivos, 281 casos, 9 omitidos sin base de datos). |
| Pruebas del frontend | Ninguna automatizada. Los scripts E2E/ui-check no corren en CI. |
| Tipado laxo (`any`) | 405 en el backend, 519 en el frontend. |
| TODO / FIXME | 0. |
| Lint | Frontend: 0 errores (nuevo). El backend no tiene lint configurado. |
| Archivos más grandes | `admin.service.ts` 1568 líneas, `seller.service.ts` 1563, `mail.service.ts` 1282, `checkout.service.ts` 1155. |
| Vulnerabilidades (`pnpm audit --prod`) | 10 (4 altas, 6 moderadas), todas transitivas: postcss en la copia interna de Next, playwright (dependencia opcional de Next), minimatch/glob/terser en los plugins de Sentry, y zod 3 en el frontend. Casi todas afectan solo a la compilación. |
| Versiones mayores atrasadas | Next 15 → 16, NestJS 11 → 12, TypeScript 5.7 → 7, `stripe` 17 → 23, `@stripe/stripe-js` 5 → 10, zod 3 → 4, ESLint 9 (obsoleto) → 10, recharts 2 → 3. |

Prioridades:

1. **Esquema base de la base de datos fuera del repositorio.** Solo están las migraciones desde 2026-11-13; las anteriores viven en el proyecto Supabase. No se puede recrear la base ni montar un staging (bloquea la sugerencia 14). Guardar un `supabase db dump --schema-only` en el repositorio.
2. **Modelo de cobro.** Stripe y PayPal cobran a la cuenta de la plataforma, sin Stripe Connect, y los retiros a vendedores se aprueban a mano. Confirmar con Stripe y PayPal que la cuenta admite cobrar ventas de terceros (marketplace), y evaluar Connect.
3. **Dependencias.** Subir Sentry a 11.23 y Next al último 15.5.x (quita la mayoría de las alertas sin cambios de API). Planificar aparte las versiones mayores: Next 16, NestJS 12, Stripe SDK y zod 4.
4. **Frontend sin pruebas.** Empezar por pruebas de componentes del carrito y el checkout, y llevar el ui-check a CI contra staging.
5. **Tipado laxo.** Tipar primero las respuestas de la API que usa el checkout. `packages/contracts` existe pero está vacío: usarlo para los tipos compartidos o borrarlo.
6. **Servicios grandes.** Dividir `admin.service.ts` y `seller.service.ts` por área (finanzas, catálogo, configuración).
7. **Constantes duplicadas.** Los símbolos de moneda y la lista de monedas sin decimales están tanto en la API como en la web; otro caso para `packages/contracts`.

> Las sugerencias legales son técnicas, no asesoría jurídica: confirma los textos y las obligaciones de cada país con un abogado.
