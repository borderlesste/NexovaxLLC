/**
 * Texts of the production readiness checks (backend/src/admin/live-readiness.service.ts), in Spanish;
 * shown through t() with the check's params ({provider}, {environment}, {currency}, {methods}, {mode}).
 */
export const READINESS_AREA: Record<string, string> = {
  PAYMENTS: 'Cobros',
  PAYOUTS: 'Retiros',
  COMMISSIONS: 'Comisiones',
  SHIPPING: 'Envíos',
  EMAIL: 'Correos',
  SECURITY: 'Seguridad',
  OPERATIONS: 'Operación',
};

const MIGRATION = 'Requiere una migración en la base de datos.';

export const READINESS_CHECK: Record<string, { title: string; ok: string; fail: string; fix: string }> = {
  PAYMENT_METHODS: { title: 'Métodos de pago disponibles', ok: 'Se ofrecen: {methods}.', fail: 'El checkout no ofrece ningún método de pago.', fix: 'Configura las claves reales de Stripe o PayPal en las variables del servidor, o activa la transferencia bancaria en Configuración.' },
  STRIPE_MODE: { title: 'Stripe en modo real', ok: 'La clave de Stripe es real.', fail: 'La clave de Stripe es de prueba mientras se cobra dinero real: no se ofrecen tarjetas.', fix: 'Cambia las claves de Stripe por las reales en las variables del servidor.' },
  PAYPAL_MODE: { title: 'PayPal en modo real', ok: 'PayPal está en modo real.', fail: 'PayPal tiene credenciales de prueba y el sitio cobra dinero real, así que está apagado: los compradores no lo ven y no se cobra nada con él.', fix: 'Para ofrecerlo, pon las credenciales live de PayPal y el modo live en las variables del servidor. Si no lo vas a usar, borra sus credenciales.' },
  PAYMENT_PROVIDER_CONFIG: { title: 'Configuración de cobro {provider} ({environment})', ok: 'Activa.', fail: 'Falta la configuración activa de {provider} para {environment}: el checkout falla con ese método.', fix: MIGRATION },
  PAYMENT_PLATFORM_ACCOUNT: { title: 'Cuenta de la plataforma {provider} ({environment})', ok: 'Activa.', fail: 'Falta la cuenta de la plataforma de {provider} para {environment}: el checkout falla con ese método.', fix: MIGRATION },
  STRIPE_WEBHOOK: { title: 'Webhook de Stripe', ok: 'Configurado.', fail: 'Falta el secreto del webhook de Stripe: los pagos con tarjeta no se confirman solos.', fix: 'Agrega el secreto del webhook (Stripe → Developers → Webhooks) en las variables del servidor.' },
  PAYPAL_WEBHOOK: { title: 'Webhook de PayPal', ok: 'Configurado.', fail: 'Falta el ID del webhook de PayPal: las disputas y los reembolsos hechos en PayPal no llegan solos.', fix: 'Agrega el ID del webhook de PayPal en las variables del servidor.' },
  MONCASH_MODE: { title: 'MonCash en modo real', ok: 'MonCash está en modo real.', fail: 'MonCash tiene claves de prueba y el sitio cobra dinero real: los compradores verían un pago que no cobra nada.', fix: 'Pon las claves reales de MonCash y su modo real en las variables del servidor, o apágalo en Configuración → Pagos.' },
  MONCASH_RATE: { title: 'Tasa del gourde para MonCash', ok: 'Hay una tasa vigente.', fail: 'No hay una tasa vigente del gourde (HTG): MonCash sale como no disponible en la compra.', fix: 'Actualiza las tasas en Configuración → Monedas y revisa que HTG esté en la lista.' },
  PAYOUT_PROVIDER_CONFIG: { title: 'Retiros a vendedores {provider} ({environment})', ok: 'Activo.', fail: 'Falta la configuración de retiros para {environment}: ninguna tienda puede solicitar retiros.', fix: MIGRATION },
  PAYOUT_POLICY: { title: 'Política de retiros en {currency}', ok: 'Activa.', fail: 'No hay política de retiros en {currency}: las tiendas no pueden retirar en esa moneda.', fix: 'Guarda la moneda en Configuración → General para crearla.' },
  ENCRYPTION_KEY: { title: 'Clave de cifrado de datos', ok: 'Configurada.', fail: 'Falta la clave de cifrado: no se pueden guardar ni leer métodos de cobro ni datos fiscales.', fix: 'Agrega la clave de cifrado de siempre en las variables del servidor. Si cambia, los datos cifrados no se pueden leer.' },
  COMMISSION_RULE: { title: 'Comisión de la plataforma', ok: 'Hay una comisión general activa.', fail: 'No hay comisión general activa: las ventas no calculan comisión.', fix: 'Guarda la comisión en Configuración → Comisiones.' },
  SHIPPO_KEY: { title: 'Etiquetas de envío (Shippo)', ok: 'Configurado.', fail: 'Shippo no está configurado: las tiendas no pueden comprar etiquetas.', fix: 'Agrega la clave de Shippo en las variables del servidor.' },
  SHIPPO_MODE: { title: 'Shippo en modo real', ok: 'La clave de Shippo es real.', fail: 'La clave de Shippo es de prueba mientras se cobra dinero real: las etiquetas no sirven para enviar.', fix: 'Cambia la clave de Shippo por la real (shippo_live_…) en las variables del servidor.' },
  SHIPPO_WEBHOOK: { title: 'Seguimiento de envíos', ok: 'Configurado.', fail: 'Falta el token del webhook de Shippo: el seguimiento de los paquetes no se actualiza solo.', fix: 'Agrega el token del webhook de Shippo en las variables del servidor.' },
  EMAIL_PROVIDER: { title: 'Correos (Resend)', ok: 'Configurado.', fail: 'Falta la clave de Resend: no salen correos de pedidos, pagos ni cuentas.', fix: 'Agrega la clave de Resend en las variables del servidor.' },
  SENTRY: { title: 'Monitoreo de errores (Sentry)', ok: 'Configurado.', fail: 'Sentry no está configurado: los errores del servidor no se reportan.', fix: 'Agrega el DSN de Sentry en las variables del servidor.' },
  TURNSTILE: { title: 'Protección contra bots (Turnstile)', ok: 'Configurado.', fail: 'Turnstile no está configurado: los formularios no se protegen contra bots.', fix: 'Agrega las dos claves de Turnstile en las variables del servidor.' },
  SCHEDULED_JOBS: { title: 'Tareas programadas', ok: 'Activas en este servidor.', fail: 'Las tareas programadas están desactivadas en este servidor (liberación de fondos, recordatorios, facturas).', fix: 'Actívalas en las variables del servidor, salvo que otro servidor las ejecute.' },
};

export const PAYMENT_METHOD_LABEL: Record<string, string> = { CARD: 'Tarjeta', PAYPAL: 'PayPal', BANK_TRANSFER: 'Transferencia bancaria', MONCASH: 'MonCash' };
export const ENVIRONMENT_LABEL: Record<string, string> = { LIVE: 'modo real', TEST: 'modo de prueba' };
