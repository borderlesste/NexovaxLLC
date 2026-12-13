/**
 * Bank files for batch payouts (Admin → Finanzas → Pagos por lote → Descargar archivos).
 *
 * A batch is split into one file per country of the payee's bank account, in the format the admin chose for
 * that country (Admin → Configuración → Comisiones → Pagos por lote → Archivos para el banco):
 * - NACHA (ACH, US accounts in USD only): fixed 94-character records, credits only (service class 220).
 * - ISO 20022 pain.001 (credit transfer XML, international / wires / SEPA), version 001.001.03 or 001.001.09.
 * - CSV with the columns the admin defines (for banks that take their own template, PayPal Payouts, Zelle…).
 * PayPal, Zelle and wallets are not bank accounts: they go to one CSV for the whole batch (nonBankFormat).
 *
 * Every payout is checked before it goes into a file (ABA routing checksum, account number, IBAN checksum,
 * BIC format and country, holder name, currency). A payout that does not pass is left out with its reason, so
 * the team fixes its data or takes it out of the batch; the batch cannot be marked as sent until every payout
 * is in a file. Nothing here touches the database: the service passes the decrypted rows and keeps them in
 * memory only.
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
  csv: { delimiter: ',' | ';' | '\t' | '|'; includeHeader: boolean; columns: { header: string; field: CsvField }[] };
}

export const DEFAULT_CSV_COLUMNS: { header: string; field: CsvField }[] = [
  { header: 'reference', field: 'reference' }, { header: 'payout', field: 'payout' }, { header: 'store', field: 'store' }, { header: 'method', field: 'method' },
  { header: 'holder_name', field: 'holder_name' }, { header: 'email', field: 'email' }, { header: 'phone', field: 'phone' }, { header: 'bank_name', field: 'bank_name' },
  { header: 'routing_or_swift', field: 'routing_or_swift' }, { header: 'account_number', field: 'account_number' }, { header: 'account_type', field: 'account_type' },
  { header: 'document_id', field: 'document_id' }, { header: 'country', field: 'country' }, { header: 'amount', field: 'amount' }, { header: 'currency', field: 'currency' },
  { header: 'memo', field: 'memo' },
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
  const c = o.csv ?? {};
  const columns = Array.isArray(c.columns)
    ? (c.columns as any[])
        .map((x) => ({ header: str(x?.header, 60), field: pick(x?.field, CSV_FIELDS, 'reference') }))
        .filter((x) => x.header)
        .slice(0, 40)
    : d.csv.columns;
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
      debtorIban: up(p.debtorIban, 34).replace(/\s/g, ''),
      debtorAccount: up(p.debtorAccount, 34).replace(/[^A-Z0-9]/g, ''),
      debtorBic: up(p.debtorBic, 11).replace(/\s/g, ''),
      chargeBearer: pick(p.chargeBearer, ['SLEV', 'SHAR', 'DEBT', 'CRED'] as const, d.pain001.chargeBearer),
      serviceLevel: pick(p.serviceLevel, ['', 'SEPA', 'URGP', 'NURG'] as const, d.pain001.serviceLevel),
      executionDays: int(p.executionDays, d.pain001.executionDays, 0, 10),
      requireIbanWhereUsed: p.requireIbanWhereUsed !== false,
      requireCreditorBic: p.requireCreditorBic !== false,
    },
    csv: {
      delimiter: pick(c.delimiter, [',', ';', '\t', '|'] as const, d.csv.delimiter),
      includeHeader: c.includeHeader !== false,
      columns: columns.length ? columns : d.csv.columns,
    },
  };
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
    }
  }
  const n = o.nacha ?? {};
  if (n.immediateDestination && !isAbaRouting(String(n.immediateDestination).replace(/\D/g, ''))) return 'El número de ruta del banco destino (NACHA) no es válido.';
  if (n.odfiRouting && !isAbaRouting(String(n.odfiRouting).replace(/\D/g, ''))) return 'El número de ruta del banco ordenante (NACHA) no es válido.';
  if (n.companyId && !/^[A-Z0-9]{10}$/i.test(String(n.companyId).trim())) return 'El Company ID (NACHA) debe tener 10 letras o números.';
  if (n.immediateOrigin && !/^[A-Z0-9]{9,10}$/i.test(String(n.immediateOrigin).trim())) return 'El origen inmediato (NACHA) debe tener 9 o 10 letras o números.';
  const p = o.pain001 ?? {};
  if (p.debtorIban && !isIban(String(p.debtorIban))) return 'El IBAN de la cuenta ordenante no es válido.';
  if (p.debtorBic && !isBic(String(p.debtorBic).replace(/\s/g, '').toUpperCase())) return 'El BIC de la cuenta ordenante no es válido.';
  const cols = o.csv?.columns;
  if (cols != null) {
    if (!Array.isArray(cols) || !cols.length) return 'La plantilla CSV necesita al menos una columna.';
    if (cols.length > 40) return 'La plantilla CSV admite hasta 40 columnas.';
    for (const x of cols) {
      if (!String(x?.header ?? '').trim()) return 'Cada columna de la plantilla CSV necesita un encabezado.';
      if (!CSV_FIELDS.includes(x?.field)) return 'Una columna de la plantilla CSV tiene un dato desconocido.';
    }
  }
  return null;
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
  | 'IBAN_INVALID' | 'IBAN_REQUIRED' | 'IBAN_COUNTRY_MISMATCH' | 'BIC_MISSING' | 'BIC_INVALID' | 'BIC_COUNTRY_MISMATCH' | 'DESTINATION_MISSING';

export type Excluded = { payoutId: string; number: string; seller: string; amount: string; country: string | null; format: CountryFormat; reason: ExcludedCode };
export type FileGroupError = { format: FileFormat; country: string | null; code: 'NACHA_SETUP_INCOMPLETE' | 'PAIN001_SETUP_INCOMPLETE'; missing: string[]; payouts: number };
export type PlannedFile = { key: string; format: FileFormat; country: string | null; count: number; total: string; rows: Ready[] };
type Ready = PayoutFileRow & { d: Record<string, string>; iban?: string; bic?: string; routing?: string; account: string };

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

/** Missing originator data for a format (labels shown to the admin). */
export function missingSetup(format: FileFormat, s: PayoutFileSettings): string[] {
  const out: string[] = [];
  if (format === 'NACHA') {
    const n = s.nacha;
    if (!isAbaRouting(n.immediateDestination)) out.push('immediateDestination');
    if (!/^[A-Z0-9]{9,10}$/.test(n.immediateOrigin)) out.push('immediateOrigin');
    if (!n.immediateDestinationName) out.push('immediateDestinationName');
    if (!n.immediateOriginName) out.push('immediateOriginName');
    if (!n.companyName) out.push('companyName');
    if (!/^[A-Z0-9]{10}$/.test(n.companyId)) out.push('companyId');
    if (n.odfiRouting && !isAbaRouting(n.odfiRouting)) out.push('odfiRouting');
  } else if (format === 'PAIN001') {
    const p = s.pain001;
    if (!p.initiatingPartyName) out.push('initiatingPartyName');
    if (!p.debtorName) out.push('debtorName');
    if (!(p.debtorIban && isIban(p.debtorIban)) && !p.debtorAccount) out.push('debtorAccount');
    if (!isBic(p.debtorBic)) out.push('debtorBic');
  }
  return out;
}

