/**
 * Bank files for batch payouts (Admin → Finanzas → Pagos por lote → Descargar archivos).
 *
 * A batch is split into one file per country of the payee's bank account, in the format the admin chose for
 * that country (Admin → Pagos por lote → Archivos para el banco):
 * - NACHA (ACH, US accounts in USD only): fixed 94-character records, credits only (service class 220).
 * - ISO 20022 pain.001 (credit transfer XML, international / wires / SEPA), version 001.001.03 or 001.001.09.
 * - CSV with the columns the admin defines (for banks that take their own template, PayPal Payouts, Zelle…).
 * PayPal, Zelle and wallets are not bank accounts: they go to one CSV for the whole batch (nonBankFormat).
 *
 * Every payout is checked before it goes into a file (ABA routing checksum, account number, IBAN checksum,
 * BIC format and country, holder name as it will be written, currency, destination e-mail / phone). A payout
 * that does not pass is left out with its reason, so the team fixes its data or takes it out of the batch; the
 * files are only issued when every payout of the batch fits in one.
 *
 * Nothing here touches the database: the service passes the decrypted rows, keeps them in memory only and
 * stores the built files (encrypted, with their SHA-256) as an immutable export (payout-batches.service.ts).
 * Identifiers that must be unique at the bank (NACHA file id modifier, pain.001 MsgId) are assigned by the
 * service and passed in, so the same export always has the same bytes.
 */

export const FILE_FORMATS = ['NACHA', 'PAIN001', 'CSV'] as const;
export type FileFormat = (typeof FILE_FORMATS)[number];
export type CountryFormat = FileFormat | 'NONE';

/** Fields a CSV column can take (Admin → … → Plantilla CSV). */
export const CSV_FIELDS = [
  'reference', 'payout', 'batch', 'store', 'method', 'holder_name', 'email', 'phone', 'bank_name', 'routing', 'bic', 'routing_or_swift',
  'account_number', 'iban', 'account_type', 'document_id', 'country', 'amount', 'amount_cents', 'currency', 'memo', 'execution_date',
] as const;
export type CsvField = (typeof CSV_FIELDS)[number];

export interface PayoutFileSettings {
  /** Format for bank accounts of each country (ISO alpha-2). */
  countryFormats: { country: string; format: FileFormat }[];
  /** Format for bank accounts of a country that is not in the list (NONE = left out with a reason). */
  otherCountries: CountryFormat;
  /** PayPal, Zelle and wallets (one CSV for the whole batch, or left out). */
  nonBankFormat: 'CSV' | 'NONE';
  /** Ask for the second factor (authenticator code) to download, even if staff MFA is off. */
  requireMfa: boolean;
  /** Time zone for file dates and execution dates. */
  timezone: string;
  nacha: {
    immediateDestination: string; // routing number of the bank that receives the file (9 digits)
    immediateDestinationName: string;
    immediateOrigin: string; // assigned by the bank, usually "1" + EIN (10 characters)
    immediateOriginName: string;
    odfiRouting: string; // routing of the originating bank (9 digits); empty = immediateDestination
    companyName: string;
    companyId: string; // 10 characters, assigned by the bank
    companyEntryDescription: string;
    secCode: 'CCD' | 'PPD';
    effectiveDays: number; // business days after the download
    lineEnding: 'CRLF' | 'LF';
  };
  pain001: {
    version: '001.001.03' | '001.001.09';
    initiatingPartyName: string;
    initiatingPartyId: string;
    debtorName: string;
    debtorCountry: string;
    debtorIban: string;
    debtorAccount: string; // when the company's account has no IBAN (US accounts)
    debtorBic: string;
    chargeBearer: 'SLEV' | 'SHAR' | 'DEBT' | 'CRED';
    serviceLevel: '' | 'SEPA' | 'URGP' | 'NURG';
    executionDays: number;
    requireIbanWhereUsed: boolean;
    requireCreditorBic: boolean;
  };
  /** Template for bank accounts that go by CSV. */
  csv: CsvTemplate;
  /** Template for PayPal, Zelle and wallets (default: PayPal Payouts order: recipient, amount, currency, id, note). */
  nonBankCsv: CsvTemplate;
  /**
   * Cells that a spreadsheet would read as a formula (start with = + - @ tab or CR):
   * REJECT = the payout is left out until its data is fixed (the file keeps the real values);
   * PREFIX = the cell gets a leading apostrophe (only for files a person opens; some importers keep it).
   */
  csvFormulaGuard: 'REJECT' | 'PREFIX';
  /** Days banks do not work (YYYY-MM-DD), skipped like weekends for execution / effective dates. */
  bankHolidays: string[];
}

export type CsvTemplate = { delimiter: ',' | ';' | '\t' | '|'; includeHeader: boolean; columns: { header: string; field: CsvField }[] };

export const DEFAULT_CSV_COLUMNS: { header: string; field: CsvField }[] = [
  { header: 'reference', field: 'reference' }, { header: 'payout', field: 'payout' }, { header: 'store', field: 'store' }, { header: 'method', field: 'method' },
  { header: 'holder_name', field: 'holder_name' }, { header: 'email', field: 'email' }, { header: 'phone', field: 'phone' }, { header: 'bank_name', field: 'bank_name' },
  { header: 'routing_or_swift', field: 'routing_or_swift' }, { header: 'account_number', field: 'account_number' }, { header: 'account_type', field: 'account_type' },
  { header: 'document_id', field: 'document_id' }, { header: 'country', field: 'country' }, { header: 'amount', field: 'amount' }, { header: 'currency', field: 'currency' },
  { header: 'memo', field: 'memo' },
];

