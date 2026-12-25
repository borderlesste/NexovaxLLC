# NEXOVAX — Marketplace multivendedor internacional

Marketplace multivendedor internacional: compradores y vendedores de cualquier país, envíos con transportadoras, impuestos por país de destino, moderación y administración financiera.
Monolito modular según `# Stack tecnológico recomendado par.md`:

| Capa | Tecnología |
|---|---|
| Frontend | Next.js 15 (App Router) · React 19 · TypeScript · Tailwind CSS 4 · Radix UI (estilo shadcn) · Lucide · TanStack Query · React Hook Form/Zod · Recharts · Sonner |
| Backend | NestJS 11 · REST + OpenAPI · `pg` · `jose` (JWT de Supabase vía JWKS) · class-validator · throttler · schedule · nestjs-pino · sharp |
| Datos e identidad | Supabase (PostgreSQL, Auth, Storage, Realtime) |
| Integraciones | Stripe y PayPal (pagos) · Shippo (envíos) · Resend (correo) · Cloudflare Turnstile (anti-bots) · Sentry (errores) |
| Workspace | pnpm workspaces (`frontend`, `backend`) |

## Estructura

```
backend/            API NestJS (src/<módulo>/*.service.ts + *.controller.ts)
  scripts/seed.mjs  Datos de demostración + prueba E2E contra una API local
frontend/           Next.js (app/(shop) tienda · app/vendedor · app/admin)
supabase/migrations Migraciones de la base de datos
scripts/            Utilidades (importación geográfica, comprobaciones E2E y visuales)
scripts/data/       Taxonomía multilingüe (categorías, atributos)
tests/load/         Pruebas de carga con k6
interfaces/         Pantallas de referencia (no versionadas)
.secrets/           Credenciales locales (no versionadas)
```

## Puesta en marcha (desarrollo local)

Requisitos: Node 20+, pnpm 9.

1. **Secretos locales.** Crea la carpeta `.secrets/` (está en `.gitignore`) con un archivo por secreto, una línea cada uno. Los nombres que lee la API están en `backend/src/config.ts`; los mínimos para arrancar son:
   - `supabase_url`, `supabase_publishable_key` y `supabase_secret_key` de **tu propio proyecto de desarrollo** de Supabase.
   - `database_url`, la cadena de conexión de desarrollo.
   - `data_encryption_key`, 32 bytes en base64 (`openssl rand -base64 32`).
   - `seed_password`, la contraseña de las cuentas de demostración que crea el seed.

   Las integraciones (Stripe, PayPal, Shippo, Resend, Turnstile, Sentry) son opcionales en local: sin sus claves, la función correspondiente queda desactivada o usa su modo de prueba. Usa siempre **claves de prueba** en desarrollo. Todos los secretos pueden pasarse también como variables de entorno.
