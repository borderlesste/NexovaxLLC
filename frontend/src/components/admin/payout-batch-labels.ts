import { t } from '@/lib/i18n';

export const BATCH_STATUS: Record<string, [string, 'green' | 'amber' | 'red' | 'blue' | 'violet' | 'gray']> = {
  OPEN: ['Abierto', 'amber'],
  SENT: ['Enviado al banco', 'blue'],
  COMPLETED: ['Completado', 'green'],
  CANCELLED: ['Cancelado', 'gray'],
};
export const ITEM_STATUS: Record<string, [string, 'green' | 'amber' | 'red' | 'blue' | 'violet' | 'gray']> = {
  INCLUDED: ['En el lote', 'blue'],
  PAID: ['Pagado', 'green'],
  FAILED: ['Rechazado', 'red'],
  REMOVED: ['Quitado', 'gray'],
};
export const SKIP_REASON: Record<string, string> = {
  NO_ACCOUNT: 'Sin método de cobro',
  ACCOUNT_NOT_ACTIVE: 'Método de cobro inactivo',
  ACCOUNT_NOT_VERIFIED: 'Método de cobro sin verificar',
  PENDING_APPROVAL: 'Falta aprobarlo',
};
export const METHOD: Record<string, string> = { BANK_ACCOUNT: 'Cuenta bancaria', PAYPAL: 'PayPal' };
export const methodLabel = (m: string) => (METHOD[m] ? t(METHOD[m]) : m);