/** PayPal Payouts (web upload) column order: recipient, amount, currency, sender item id, note. */
export const PAYPAL_CSV_COLUMNS: { header: string; field: CsvField }[] = [
  { header: 'recipient', field: 'email' }, { header: 'amount', field: 'amount' }, { header: 'currency', field: 'currency' },
  { header: 'reference', field: 'payout' }, { header: 'note', field: 'memo' },
];

export const DEFAULT_PAYOUT_FILES: PayoutFileSettings = {
  countryFormats: [{ country: 'US', format: 'NACHA' }],
  otherCountries: 'CSV',
  nonBankFormat: 'CSV',
  requireMfa: true,
  timezone: 'America/New_York',
  nacha: {
    immediateDestination: '', immediateDestinationName: '', immediateOrigin: '', immediateOriginName: '', odfiRouting: '',
    companyName: '', companyId: '', companyEntryDescription: 'PAYOUT', secCode: 'CCD', effectiveDays: 1, lineEnding: 'CRLF',
  },
  pain001: {
    version: '001.001.03', initiatingPartyName: '', initiatingPartyId: '', debtorName: '', debtorCountry: 'US', debtorIban: '', debtorAccount: '', debtorBic: '',
    chargeBearer: 'SHAR', serviceLevel: '', executionDays: 1, requireIbanWhereUsed: true, requireCreditorBic: true,
  },
  csv: { delimiter: ',', includeHeader: true, columns: DEFAULT_CSV_COLUMNS },
  nonBankCsv: { delimiter: ',', includeHeader: false, columns: PAYPAL_CSV_COLUMNS },
  csvFormulaGuard: 'REJECT',
  bankHolidays: [],
};

// ---------- Validators (standards, not configuration) ----------

/** ABA routing number: 9 digits whose weighted sum (3, 7, 1) is a multiple of 10. */
export function isAbaRouting(v: string): boolean {
  if (!/^\d{9}$/.test(v) || v === '000000000') return false;
  const d = v.split('').map(Number);
  return (3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8])) % 10 === 0;
}

/** IBAN: country, 2 check digits and up to 30 characters, valid mod-97 (ISO 13616). */
export function isIban(v: string): boolean {
  const s = v.replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const len = IBAN_LENGTHS[s.slice(0, 2)];
  if (len && s.length !== len) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const digit of n) rem = (rem * 10 + Number(digit)) % 97;
  }
  return rem === 1;
}

/** Looks like an IBAN of that country (two letters + two digits), whether or not the checksum is right. */
export const looksLikeIban = (v: string, country: string) => new RegExp(`^${country}\\d{2}[A-Z0-9]{8,}$`).test(v) && v.length >= 15;

/** BIC / SWIFT: 4 letters (bank), 2 letters (country), 2 letters or digits (place), optional 3 (branch). */
export const isBic = (v: string) => /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(v);

/** IBAN length per country (SWIFT IBAN registry); countries missing here use IBAN, but are checked by mod-97 only. */
export const IBAN_LENGTHS: Record<string, number> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DK: 18,
  DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28, HR: 21, HU: 28, IE: 22, IL: 23,
  IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MD: 24, ME: 22, MK: 19, MR: 27,
  MT: 31, MU: 30, NL: 18, NO: 15, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, SA: 24, SC: 31, SE: 24, SI: 19, SK: 24, SM: 27,
  ST: 25, SV: 28, TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20,
};

// ---------- Settings ----------

const TZ_OK = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const up = (v: unknown, max: number) => str(v, max).toUpperCase();
const int = (v: unknown, d: number, min: number, max: number) => {
  const n = Number(v);
  return v != null && v !== '' && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : d;
};
const pick = <T extends string>(v: unknown, allowed: readonly T[], d: T): T => (allowed.includes(v as T) ? (v as T) : d);