/** Checks one payout for its format; returns the reason it cannot go in the file, or the cleaned data. */
export function checkRow(row: PayoutFileRow, format: FileFormat, currency: string, s: PayoutFileSettings): { reason: ExcludedCode } | Ready {
  if (!row.details) return { reason: 'DETAILS_UNREADABLE' };
  const d = Object.fromEntries(Object.entries(row.details).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : ''])) as Record<string, string>;
  const holder = d.holder_name ?? '';
  if (!holder) return { reason: 'HOLDER_MISSING' };
  const country = (row.country ?? '').toUpperCase();
  const account = (d.account_number ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const code = (d.routing_or_swift ?? '').toUpperCase().replace(/\s/g, '');
  if (row.method !== BANK) {
    if (!d.email && !d.phone && !row.external) return { reason: 'DESTINATION_MISSING' };
    return { ...row, d, account };
  }
  if (format === 'NACHA') {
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
    const missing = missingSetup(format, s);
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
    const g = groups.get(key) ?? { key, format, country, count: 0, total: '0.00', rows: [] };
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

/** Local date plus N business days (Saturday and Sunday skipped; bank holidays are not known here). */
export function businessDate(now: Date, tz: string, days: number): string {
  const { y, m, d } = localParts(now, tz);
  const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  const skipWeekend = () => {
    while (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) dt.setUTCDate(dt.getUTCDate() + 1);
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

/** Letter A–Z that changes with the batch number, so two batches sent the same day are different files. */
export function fileIdModifier(batchNumber: string): string {
  const n = Number(batchNumber.match(/(\d+)$/)?.[1] ?? 1);
  return String.fromCharCode(65 + ((Math.max(1, n) - 1) % 26));
}

export function buildNacha(file: PlannedFile, batchNumber: string, s: PayoutFileSettings, now: Date): string {
  const n = s.nacha;
  const t = localParts(now, s.timezone);
  const yymmdd = `${t.y.slice(2)}${t.m}${t.d}`;
  const eff = businessDate(now, s.timezone, n.effectiveDays).replace(/-/g, '').slice(2);
  const odfi = (n.odfiRouting || n.immediateDestination).slice(0, 8);
  const lines: string[] = [];
  lines.push(
    '1' + '01' + ` ${n.immediateDestination}` + n.immediateOrigin.padStart(10, ' ') + yymmdd + `${t.hh}${t.mm}` + fileIdModifier(batchNumber) + '094' + '10' + '1' +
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

export function buildPain001(file: PlannedFile, batchNumber: string, currency: string, s: PayoutFileSettings, now: Date): string {
  const p = s.pain001;
  const v09 = p.version === '001.001.09';
  const bicTag = v09 ? 'BICFI' : 'BIC';
  const t = localParts(now, s.timezone);
  const msgId = id35(`${batchNumber}-${file.country ?? 'ALL'}-${t.y}${t.m}${t.d}${t.hh}${t.mm}`);
  const exec = businessDate(now, s.timezone, p.executionDays);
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
  const debtorAcct = p.debtorIban && isIban(p.debtorIban) ? `<Id><IBAN>${p.debtorIban}</IBAN></Id>` : `<Id><Othr><Id>${xml(p.debtorAccount)}</Id></Othr></Id>`;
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

const FORMULA = /^[=+\-@\t\r]/;
const TEXT_FIELDS: CsvField[] = ['store', 'holder_name', 'bank_name', 'memo', 'document_id'];

export function buildCsv(file: PlannedFile, batchNumber: string, currency: string, s: PayoutFileSettings, now: Date): string {
  const c = s.csv;
  const exec = businessDate(now, s.timezone, 0);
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
    if (f && TEXT_FIELDS.includes(f) && FORMULA.test(s2)) s2 = `'${s2}`;
    return /["\n\r]/.test(s2) || s2.includes(c.delimiter) ? `"${s2.replace(/"/g, '""')}"` : s2;
  };
  const lines: string[] = [];
  if (c.includeHeader) lines.push(c.columns.map((x) => cell(x.header)).join(c.delimiter));
  for (const r of file.rows) lines.push(c.columns.map((x) => cell(value(r, x.field), x.field)).join(c.delimiter));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

export type BuiltFile = { filename: string; mime: string; format: FileFormat; country: string | null; count: number; total: string; content: string };

export function buildFile(file: PlannedFile, batchNumber: string, method: string, currency: string, s: PayoutFileSettings, now: Date): BuiltFile {
  const where = (file.country ?? method).toLowerCase();
  const base = `${batchNumber}-${where}-${currency.toLowerCase()}`;
  const meta = { format: file.format, country: file.country, count: file.count, total: file.total };
  if (file.format === 'NACHA') return { ...meta, filename: `${base}-nacha.ach`, mime: 'text/plain', content: buildNacha(file, batchNumber, s, now) };
  if (file.format === 'PAIN001') return { ...meta, filename: `${base}-pain001.xml`, mime: 'application/xml', content: buildPain001(file, batchNumber, currency, s, now) };
  return { ...meta, filename: `${base}.csv`, mime: 'text/csv', content: buildCsv(file, batchNumber, currency, s, now) };
}
