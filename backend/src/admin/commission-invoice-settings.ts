/**
 * Monthly commission invoices (Admin → Configuración → Comisiones → Facturas de comisión).
 *
 * - `enabled` + `autoIssueDay`: on that day of each month (time zone of the accounting close) the invoices of
 *   the previous month are issued automatically. The team can always issue them by hand from Admin → Finanzas.
 * - `numberPrefix`: invoices are numbered PREFIX-YYYY-000001, without gaps, per prefix and year.
 * - `includeAdjustmentCharges`: also bill the charges the team made to the store balance in the month.
 * - `taxRate` / `taxLabel`: tax added on top of the commission (0 = none; ask your accountant).
 * - `footerNote`: text printed at the bottom of every invoice (payment terms, legal notes).
 */
export interface CommissionInvoiceSettings {
  enabled: boolean;
  autoIssueDay: number;
  numberPrefix: string;
  includeAdjustmentCharges: boolean;
  taxRate: number;
  taxLabel: string;
  notifySellers: boolean;
  footerNote: string;
}

export const COMMISSION_INVOICE_LIMITS = { autoIssueDay: [1, 28], taxRate: [0, 30], footerNote: 500, taxLabel: 40 } as const;
const PREFIX = /^[A-Z0-9]{2,10}$/;

export const DEFAULT_COMMISSION_INVOICES: CommissionInvoiceSettings = {
  enabled: true,
  autoIssueDay: 5,
  numberPrefix: 'NXC',
  includeAdjustmentCharges: true,
  taxRate: 0,
  taxLabel: '',
  notifySellers: true,
  footerNote: '',
};

export function normalizeCommissionInvoices(v: unknown): CommissionInvoiceSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<CommissionInvoiceSettings>;
  const d = DEFAULT_COMMISSION_INVOICES;
  const L = COMMISSION_INVOICE_LIMITS;
  const day = Number(o.autoIssueDay);
  const rate = Number(o.taxRate);
  const prefix = String(o.numberPrefix ?? '').trim().toUpperCase();
  return {
    enabled: o.enabled === undefined ? d.enabled : o.enabled === true,
    autoIssueDay: o.autoIssueDay != null && Number.isFinite(day) ? Math.min(L.autoIssueDay[1], Math.max(L.autoIssueDay[0], Math.round(day))) : d.autoIssueDay,
    numberPrefix: PREFIX.test(prefix) ? prefix : d.numberPrefix,
    includeAdjustmentCharges: o.includeAdjustmentCharges !== false,
    taxRate: o.taxRate != null && Number.isFinite(rate) ? Math.min(L.taxRate[1], Math.max(L.taxRate[0], Math.round(rate * 100) / 100)) : d.taxRate,
    taxLabel: String(o.taxLabel ?? '').trim().slice(0, L.taxLabel),
    notifySellers: o.notifySellers !== false,
    footerNote: String(o.footerNote ?? '').trim().slice(0, L.footerNote),
  };
}

/** Message for the admin when a value is invalid (null = valid). */
export function invalidCommissionInvoices(v: unknown): string | null {
  if (!v || typeof v !== 'object') return 'Configuración de las facturas de comisión inválida.';
  const o = v as Record<string, unknown>;
  const L = COMMISSION_INVOICE_LIMITS;
  if (o.autoIssueDay != null) {
    const n = Number(o.autoIssueDay);
    if (!Number.isInteger(n) || n < L.autoIssueDay[0] || n > L.autoIssueDay[1]) return `El día de emisión debe estar entre ${L.autoIssueDay[0]} y ${L.autoIssueDay[1]}.`;
  }
  if (o.numberPrefix != null && !PREFIX.test(String(o.numberPrefix).trim().toUpperCase())) return 'El prefijo debe tener de 2 a 10 letras o números, sin espacios.';
  if (o.taxRate != null) {
    const n = Number(o.taxRate);
    if (!Number.isFinite(n) || n < L.taxRate[0] || n > L.taxRate[1]) return `El impuesto debe estar entre ${L.taxRate[0]} y ${L.taxRate[1]} %.`;
    if (n > 0 && !String(o.taxLabel ?? '').trim()) return 'Indica el nombre del impuesto (por ejemplo, Sales tax).';
  }
  return null;
}