export function normalizePayoutFiles(v: unknown): PayoutFileSettings {
  const o = (v && typeof v === 'object' ? v : {}) as any;
  const d = DEFAULT_PAYOUT_FILES;
  const seen = new Set<string>();
  const countryFormats = Array.isArray(o.countryFormats)
    ? (o.countryFormats as any[])
        .map((r) => ({ country: up(r?.country, 2), format: pick(r?.format, FILE_FORMATS, 'CSV') }))
        .filter((r) => /^[A-Z]{2}$/.test(r.country) && !seen.has(r.country) && seen.add(r.country))
        .slice(0, 250)
    : d.countryFormats;
  const n = o.nacha ?? {};
  const p = o.pain001 ?? {};
  const holidays = Array.isArray(o.bankHolidays)
    ? [...new Set((o.bankHolidays as unknown[]).map((x) => str(x, 10)).filter(isIsoDate))].sort().slice(-400)
    : d.bankHolidays;
  return {
    countryFormats,
    otherCountries: pick(o.otherCountries, [...FILE_FORMATS, 'NONE'] as const, d.otherCountries),
    nonBankFormat: pick(o.nonBankFormat, ['CSV', 'NONE'] as const, d.nonBankFormat),
    requireMfa: o.requireMfa !== false,
    timezone: typeof o.timezone === 'string' && TZ_OK(o.timezone) ? o.timezone : d.timezone,
    nacha: {
      immediateDestination: str(n.immediateDestination, 9).replace(/\D/g, ''),
      immediateDestinationName: up(n.immediateDestinationName, 23),
      immediateOrigin: up(n.immediateOrigin, 10).replace(/[^A-Z0-9]/g, ''),
      immediateOriginName: up(n.immediateOriginName, 23),
      odfiRouting: str(n.odfiRouting, 9).replace(/\D/g, ''),
      companyName: up(n.companyName, 16),
      companyId: up(n.companyId, 10).replace(/[^A-Z0-9]/g, ''),
      companyEntryDescription: up(n.companyEntryDescription, 10) || d.nacha.companyEntryDescription,
      secCode: pick(n.secCode, ['CCD', 'PPD'] as const, d.nacha.secCode),
      effectiveDays: int(n.effectiveDays, d.nacha.effectiveDays, 0, 5),
      lineEnding: pick(n.lineEnding, ['CRLF', 'LF'] as const, d.nacha.lineEnding),
    },
    pain001: {
      version: pick(p.version, ['001.001.03', '001.001.09'] as const, d.pain001.version),
      initiatingPartyName: str(p.initiatingPartyName, 70),
      initiatingPartyId: str(p.initiatingPartyId, 35),
      debtorName: str(p.debtorName, 70),
      debtorCountry: /^[A-Z]{2}$/.test(up(p.debtorCountry, 2)) ? up(p.debtorCountry, 2) : d.pain001.debtorCountry,
      // Spaces out first, then the value is kept whole: a cut IBAN would point to another account.
      debtorIban: up(p.debtorIban, 80).replace(/\s/g, ''),
      debtorAccount: up(p.debtorAccount, 34).replace(/[^A-Z0-9]/g, ''),
      debtorBic: up(p.debtorBic, 11).replace(/\s/g, ''),
      chargeBearer: pick(p.chargeBearer, ['SLEV', 'SHAR', 'DEBT', 'CRED'] as const, d.pain001.chargeBearer),
      serviceLevel: pick(p.serviceLevel, ['', 'SEPA', 'URGP', 'NURG'] as const, d.pain001.serviceLevel),
      executionDays: int(p.executionDays, d.pain001.executionDays, 0, 10),
      requireIbanWhereUsed: p.requireIbanWhereUsed !== false,
      requireCreditorBic: p.requireCreditorBic !== false,
    },
    csv: normalizeCsv(o.csv, d.csv),
    nonBankCsv: normalizeCsv(o.nonBankCsv, d.nonBankCsv),
    csvFormulaGuard: pick(o.csvFormulaGuard, ['REJECT', 'PREFIX'] as const, d.csvFormulaGuard),
    bankHolidays: holidays,
  };
}

const isIsoDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

function normalizeCsv(v: any, d: CsvTemplate): CsvTemplate {
  const c = v ?? {};
  const columns = Array.isArray(c.columns)
    ? (c.columns as any[])
        .map((x) => ({ header: str(x?.header, 60), field: pick(x?.field, CSV_FIELDS, 'reference') }))
        .filter((x) => x.header)
        .slice(0, 40)
    : d.columns;
  return {
    delimiter: pick(c.delimiter, [',', ';', '\t', '|'] as const, d.delimiter),
    includeHeader: c.includeHeader === undefined ? d.includeHeader : c.includeHeader !== false,
    columns: columns.length ? columns : d.columns,
  };
}

function invalidCsv(cols: unknown): string | null {
  if (cols == null) return null;
  if (!Array.isArray(cols) || !cols.length) return 'La plantilla CSV necesita al menos una columna.';
  if (cols.length > 40) return 'La plantilla CSV admite hasta 40 columnas.';
  for (const x of cols) {
    if (!String(x?.header ?? '').trim()) return 'Cada columna de la plantilla CSV necesita un encabezado.';
    if (/^[=+\-@\t\r]/.test(String(x.header).trim())) return 'Un encabezado de la plantilla CSV no puede empezar por = + - @.';
    if (!CSV_FIELDS.includes(x?.field)) return 'Una columna de la plantilla CSV tiene un dato desconocido.';
  }
  return null;
}

/** Message for the admin when a value is invalid (null = valid). Empty originator data is allowed until a file needs it. */
export function invalidPayoutFiles(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v !== 'object') return 'Configuración de los archivos para el banco inválida.';
  const o = v as any;
  if (o.timezone != null && (typeof o.timezone !== 'string' || !TZ_OK(o.timezone))) return 'Zona horaria inválida.';
  if (Array.isArray(o.countryFormats)) {
    const seen = new Set<string>();
    for (const r of o.countryFormats) {
      const c = String(r?.country ?? '').trim().toUpperCase();
      if (!/^[A-Z]{2}$/.test(c)) return 'Cada país debe tener su código de 2 letras (ej.: US, DO).';
      if (seen.has(c)) return `El país ${c} está repetido.`;
      seen.add(c);
      if (!FILE_FORMATS.includes(r?.format)) return `Elige el formato de ${c}.`;
      if (r.format === 'NACHA' && c !== 'US') return 'NACHA solo sirve para cuentas de EE. UU. (US). Elige pain.001 o CSV para los demás países.';
    }
  }
  if (o.otherCountries === 'NACHA') return 'NACHA solo sirve para cuentas de EE. UU. (US). Elige pain.001 o CSV para los demás países.';
  if (o.csvFormulaGuard != null && !['REJECT', 'PREFIX'].includes(o.csvFormulaGuard)) return 'Configuración de los archivos para el banco inválida.';
  if (o.bankHolidays != null) {
    if (!Array.isArray(o.bankHolidays) || o.bankHolidays.length > 400) return 'Los feriados bancarios deben ser una lista de fechas (AAAA-MM-DD).';
    for (const h of o.bankHolidays) if (typeof h !== 'string' || !isIsoDate(h.trim())) return 'Los feriados bancarios deben ser una lista de fechas (AAAA-MM-DD).';
  }
  const n = o.nacha ?? {};
  if (n.immediateDestination && !isAbaRouting(String(n.immediateDestination).replace(/\D/g, ''))) return 'El número de ruta del banco destino (NACHA) no es válido.';
  if (n.odfiRouting && !isAbaRouting(String(n.odfiRouting).replace(/\D/g, ''))) return 'El número de ruta del banco ordenante (NACHA) no es válido.';
  if (n.companyId && !/^[A-Z0-9]{10}$/i.test(String(n.companyId).trim())) return 'El Company ID (NACHA) debe tener 10 letras o números.';
  if (n.immediateOrigin && !/^[A-Z0-9]{9,10}$/i.test(String(n.immediateOrigin).trim())) return 'El origen inmediato (NACHA) debe tener 9 o 10 letras o números.';
  const p = o.pain001 ?? {};
  if (p.debtorIban && !isIban(String(p.debtorIban))) return 'El IBAN de la cuenta ordenante no es válido.';
  if (p.debtorBic && !isBic(String(p.debtorBic).replace(/\s/g, '').toUpperCase())) return 'El BIC de la cuenta ordenante no es válido.';
  if (p.serviceLevel === 'SEPA') {
    // EPC SEPA Credit Transfer: euros, charges shared by service level (SLEV), IBAN on both sides.
    if (p.chargeBearer != null && p.chargeBearer !== 'SLEV') return 'Con el nivel de servicio SEPA las comisiones deben ser «Según el servicio (SLEV)».';
    if (!p.debtorIban) return 'Con el nivel de servicio SEPA la cuenta ordenante necesita IBAN.';
  }
  // Names are checked as they will be written: a name the format cannot carry would go out blank.
  const latin = 'Un nombre de tu empresa (NACHA o pain.001) no tiene letras que el banco acepte. Escríbelo con letras latinas.';
  for (const v of [p.initiatingPartyName, p.debtorName]) if (v && !isoText(String(v), 70)) return latin;
  for (const v of [n.companyName, n.immediateOriginName, n.immediateDestinationName]) if (v && !achText(String(v), 23).trim()) return latin;
  return invalidCsv(o.csv?.columns) ?? invalidCsv(o.nonBankCsv?.columns);
}

