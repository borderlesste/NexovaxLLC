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

> Las sugerencias legales son técnicas, no asesoría jurídica: confirma los textos y las obligaciones de cada país con un abogado.
