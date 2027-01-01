'use client';
import { Shield } from 'lucide-react';
import { t } from '@/lib/i18n';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';
import { SettingsPage, useSettingsForm } from '@/components/admin/settings/settings-form';

/** Ranges enforced by the API (backend/src/common/security-controls.ts). */
const SECURITY_FIELDS = [
  ['payoutHoldDays', 'Días de retención antes de liberar fondos', 'Días que espera el dinero de un pedido entregado antes de pasar al saldo de la tienda (margen para reclamos).', 1, 90],
  ['onlinePaymentReserveMinutes', 'Minutos de reserva por tarjeta o PayPal', 'Cuánto tiempo queda apartado el inventario mientras el comprador paga. Al terminar, la compra se cierra sola y los productos vuelven a la venta.', 15, 120],
  ['bankTransferReserveHours', 'Horas de reserva por transferencia', 'Cuánto tiempo queda apartado el inventario mientras se espera una transferencia bancaria. Al terminar, la compra se cierra sola: deja margen para que el dinero llegue.', 1, 168],
  ['bankTransferMaxOpenOrders', 'Transferencias abiertas por comprador', 'Máximo de pedidos por transferencia sin confirmar que puede tener una misma cuenta.', 1, 20],
  ['passwordRecoveryPerHour', 'Correos de recuperación por hora', 'Máximo de correos para restablecer la contraseña que recibe una cuenta en una hora.', 1, 10],
  ['emailConfirmationHours', 'Horas de validez del enlace para confirmar el correo', 'Tiempo que tiene una cuenta nueva para abrir el enlace que confirma su correo. Después puede pedir otro al iniciar sesión.', 1, 168],
  ['identityDocRetentionDays', 'Días que se guardan los documentos de identidad', 'Tras aprobar o rechazar una solicitud de «Identidad verificada», sus archivos se borran pasado este plazo. El registro de la decisión se conserva.', 7, 180],
  ['couponFailedAttemptsPerHour', 'Cupones inexistentes por hora', 'Códigos de cupón que no existen que puede probar un comprador en una hora. Al superarlo, los cupones se rechazan durante una hora (evita adivinar códigos).', 3, 50],
  ['offerProductCooldownDays', 'Ofertas: días entre campañas del mismo producto', 'Cada tienda elige qué producto ofrece; esto solo fija cuántos días deben pasar para volver a enviar una oferta del mismo producto.', 1, 90],
  ['offerPerStoreDays', 'Ofertas: días sin repetir tienda por comprador', 'Un comprador que recibió una oferta de una tienda no recibe otra de esa misma tienda durante estos días.', 1, 90],
  ['offerMaxPerBuyerWeek', 'Ofertas: máximo por comprador en 7 días', 'Total de ofertas (de todas las tiendas) que puede recibir un comprador en 7 días.', 1, 20],
  ['offerMaxRecipients', 'Ofertas: máximo de destinatarios por campaña', 'Número máximo de compradores que alcanza una sola campaña.', 100, 50000],
  ['chatReportsPerDay', 'Chat: reportes por cuenta al día', 'Mensajes que una misma cuenta puede reportar en un día (evita reportes masivos).', 5, 100],
  ['chatReportsToAutoHide', 'Chat: reportes para ocultar un mensaje', 'Cuando este número de personas distintas reporta un mensaje, se oculta hasta que un moderador lo revise.', 2, 20],
  ['chatRestrictionDays', 'Chat: días de restricción por defecto', 'Días que una cuenta no puede enviar mensajes cuando un moderador la restringe (se puede cambiar en cada caso).', 1, 365],
  ['sellerSavedRepliesMax', 'Chat: respuestas guardadas por tienda', 'Máximo de respuestas guardadas que puede tener cada tienda para contestar más rápido.', 5, 200],
  ['autoReplyIntervalHours', 'Chat: horas entre respuestas automáticas', 'Una misma conversación recibe la respuesta automática de la tienda como máximo una vez en este número de horas.', 1, 72],
  ['supportRatingDays', 'Soporte: días para calificar la atención', 'Días, desde que un reporte se resuelve, en los que el cliente puede calificar la atención recibida.', 1, 90],
  ['emailLogRetentionDays', 'Datos: días que se guarda el registro de correos', 'Pasado este plazo se borra el registro de cada correo enviado (destinatario y asunto). Indícalo también en la política de privacidad.', 90, 1825],
  ['webhookPayloadRetentionDays', 'Datos: días que se guarda el detalle de los webhooks', 'Pasado este plazo se borra el contenido que enviaron Stripe, PayPal o Shippo (puede incluir nombres y direcciones). El registro del evento se conserva.', 30, 365],
  ['readNotificationRetentionDays', 'Datos: días que se guardan las notificaciones leídas', 'Las notificaciones leídas o descartadas se borran pasado este plazo. Las no leídas se conservan.', 30, 1825],
  ['processorFeeBatchSize', 'Comisiones Stripe/PayPal: cobros por conciliación', 'Cuántos cobros se consultan en Stripe o PayPal cada 30 minutos para registrar su comisión.', 5, 200],
  ['processorFeeRetryMinutes', 'Comisiones Stripe/PayPal: minutos antes de reintentar', 'Si el procesador aún no liquidó un cobro o la consulta falló, se vuelve a consultar pasado este tiempo (se duplica en cada intento, como máximo un día).', 15, 1440],
  ['processorFeeMaxAttempts', 'Comisiones Stripe/PayPal: intentos antes de revisión manual', 'Tras este número de consultas sin éxito, el cobro pasa a revisión manual en Finanzas.', 3, 50],
  ['processorPayoutLookbackDays', 'Depósitos de Stripe: días hacia atrás', 'Cada hora se registran en contabilidad los depósitos de Stripe a tu banco (y los devueltos) de estos últimos días.', 7, 90],
] as const;

function Security() {
  const { s, set } = useSettingsForm();
  return (
    <Card>
      <CardHeader icon={<Shield />} title={t('Controles de seguridad')} subtitle={t('Límites contra fraude y abuso. Se aplican al guardar.')} />
      <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
        {SECURITY_FIELDS.map(([key, label, hint, min, max]) => (
          <Field key={key} label={t(label)} required hint={`${t(hint)} ${t('Entre {a} y {b}.', { a: min, b: max })}`}>
            <Input inputMode="numeric" value={String(s['security.controls']?.[key] ?? '')}
              onChange={(e) => set('security.controls', { ...(s['security.controls'] ?? {}), [key]: Number(e.target.value.replace(/[^\d]/g, '')) || '' })} />
          </Field>
        ))}
      </div>
    </Card>
  );
}

export default function SecurityPage() {
  return <SettingsPage title={t('Seguridad')}><Security /></SettingsPage>;
}