// ---------- Planning and building ----------

export type PayoutFileRow = {
  payoutId: string;
  number: string; // PO-12345
  seller: string;
  amount: string; // 123.45
  method: string; // BANK_ACCOUNT, PAYPAL, ZELLE…
  country: string | null; // country of the payout account
  details: Record<string, string | undefined> | null; // decrypted destination; null = unreadable
  external?: string | null;
};

export type ExcludedCode =
  | 'DETAILS_UNREADABLE' | 'COUNTRY_NO_FORMAT' | 'NON_BANK_NO_FORMAT' | 'CURRENCY_NOT_USD' | 'HOLDER_MISSING' | 'ROUTING_INVALID' | 'ACCOUNT_INVALID'
  | 'IBAN_INVALID' | 'IBAN_REQUIRED' | 'IBAN_COUNTRY_MISMATCH' | 'BIC_MISSING' | 'BIC_INVALID' | 'BIC_COUNTRY_MISMATCH' | 'DESTINATION_MISSING'
  | 'DESTINATION_INVALID' | 'HOLDER_NOT_LATIN' | 'NACHA_COUNTRY_NOT_US' | 'TEXT_FORMULA'
  // Checked by the service when the files are issued (state may have changed since the batch was built).
  | 'PAYOUT_NOT_APPROVED' | 'ACCOUNT_NOT_ACTIVE' | 'ACCOUNT_NOT_VERIFIED' | 'STORE_DISPUTE';

export type Excluded = { payoutId: string; number: string; seller: string; amount: string; country: string | null; format: CountryFormat; reason: ExcludedCode };
export type FileGroupError = { format: FileFormat; country: string | null; code: 'NACHA_SETUP_INCOMPLETE' | 'PAIN001_SETUP_INCOMPLETE'; missing: string[]; payouts: number };
export type PlannedFile = { key: string; format: FileFormat; country: string | null; nonBank: boolean; count: number; total: string; rows: Ready[] };
export type Ready = PayoutFileRow & { d: Record<string, string>; iban?: string; bic?: string; routing?: string; account: string };

export type PayoutFilePlan = { files: PlannedFile[]; excluded: Excluded[]; errors: FileGroupError[] };

const cents = (v: string) => {
  const [i, f = ''] = String(v).split('.');
  return BigInt(i || '0') * 100n + BigInt((f + '00').slice(0, 2));
};
const fmtCents = (c: bigint) => `${c / 100n}.${(c % 100n).toString().padStart(2, '0')}`;
const BANK = 'BANK_ACCOUNT';

/** Format that applies to a payout (by method and account country). */
export function formatFor(row: Pick<PayoutFileRow, 'method' | 'country'>, s: PayoutFileSettings): CountryFormat {
  if (row.method !== BANK) return s.nonBankFormat;
  const c = (row.country ?? '').toUpperCase();
  return s.countryFormats.find((r) => r.country === c)?.format ?? s.otherCountries;
}

/**
 * Missing or incompatible originator data for a format (labels shown to the admin). Names are checked as
 * they will be written in the file, so a name the bank's character set cannot carry counts as missing.
 */