2. **Web.** Copia `frontend/.env.example` a `frontend/.env.local` y complétalo con los datos de tu proyecto de desarrollo.
3. `pnpm install`
4. **API:** `pnpm --filter @rd/backend build && node backend/dist/main.js` (puerto 4000; documentación OpenAPI en http://localhost:4000/api/docs).
5. **Web:** `pnpm --filter @rd/frontend build && pnpm --filter @rd/frontend start` (puerto 3000; `/api/*` se redirige a la API).
6. **Datos de demostración** + prueba de punta a punta: `node backend/scripts/seed.mjs` (idempotente). Ejecútalo solo contra una base de desarrollo.
7. **Verificación visual** en todos los idiomas (Playwright, web en :3000 y API en :4000): `node scripts/ui-check.mjs ui-shots`. Inicia sesión por rol desde la UI, captura cada pantalla y falla si hay errores de consola, excepciones o respuestas 5xx. Requiere `npx playwright install chromium`.

Pruebas del backend: `pnpm --filter @rd/backend test`. Lint del frontend: `pnpm --filter @rd/frontend lint`.

> Nunca subas al repositorio claves, cadenas de conexión, contraseñas ni archivos `.env` reales. El repositorio es público.

## Flujos implementados

- **Comprador:** registro, inicio de sesión y recuperación; catálogo con filtros y búsqueda; producto con variantes; tienda pública (seguir, contactar); favoritos; carrito multivendedor (también sin cuenta); direcciones de cualquier país; checkout con tarifas de envío por tienda, impuesto del país de destino y varios métodos de pago; seguimiento del pedido; opiniones de compra verificada; mensajería; reportes de problemas.
- **Vendedor:** alta de tienda en cualquier país y verificación; dashboard; editor de productos (opciones, variantes con SKU/precio/stock, atributos por categoría, imágenes, SEO, envío) con moderación; inventario con ajustes auditados; pedidos (preparar, comprar etiqueta o registrar guía manual, rastreo); finanzas; métodos de cobro y retiros; equipo.
- **Administración:** dashboard; productos y moderación; pedidos; vendedores; categorías; comisiones y liquidaciones; finanzas; soporte; usuarios y roles; configuración versionada (moneda, idioma, país, comisiones, impuestos, envíos, opciones). Los valores configurables viven en el panel, no en el código.

La lógica financiera se apoya en funciones del dominio en PostgreSQL: instantáneas inmutables de checkout y pedido, reglas comerciales versionadas, asientos de doble partida, liberación de fondos al entregar y liquidaciones con política versionada.

## Internacionalización

- **Idiomas:** el idioma se elige con el selector de la cabecera y se guarda en la cuenta; los correos y los errores de la API usan el idioma de cada usuario. Los textos de la interfaz usan el español como clave (`frontend/src/lib/i18n/`).
- **Moneda:** una moneda del marketplace, configurable en Administración → Configuración. Los pedidos y saldos anteriores conservan su moneda.
- **Impuestos:** tasas por país de destino (y por estado en EE. UU.), editables desde el panel; cada pedido guarda el impuesto aplicado. Las tasas iniciales son de referencia: confírmalas con un asesor fiscal.
- **Direcciones:** cualquier país ISO; estado, ciudad, código postal y teléfono se validan según el país.

## Pagos

- **Stripe:** el checkout usa el *Payment Element* (los datos de la tarjeta nunca pasan por nuestros servidores) con 3-D Secure. La API verifica el pago con Stripe antes de crear el pedido.
- **PayPal:** botones oficiales; la API crea y captura la orden. Se activa al configurar sus credenciales.
- **MonCash (Haití):** el comprador paga en gourdes en la página de MonCash y la API le pregunta a MonCash antes de crear el pedido. Se activa con sus credenciales y desde el panel; las devoluciones se envían a mano y se registran.
- **Transferencia bancaria:** confirmada manualmente por finanzas.
- **Webhooks firmados** de Stripe y PayPal como respaldo: se verifica la firma y la repetición, y la confirmación por API y el webhook pueden llegar en cualquier orden sin duplicar pedidos.
- En desarrollo usa las tarjetas de prueba documentadas por Stripe.

## Envíos

- **Checkout:** cotización por tienda desde el almacén que tiene el stock hasta la dirección del comprador; si la ruta no tiene transportadoras se ofrecen las tarifas configuradas en el panel, y el retiro en tienda cuando aplica.
- **Etiquetas y aduanas:** el vendedor compra la etiqueta del servicio que pagó el cliente o registra una guía manual.
- **Rastreo:** webhook de la transportadora, sondeo periódico de respaldo y actualización manual. Al entregarse se liberan los fondos del vendedor.

## Datos geográficos

- Fuente: [GeoNames](https://www.geonames.org) (CC BY 4.0, atribución en el pie de página).
- Endpoints públicos: `GET /api/geo/countries/:code`, `GET /api/geo/cities`, `GET /api/geo/postal`.
- Reimportar: ver la cabecera de `scripts/geo-import.mjs`.
- País de entrega y disponibilidad por destino: matriz de aceptación en [`docs/NX-GEO-001-aceptacion.md`](docs/NX-GEO-001-aceptacion.md) · `pnpm e2e:geo`.

## Pruebas de carga (k6)

`tests/load/browse.js` simula visitantes navegando la tienda (solo lectura). Detalles y precauciones en [`tests/load/README.md`](tests/load/README.md).

## Seguridad

La configuración de producción (claves, ajustes de Supabase, Cloudflare, hosting y procedimientos operativos) se documenta fuera de este repositorio. Si encuentras una vulnerabilidad, no abras un issue público: escríbenos desde el formulario de soporte de la web.
