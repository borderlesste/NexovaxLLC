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
  FILE_SETUP_MISSING: 'Faltan los datos bancarios de tu empresa',
  NO_FILE_FORMAT: 'No hay formato de archivo para esta cuenta',
  STORE_DISPUTE: 'La tienda tiene una disputa abierta',
};
export const METHOD: Record<string, string> = { BANK_ACCOUNT: 'Cuenta bancaria', PAYPAL: 'PayPal', MONCASH: 'MonCash', NATCASH: 'NatCash' };
export const methodLabel = (m: string) => (METHOD[m] ? t(METHOD[m]) : m);

/** Bank file formats (backend/src/admin/payout-files.ts). */
export const FILE_FORMAT: Record<string, string> = {
  NACHA: 'NACHA (ACH, cuentas de EE. UU.)',
  PAIN001: 'ISO 20022 pain.001 (transferencias internacionales)',
  CSV: 'CSV (plantilla del banco)',
  NONE: 'Ninguno: dejar fuera',
};
export const FILE_FORMAT_SHORT: Record<string, string> = { NACHA: 'NACHA', PAIN001: 'ISO 20022 pain.001', CSV: 'CSV', NONE: 'Sin formato' };

/** Why a payout cannot go into a bank file. */
export const EXCLUDED_REASON: Record<string, string> = {
  DETAILS_UNREADABLE: 'No se pudieron leer los datos cifrados de la cuenta',
  COUNTRY_NO_FORMAT: 'No hay formato de archivo para cuentas de este país',
  NON_BANK_NO_FORMAT: 'No hay archivo para PayPal, Zelle ni billeteras',
  CURRENCY_NOT_USD: 'NACHA solo paga en dólares (USD)',
  HOLDER_MISSING: 'Falta el nombre del titular',
  ROUTING_INVALID: 'Número de ruta (ABA) inválido',
  ACCOUNT_INVALID: 'Número de cuenta inválido',
  IBAN_INVALID: 'IBAN inválido (dígitos de control)',
  IBAN_REQUIRED: 'Este país usa IBAN y la cuenta no lo tiene',
  IBAN_COUNTRY_MISMATCH: 'El IBAN es de otro país que la cuenta',
  BIC_MISSING: 'Falta el código SWIFT/BIC del banco',
  BIC_INVALID: 'Código SWIFT/BIC inválido',
  BIC_COUNTRY_MISMATCH: 'El SWIFT/BIC es de otro país que la cuenta',
  DESTINATION_MISSING: 'Falta el correo o teléfono de destino',
  DESTINATION_INVALID: 'El correo o teléfono de destino no es válido',
  HOLDER_NOT_LATIN: 'El nombre del titular no tiene letras que acepte este formato (pide la versión en letras latinas)',
  NACHA_COUNTRY_NOT_US: 'NACHA solo paga cuentas de EE. UU.',
  TEXT_FORMULA: 'Un dato empieza por = + - @ y una hoja de cálculo lo leería como fórmula: corrígelo',
  PAYOUT_NOT_APPROVED: 'El retiro ya no está aprobado',
  STORE_DISPUTE: 'La tienda tiene una disputa abierta',
  ACCOUNT_NOT_ACTIVE: 'Método de cobro inactivo',
  ACCOUNT_NOT_VERIFIED: 'Método de cobro sin verificar',
};

/** State of a file issued for the bank. */
export const EXPORT_FILE_STATUS: Record<string, [string, 'green' | 'amber' | 'red' | 'blue' | 'violet' | 'gray']> = {
  PENDING: ['Por subir al banco', 'amber'],
  SUBMITTED: ['Subido al banco', 'blue'],
  VOIDED: ['Anulado', 'gray'],
};

/** Originator fields missing for a format. */
export const SETUP_FIELD: Record<string, string> = {
  immediateDestination: 'Ruta del banco destino',
  immediateDestinationName: 'Nombre del banco destino',
  immediateOrigin: 'Origen inmediato',
  immediateOriginName: 'Nombre del ordenante',
  odfiRouting: 'Ruta del banco ordenante',
  companyName: 'Nombre de la empresa',
  companyId: 'Company ID',
  initiatingPartyName: 'Nombre de quien inicia',
  debtorName: 'Titular de la cuenta ordenante',
  debtorAccount: 'IBAN o número de la cuenta ordenante',
  debtorBic: 'BIC del banco ordenante',
  debtorIban: 'IBAN válido de la cuenta ordenante',
  sepaCurrency: 'SEPA solo paga en euros (EUR)',
  sepaChargeBearer: 'SEPA usa comisiones «Según el servicio (SLEV)»',
};

/** Data a CSV column can take. */
export const CSV_FIELD: Record<string, string> = {
  reference: 'Referencia (lote/retiro)', payout: 'Número de retiro', batch: 'Número de lote', store: 'Tienda', method: 'Método',
  holder_name: 'Titular', email: 'Correo', phone: 'Teléfono', bank_name: 'Banco', routing: 'Ruta ABA', bic: 'SWIFT/BIC',
  routing_or_swift: 'Ruta o SWIFT (como lo escribió la tienda)', account_number: 'Número de cuenta', iban: 'IBAN', account_type: 'Tipo de cuenta',
  document_id: 'Documento del titular', country: 'País de la cuenta', amount: 'Monto (123.45)', amount_cents: 'Monto en centavos', currency: 'Moneda',
  memo: 'Concepto', execution_date: 'Fecha de ejecución',
};