export function missingSetup(format: FileFormat, s: PayoutFileSettings, currency?: string): string[] {
  const out: string[] = [];
  if (format === 'NACHA') {
    const n = s.nacha;
    if (!isAbaRouting(n.immediateDestination)) out.push('immediateDestination');
    if (!/^[A-Z0-9]{9,10}$/.test(n.immediateOrigin)) out.push('immediateOrigin');
    if (!achText(n.immediateDestinationName, 23).trim()) out.push('immediateDestinationName');
    if (!achText(n.immediateOriginName, 23).trim()) out.push('immediateOriginName');
    if (!achText(n.companyName, 16).trim()) out.push('companyName');
    if (!/^[A-Z0-9]{10}$/.test(n.companyId)) out.push('companyId');
    if (n.odfiRouting && !isAbaRouting(n.odfiRouting)) out.push('odfiRouting');
  } else if (format === 'PAIN001') {
    const p = s.pain001;
    if (!isoText(p.initiatingPartyName, 70)) out.push('initiatingPartyName');
    if (!isoText(p.debtorName, 70)) out.push('debtorName');
    // A typed IBAN must be valid: never fall back to another account silently.
    if (p.debtorIban && !isIban(p.debtorIban)) out.push('debtorIban');
    else if (!p.debtorIban && !p.debtorAccount) out.push('debtorAccount');
    if (!isBic(p.debtorBic)) out.push('debtorBic');
    if (p.serviceLevel === 'SEPA') {
      if (currency && currency !== 'EUR') out.push('sepaCurrency');
      if (p.chargeBearer !== 'SLEV') out.push('sepaChargeBearer');
      if (!p.debtorIban) out.push('debtorIban');
    }
  }
  return out;
}

/**
 * What stops any file from being made for this payout, whatever its bank details say: no format for its country or
 * method, or our own company data missing. Null when a file can be made. A batch with it could never be downloaded.
 */
export function fileBlocker(row: Pick<PayoutFileRow, 'method' | 'country'>, currency: string, s: PayoutFileSettings): { reason: 'NO_FILE_FORMAT' | 'FILE_SETUP_MISSING'; format: CountryFormat; missing: string[] } | null {
  const format = formatFor(row, s);
  if (format === 'NONE') return { reason: 'NO_FILE_FORMAT', format, missing: [] };
  const missing = missingSetup(format, s, currency);
  return missing.length ? { reason: 'FILE_SETUP_MISSING', format, missing } : null;
}

const FORMULA = /^[=+\-@\t\r]/;
const EMAIL = /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$/;
const PHONE = /^\+?[0-9][0-9 ()\-]{5,24}$/;

/** Checks one payout for its format; returns the reason it cannot go in the file, or the cleaned data. */
export function checkRow(row: PayoutFileRow, format: FileFormat, currency: string, s: PayoutFileSettings): { reason: ExcludedCode } | Ready {
  if (!row.details) return { reason: 'DETAILS_UNREADABLE' };
  const d = Object.fromEntries(Object.entries(row.details).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : ''])) as Record<string, string>;
  const holder = d.holder_name ?? '';
  if (!holder) return { reason: 'HOLDER_MISSING' };
  // The name as it will be written: a name in a script the format cannot carry would end up blank.
  if (format === 'NACHA' && !achText(holder, 22).trim()) return { reason: 'HOLDER_NOT_LATIN' };
  if (format === 'PAIN001' && !isoText(holder, 70)) return { reason: 'HOLDER_NOT_LATIN' };
  const country = (row.country ?? '').toUpperCase();
  const account = (d.account_number ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const code = (d.routing_or_swift ?? '').toUpperCase().replace(/\s/g, '');
  if (format === 'CSV' && s.csvFormulaGuard === 'REJECT') {
    // Values a spreadsheet would run as a formula are not written: the data has to be fixed first.
    const phoneOk = !d.phone || PHONE.test(d.phone);
    for (const [k, v] of [['seller', row.seller], ...Object.entries(d), ['external', row.external ?? '']] as [string, string][])
      if (v && FORMULA.test(v) && !(k === 'phone' && phoneOk)) return { reason: 'TEXT_FORMULA' };
  }
  if (row.method !== BANK) {
    const email = d.email || (row.method === 'PAYPAL' ? row.external ?? '' : '');
    if (!email && !d.phone && !row.external) return { reason: 'DESTINATION_MISSING' };
    if ((email && !EMAIL.test(email)) || (d.phone && !PHONE.test(d.phone))) return { reason: 'DESTINATION_INVALID' };
    return { ...row, d, account };
  }
  if (format === 'NACHA') {
    if (country !== 'US') return { reason: 'NACHA_COUNTRY_NOT_US' };
    if (currency !== 'USD') return { reason: 'CURRENCY_NOT_USD' };
    if (!isAbaRouting(code)) return { reason: 'ROUTING_INVALID' };
    if (!/^\d{4,17}$/.test(account)) return { reason: 'ACCOUNT_INVALID' };
    return { ...row, d, account, routing: code };
  }
  if (!/^[A-Z0-9]{4,34}$/.test(account)) return { reason: 'ACCOUNT_INVALID' };
  let iban: string | undefined;
  if (/^[A-Z]{2}\d{2}/.test(account) && account.length >= 15) {
    if (!isIban(account)) return { reason: 'IBAN_INVALID' };
    if (country && account.slice(0, 2) !== country) return { reason: 'IBAN_COUNTRY_MISMATCH' };
    iban = account;
  }
  let bic: string | undefined;
  let routing: string | undefined;
  if (code) {
    if (isBic(code)) {
      if (country && code.slice(4, 6) !== country) return { reason: 'BIC_COUNTRY_MISMATCH' };
      bic = code;
    } else if (country === 'US' && isAbaRouting(code)) routing = code;
    else if (format === 'PAIN001') return { reason: /^\d+$/.test(code) ? 'ROUTING_INVALID' : 'BIC_INVALID' };
  }
  if (format === 'CSV') {
    if (country === 'US' && !iban && !routing && !bic) return { reason: 'ROUTING_INVALID' };
    return { ...row, d, account, iban, bic, routing };
  }
  // pain.001
  if (!iban && s.pain001.serviceLevel === 'SEPA') return { reason: 'IBAN_REQUIRED' };
  if (!iban && s.pain001.requireIbanWhereUsed && country && IBAN_LENGTHS[country]) return { reason: 'IBAN_REQUIRED' };
  if (!bic && !routing && (s.pain001.requireCreditorBic || !iban)) return { reason: 'BIC_MISSING' };
  return { ...row, d, account, iban, bic, routing };
}

/** Splits the payouts of a batch into files (one per format and account country) and lists the ones left out. */
export function planPayoutFiles(rows: PayoutFileRow[], currency: string, s: PayoutFileSettings): PayoutFilePlan {
  const groups = new Map<string, PlannedFile>();
  const excluded: Excluded[] = [];
  const errors = new Map<string, FileGroupError>();
  for (const row of rows) {
    const format = formatFor(row, s);
    const country = row.method === BANK ? (row.country ?? '').toUpperCase() || null : null;
    const base = { payoutId: row.payoutId, number: row.number, seller: row.seller, amount: row.amount, country: row.country, format };
    if (format === 'NONE') {
      excluded.push({ ...base, reason: row.method === BANK ? 'COUNTRY_NO_FORMAT' : 'NON_BANK_NO_FORMAT' });
      continue;
    }
    const key = `${format}:${country ?? 'ALL'}`;
    const missing = missingSetup(format, s, currency);
    if (missing.length) {
      const e = errors.get(key) ?? { format, country, code: format === 'NACHA' ? 'NACHA_SETUP_INCOMPLETE' : 'PAIN001_SETUP_INCOMPLETE', missing, payouts: 0 };
      e.payouts++;
      errors.set(key, e as FileGroupError);
      continue;
    }
    const r = checkRow(row, format, currency, s);
    if ('reason' in r) {
      excluded.push({ ...base, reason: r.reason });
      continue;
    }
    const g = groups.get(key) ?? { key, format, country, nonBank: row.method !== BANK, count: 0, total: '0.00', rows: [] };
    g.rows.push(r);
    g.count++;
    g.total = fmtCents(cents(g.total) + cents(r.amount));
    groups.set(key, g);
  }
  return { files: [...groups.values()], excluded, errors: [...errors.values()] };
}

// ---------- Dates ----------

function localParts(now: Date, tz: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  return { y: p.year, m: p.month, d: p.day, hh: p.hour, mm: p.minute, ss: p.second };
}

/** Local date plus N business days (Saturday, Sunday and the bank holidays typed in the admin are skipped). */
export function businessDate(now: Date, tz: string, days: number, holidays: string[] = []): string {
  const { y, m, d } = localParts(now, tz);
  const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  const off = new Set(holidays);
  const skipWeekend = () => {
    while (dt.getUTCDay() === 0 || dt.getUTCDay() === 6 || off.has(dt.toISOString().slice(0, 10))) dt.setUTCDate(dt.getUTCDate() + 1);
  };
  skipWeekend();
  for (let i = 0; i < days; i++) {
    dt.setUTCDate(dt.getUTCDate() + 1);
    skipWeekend();
  }
  return dt.toISOString().slice(0, 10);
}

// ---------- NACHA ----------

/** Plain ASCII, upper case, only the characters banks accept in NACHA text fields. */
export function achText(v: string, len: number): string {
  const s = (v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9 .,&\-/'()]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.slice(0, len).padEnd(len, ' ');
}
const num = (v: bigint | number | string, len: number) => {
  const s = String(v);
  if (s.length > len) throw new Error(`NACHA field overflow (${s} > ${len})`);
  return s.padStart(len, '0');
};

/** NACHA allows 36 files per origin, destination and day: A–Z, then 0–9. */
export const NACHA_FILE_IDS = 36;

/**
 * File id modifier for the nth file (1-based) of the day for the same origin and destination. The service
 * hands out n atomically and never reuses it (see nx_payout_file_id_counters), so two files never share it.
 */
export function fileIdModifier(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > NACHA_FILE_IDS) throw new Error(`NACHA file id ${n} out of range`);
  return n <= 26 ? String.fromCharCode(64 + n) : String(n - 27);
}

/** Scope in which a NACHA file id must be unique (origin + destination). */
export const nachaScope = (s: PayoutFileSettings) => `NACHA:${s.nacha.immediateOrigin}:${s.nacha.immediateDestination}`;
/** Local file date (YYYY-MM-DD) used for the file id. */
export const fileDate = (now: Date, tz: string) => {
  const t = localParts(now, tz);
  return `${t.y}-${t.m}-${t.d}`;
};

export function buildNacha(file: PlannedFile, batchNumber: string, s: PayoutFileSettings, now: Date, fileId: string): string {
  const n = s.nacha;
  const t = localParts(now, s.timezone);
  const yymmdd = `${t.y.slice(2)}${t.m}${t.d}`;
  const eff = businessDate(now, s.timezone, n.effectiveDays, s.bankHolidays).replace(/-/g, '').slice(2);
  const odfi = (n.odfiRouting || n.immediateDestination).slice(0, 8);
  const lines: string[] = [];
  lines.push(
    '1' + '01' + ` ${n.immediateDestination}` + n.immediateOrigin.padStart(10, ' ') + yymmdd + `${t.hh}${t.mm}` + fileId + '094' + '10' + '1' +
      achText(n.immediateDestinationName, 23) + achText(n.immediateOriginName, 23) + achText(batchNumber.replace(/[^A-Z0-9]/gi, '').slice(-8), 8),
  );
  lines.push(
    '5' + '220' + achText(n.companyName, 16) + achText(batchNumber, 20) + n.companyId.padEnd(10, ' ').slice(0, 10) + n.secCode + achText(n.companyEntryDescription, 10) +
      yymmdd + eff + '   ' + '1' + odfi + num(1, 7),
  );
  let hash = 0n;
  let total = 0n;
  file.rows.forEach((r, i) => {
    const amount = cents(r.amount);
    total += amount;
    hash += BigInt(r.routing!.slice(0, 8));
    const tx = (r.d.account_type ?? '').toUpperCase() === 'SAVINGS' ? '32' : '22';
    lines.push(
      '6' + tx + r.routing! + r.account.padEnd(17, ' ') + num(amount, 10) + achText(r.number, 15) + achText(r.d.holder_name ?? '', 22) + '  ' + '0' + odfi + num(i + 1, 7),
    );
  });
  const hash10 = String(hash).slice(-10).padStart(10, '0');
  const count = file.rows.length;
  lines.push('8' + '220' + num(count, 6) + hash10 + num(0, 12) + num(total, 12) + n.companyId.padEnd(10, ' ').slice(0, 10) + ' '.repeat(19) + ' '.repeat(6) + odfi + num(1, 7));
  const records = lines.length + 1;
  const blocks = Math.ceil(records / 10);
  lines.push('9' + num(1, 6) + num(blocks, 6) + num(count, 8) + hash10 + num(0, 12) + num(total, 12) + ' '.repeat(39));
  while (lines.length % 10) lines.push('9'.repeat(94));
  for (const l of lines) if (l.length !== 94) throw new Error(`NACHA record length ${l.length}`);
  const eol = n.lineEnding === 'LF' ? '\n' : '\r\n';
  return lines.join(eol) + eol;
}

// ---------- ISO 20022 pain.001 ----------

/** Text allowed in pain.001 (SEPA Latin set), without accents, cut to len. */
export function isoText(v: string, len: number): string {
  return (v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9/\-?:().,'+ ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, len);
}
const xml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const id35 = (v: string) => v.replace(/[^A-Za-z0-9/\-?:().,'+]/g, '').slice(0, 35);

/** MsgId / PmtInfId of a file: batch, export revision and file number, so every issued file has its own. */
export const painMessageId = (batchNumber: string, revision: number, seq: number) => id35(`${batchNumber}-R${revision}-F${seq}`);

export function buildPain001(file: PlannedFile, batchNumber: string, currency: string, s: PayoutFileSettings, now: Date, msgId: string): string {
  const p = s.pain001;
  const v09 = p.version === '001.001.09';
  const bicTag = v09 ? 'BICFI' : 'BIC';
  const t = localParts(now, s.timezone);
  const exec = businessDate(now, s.timezone, p.executionDays, s.bankHolidays);
  const created = `${t.y}-${t.m}-${t.d}T${t.hh}:${t.mm}:${t.ss}`;
  const agent = (r: { bic?: string; routing?: string }) =>
    r.bic ? `<FinInstnId><${bicTag}>${r.bic}</${bicTag}></FinInstnId>`
      : `<FinInstnId><ClrSysMmbId><ClrSysId><Cd>USABA</Cd></ClrSysId><MmbId>${r.routing}</MmbId></ClrSysMmbId></FinInstnId>`;
  const acct = (iban: string | undefined, other: string) => (iban ? `<Id><IBAN>${iban}</IBAN></Id>` : `<Id><Othr><Id>${xml(other)}</Id></Othr></Id>`);
  const txs = file.rows
    .map((r) => {
      const amt = fmtCents(cents(r.amount));
      return (
        `<CdtTrfTxInf><PmtId><InstrId>${xml(id35(r.number))}</InstrId><EndToEndId>${xml(id35(r.number))}</EndToEndId></PmtId>` +
        `<Amt><InstdAmt Ccy="${currency}">${amt}</InstdAmt></Amt>` +
        (r.bic || r.routing ? `<CdtrAgt>${agent(r)}</CdtrAgt>` : '') +
        `<Cdtr><Nm>${xml(isoText(r.d.holder_name ?? '', 70))}</Nm>${r.country ? `<PstlAdr><Ctry>${r.country.toUpperCase()}</Ctry></PstlAdr>` : ''}</Cdtr>` +
        `<CdtrAcct>${acct(r.iban, r.account)}</CdtrAcct>` +
        `<RmtInf><Ustrd>${xml(isoText(`Nexovax ${r.number} ${batchNumber}`, 140))}</Ustrd></RmtInf></CdtTrfTxInf>`
      );
    })
    .join('');
  const initgId = p.initiatingPartyId ? `<Id><OrgId><Othr><Id>${xml(id35(p.initiatingPartyId))}</Id></Othr></OrgId></Id>` : '';
  const svc = p.serviceLevel ? `<PmtTpInf><SvcLvl><Cd>${p.serviceLevel}</Cd></SvcLvl></PmtTpInf>` : '';
  if (p.debtorIban && !isIban(p.debtorIban)) throw new Error('pain.001 debtor IBAN invalid');
  const debtorAcct = p.debtorIban ? `<Id><IBAN>${p.debtorIban}</IBAN></Id>` : `<Id><Othr><Id>${xml(p.debtorAccount)}</Id></Othr></Id>`;
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.${p.version}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<CstmrCdtTrfInitn><GrpHdr><MsgId>${xml(msgId)}</MsgId><CreDtTm>${created}</CreDtTm><NbOfTxs>${file.count}</NbOfTxs><CtrlSum>${file.total}</CtrlSum>` +
    `<InitgPty><Nm>${xml(isoText(p.initiatingPartyName, 70))}</Nm>${initgId}</InitgPty></GrpHdr>` +
    `<PmtInf><PmtInfId>${xml(msgId)}</PmtInfId><PmtMtd>TRF</PmtMtd><BtchBookg>true</BtchBookg><NbOfTxs>${file.count}</NbOfTxs><CtrlSum>${file.total}</CtrlSum>${svc}` +
    (v09 ? `<ReqdExctnDt><Dt>${exec}</Dt></ReqdExctnDt>` : `<ReqdExctnDt>${exec}</ReqdExctnDt>`) +
    `<Dbtr><Nm>${xml(isoText(p.debtorName, 70))}</Nm><PstlAdr><Ctry>${p.debtorCountry}</Ctry></PstlAdr></Dbtr>` +
    `<DbtrAcct>${debtorAcct}<Ccy>${currency}</Ccy></DbtrAcct>` +
    `<DbtrAgt><FinInstnId><${bicTag}>${p.debtorBic}</${bicTag}></FinInstnId></DbtrAgt>` +
    `<ChrgBr>${p.chargeBearer}</ChrgBr>${txs}</PmtInf></CstmrCdtTrfInitn></Document>\n`
  );
}

// ---------- CSV ----------

/** Fields we generate ourselves as numbers / codes: never start with a formula character. */
const SAFE_FIELDS: CsvField[] = ['amount', 'amount_cents', 'currency', 'execution_date', 'reference', 'payout', 'batch', 'country'];

export function buildCsv(file: PlannedFile, batchNumber: string, currency: string, s: PayoutFileSettings, now: Date): string {
  const c = file.nonBank ? s.nonBankCsv : s.csv;
  const exec = businessDate(now, s.timezone, 0, s.bankHolidays);
  const value = (r: Ready, f: CsvField): string => {
    switch (f) {
      case 'reference': return `${batchNumber}/${r.number}`;
      case 'payout': return r.number;
      case 'batch': return batchNumber;
      case 'store': return r.seller;
      case 'method': return r.method;
      case 'holder_name': return r.d.holder_name ?? '';
      case 'email': return r.d.email ?? (r.method === 'PAYPAL' ? r.external ?? '' : '');
      case 'phone': return r.d.phone ?? '';
      case 'bank_name': return r.d.bank_name ?? '';
      case 'routing': return r.routing ?? (/^\d{9}$/.test(r.d.routing_or_swift ?? '') ? r.d.routing_or_swift! : '');
      case 'bic': return r.bic ?? (isBic((r.d.routing_or_swift ?? '').toUpperCase()) ? r.d.routing_or_swift!.toUpperCase() : '');
      case 'routing_or_swift': return r.d.routing_or_swift ?? '';
      case 'account_number': return r.account ?? '';
      case 'iban': return r.iban ?? '';
      case 'account_type': return r.d.account_type ?? '';
      case 'document_id': return r.d.document_id ?? '';
      case 'country': return (r.country ?? '').toUpperCase();
      case 'amount': return fmtCents(cents(r.amount));
      case 'amount_cents': return String(cents(r.amount));
      case 'currency': return currency;
      case 'memo': return `Nexovax ${r.number}`;
      case 'execution_date': return exec;
    }
  };
  const cell = (v: string, f?: CsvField) => {
    let s2 = v ?? '';
    // Every cell is checked (headers included). A valid phone (+1 809…) is a number, not a formula.
    if (FORMULA.test(s2) && !(f && SAFE_FIELDS.includes(f)) && !(f === 'phone' && PHONE.test(s2))) {
      if (s.csvFormulaGuard === 'REJECT') throw new Error('CSV cell would be read as a formula');
      s2 = `'${s2}`;
    }
    return /["\n\r]/.test(s2) || s2.includes(c.delimiter) ? `"${s2.replace(/"/g, '""')}"` : s2;
  };
  const lines: string[] = [];
  if (c.includeHeader) lines.push(c.columns.map((x) => cell(x.header)).join(c.delimiter));
  for (const r of file.rows) lines.push(c.columns.map((x) => cell(value(r, x.field), x.field)).join(c.delimiter));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

export type BuiltFile = { filename: string; mime: string; format: FileFormat; country: string | null; count: number; total: string; content: string; bankFileId: string | null };

/**
 * Builds one file. `ids` carries what the bank uses to tell files apart: the NACHA file id modifier and the
 * pain.001 MsgId, assigned by the service (unique, stored with the export).
 */
export function buildFile(
  file: PlannedFile, batchNumber: string, method: string, currency: string, s: PayoutFileSettings, now: Date,
  ids: { nachaFileId?: string; msgId?: string; revision?: number } = {},
): BuiltFile {
  const where = (file.country ?? method).toLowerCase();
  const rev = ids.revision && ids.revision > 1 ? `-r${ids.revision}` : '';
  const base = `${batchNumber}-${where}-${currency.toLowerCase()}${rev}`;
  const meta = { format: file.format, country: file.country, count: file.count, total: file.total };
  if (file.format === 'NACHA') {
    if (!ids.nachaFileId) throw new Error('NACHA file id missing');
    return { ...meta, bankFileId: ids.nachaFileId, filename: `${base}-nacha.ach`, mime: 'text/plain', content: buildNacha(file, batchNumber, s, now, ids.nachaFileId) };
  }
  if (file.format === 'PAIN001') {
    const msgId = ids.msgId ?? painMessageId(batchNumber, ids.revision ?? 1, 1);
    return { ...meta, bankFileId: msgId, filename: `${base}-pain001.xml`, mime: 'application/xml', content: buildPain001(file, batchNumber, currency, s, now, msgId) };
  }
  return { ...meta, bankFileId: null, filename: `${base}.csv`, mime: 'text/csv', content: buildCsv(file, batchNumber, currency, s, now) };
}

/** Destination of a ready payout, as written to the file (for a fingerprint stored with the export). */
export const destinationOf = (r: Ready) =>
  [r.method, r.country ?? '', r.routing ?? '', r.bic ?? '', r.iban ?? '', r.account ?? '', r.d.email ?? '', r.d.phone ?? '', r.external ?? '', r.d.holder_name ?? ''].join('|');
