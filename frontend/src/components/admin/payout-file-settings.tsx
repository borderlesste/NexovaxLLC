'use client';
import { Plus, Trash2 } from 'lucide-react';
import { t } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';
import { CSV_FIELD, FILE_FORMAT } from '@/components/admin/payout-batch-labels';

const FORMATS = ['NACHA', 'PAIN001', 'CSV'];
const DEFAULT_COLUMNS = ['reference', 'payout', 'store', 'method', 'holder_name', 'email', 'phone', 'bank_name', 'routing_or_swift', 'account_number', 'account_type', 'document_id', 'country', 'amount', 'currency', 'memo']
  .map((f) => ({ header: f, field: f }));
/** PayPal Payouts (web upload) order: recipient, amount, currency, sender item id, note. */
const PAYPAL_COLUMNS = [{ header: 'recipient', field: 'email' }, { header: 'amount', field: 'amount' }, { header: 'currency', field: 'currency' }, { header: 'reference', field: 'payout' }, { header: 'note', field: 'memo' }];

type Csv = { delimiter: string; includeHeader: boolean; columns: { header: string; field: string }[] };

/** Columns, delimiter and header row of one CSV template. */
function CsvTemplate({ csv, onChange, reset }: { csv: Csv; onChange: (v: Csv) => void; reset: { label: string; columns: { header: string; field: string }[] }[] }) {
  const columns = csv.columns ?? [];
  const setC = (k: string, x: any) => onChange({ ...csv, [k]: x });
  const updCol = (i: number, patch: any) => setC('columns', columns.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="mt-3 grid gap-3">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('Separador')}>
          <Select value={csv.delimiter ?? ','} onChange={(e) => setC('delimiter', e.target.value)}>
            <option value=",">{t('Coma (,)')}</option><option value=";">{t('Punto y coma (;)')}</option><option value={'\t'}>{t('Tabulador')}</option><option value="|">|</option>
          </Select>
        </Field>
        <label className="flex items-center justify-between gap-4 text-sm"><span>{t('Primera fila con los encabezados')}</span><Switch checked={csv.includeHeader !== false} onCheckedChange={(x) => setC('includeHeader', x)} /></label>
      </div>
      {columns.map((c, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2">
          <span className="w-6 text-xs text-muted">{i + 1}</span>
          <Input className="w-48" maxLength={60} aria-label={t('Encabezado')} value={c.header} onChange={(e) => updCol(i, { header: e.target.value })} />
          <Select className="min-w-56 flex-1" aria-label={t('Dato')} value={c.field} onChange={(e) => updCol(i, { field: e.target.value })}>
            {Object.entries(CSV_FIELD).map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}
          </Select>
          <Button size="sm" variant="ghost" aria-label={t('Quitar')} disabled={columns.length <= 1} onClick={() => setC('columns', columns.filter((_, j) => j !== i))}><Trash2 /></Button>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" disabled={columns.length >= 40} onClick={() => setC('columns', [...columns, { header: '', field: 'amount' }])}><Plus /> {t('Agregar columna')}</Button>
        {reset.map((r) => <Button key={r.label} size="sm" variant="ghost" onClick={() => setC('columns', r.columns)}>{t(r.label)}</Button>)}
      </div>
    </div>
  );
}

/**
 * finance.payout_batches.files (Admin → Configuración → Comisiones → Pagos por lote): which bank file each
 * country of the payee's account gets, the company data each format needs and the CSV template. Validated by
 * the API (backend/src/admin/payout-files.ts).
 */
export function PayoutFileSettings({ value, onChange }: { value: any; onChange: (v: any) => void }) {
  const v = value ?? {};
  const set = (k: string, x: any) => onChange({ ...v, [k]: x });
  const nacha = v.nacha ?? {};
  const pain = v.pain001 ?? {};
  const csv = v.csv ?? { delimiter: ',', includeHeader: true, columns: DEFAULT_COLUMNS };
  const nonBankCsv = v.nonBankCsv ?? { delimiter: ',', includeHeader: false, columns: PAYPAL_COLUMNS };
  const setN = (k: string, x: any) => set('nacha', { ...nacha, [k]: x });
  const setP = (k: string, x: any) => set('pain001', { ...pain, [k]: x });
  const countries: { country: string; format: string }[] = v.countryFormats ?? [];
  const upd = (i: number, patch: any) => set('countryFormats', countries.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const digits = (s: string, n: number) => s.replace(/\D/g, '').slice(0, n);
  const alnum = (s: string, n: number) => s.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, n);
  return (
    <div className="grid gap-4 rounded-xl border border-line p-4" data-payout-file-settings>
      <div>
        <b className="text-sm">{t('Archivos para el banco')}</b>
        <p className="text-sm text-muted">{t('Al descargar un lote se crea un archivo por cada país de las cuentas de cobro, en el formato que elijas aquí. Los retiros cuyos datos no sirven para ese formato quedan fuera con el motivo.')}</p>
      </div>

      <div className="grid gap-2">
        <span className="text-sm font-semibold">{t('Formato por país de la cuenta')}</span>
        {countries.map((r, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <Input className="w-20" maxLength={2} value={r.country} aria-label={t('País')} placeholder="US" onChange={(e) => upd(i, { country: e.target.value.toUpperCase().replace(/[^A-Z]/g, '') })} />
            <Select className="min-w-64 flex-1" value={r.format} aria-label={t('Formato')} onChange={(e) => upd(i, { format: e.target.value })}>
              {FORMATS.map((f) => <option key={f} value={f}>{t(FILE_FORMAT[f])}</option>)}
            </Select>
            <Button size="sm" variant="ghost" aria-label={t('Quitar')} onClick={() => set('countryFormats', countries.filter((_, j) => j !== i))}><Trash2 /></Button>
          </div>
        ))}
        <div><Button size="sm" variant="secondary" onClick={() => set('countryFormats', [...countries, { country: '', format: 'PAIN001' }])}><Plus /> {t('Agregar país')}</Button></div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Cuentas de otros países')} hint={t('Para países que no están en la lista. «Ninguno» los deja fuera del archivo.')}>
            <Select value={v.otherCountries ?? 'CSV'} onChange={(e) => set('otherCountries', e.target.value)}>
              {[...FORMATS, 'NONE'].map((f) => <option key={f} value={f}>{t(FILE_FORMAT[f])}</option>)}
            </Select>
          </Field>
          <Field label={t('PayPal, Zelle y billeteras')} hint={t('No son cuentas bancarias: van en un solo CSV por lote.')}>
            <Select value={v.nonBankFormat ?? 'CSV'} onChange={(e) => set('nonBankFormat', e.target.value)}>
              {['CSV', 'NONE'].map((f) => <option key={f} value={f}>{t(FILE_FORMAT[f])}</option>)}
            </Select>
          </Field>
        </div>
      </div>

      <label className="flex items-start justify-between gap-4 rounded-xl border border-line p-4 text-sm">
        <span><b>{t('Pedir el código de verificación para descargar')}</b><span className="block text-muted">{t('Los archivos llevan los números de cuenta completos. Cada descarga queda en la auditoría.')}</span></span>
        <Switch checked={v.requireMfa !== false} onCheckedChange={(x) => set('requireMfa', x)} />
      </label>
      <Field label={t('Zona horaria de las fechas del archivo')} hint={t('Ej.: America/New_York. Las fechas de pago saltan sábados, domingos y los feriados bancarios de abajo.')}>
        <Input value={v.timezone ?? ''} onChange={(e) => set('timezone', e.target.value.trim())} />
      </Field>
      <Field label={t('Feriados bancarios')} hint={t('Una fecha por línea (AAAA-MM-DD), según el calendario de tu banco. Ej.: 2026-12-25.')}>
        <Textarea rows={4} value={(v.bankHolidays ?? []).join('\n')} onChange={(e) => set('bankHolidays', e.target.value.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean))} />
      </Field>
      <Field label={t('Datos que una hoja de cálculo leería como fórmula')} hint={t('Valores que empiezan por = + - @ en los archivos CSV. «Dejar fuera» no cambia los datos que recibe el banco.')}>
        <Select value={v.csvFormulaGuard ?? 'REJECT'} onChange={(e) => set('csvFormulaGuard', e.target.value)}>
          <option value="REJECT">{t('Dejar fuera el retiro hasta que se corrija (recomendado)')}</option>
          <option value="PREFIX">{t('Escribirlos con un apóstrofo delante (solo si una persona abre el archivo)')}</option>
        </Select>
      </Field>

      <details className="rounded-xl border border-line p-4">
        <summary className="cursor-pointer text-sm font-semibold">{t('NACHA (ACH): datos que te da tu banco')}</summary>
        <p className="mt-2 text-sm text-muted">{t('Tu banco te da estos datos cuando activa el servicio de pagos ACH (originación ACH). Sin ellos no se pueden descargar los archivos de las cuentas de EE. UU.')}</p>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <Field label={t('Ruta del banco destino (Immediate Destination)')} hint={t('Número de ruta (9 dígitos) del banco que recibe este archivo. Casi siempre es tu propio banco.')}><Input inputMode="numeric" value={nacha.immediateDestination ?? ''} onChange={(e) => setN('immediateDestination', digits(e.target.value, 9))} /></Field>
          <Field label={t('Nombre del banco destino')} hint={t('Nombre del banco que recibe el archivo, como lo escribe tu banco. Hasta 23 caracteres.')}><Input maxLength={23} value={nacha.immediateDestinationName ?? ''} onChange={(e) => setN('immediateDestinationName', e.target.value.toUpperCase())} /></Field>
          <Field label={t('Origen inmediato (Immediate Origin)')} hint={t('Identifica a quien envía el archivo. Lo asigna tu banco: 9 o 10 letras o números, a menudo 1 + tu EIN.')}><Input value={nacha.immediateOrigin ?? ''} onChange={(e) => setN('immediateOrigin', alnum(e.target.value, 10))} /></Field>
          <Field label={t('Nombre del ordenante')} hint={t('Nombre de quien envía el archivo (tu empresa), como lo tiene registrado tu banco. Hasta 23 caracteres.')}><Input maxLength={23} value={nacha.immediateOriginName ?? ''} onChange={(e) => setN('immediateOriginName', e.target.value.toUpperCase())} /></Field>
          <Field label={t('Nombre de la empresa (16)')} hint={t('Nombre de quien paga. Es el que ve la tienda en su estado de cuenta. Hasta 16 caracteres.')}><Input maxLength={16} value={nacha.companyName ?? ''} onChange={(e) => setN('companyName', e.target.value.toUpperCase())} /></Field>
          <Field label={t('Company ID')} hint={t('Código con que tu banco identifica a la empresa que paga: 10 letras o números, a menudo 1 + tu EIN. Lo da tu banco.')}><Input value={nacha.companyId ?? ''} onChange={(e) => setN('companyId', alnum(e.target.value, 10))} /></Field>
          <Field label={t('Ruta del banco ordenante (ODFI)')} hint={t('Ruta (9 dígitos) del banco que origina los pagos. Llénala solo si tu banco te da una distinta de la ruta del banco destino. Vacío = la misma.')}><Input inputMode="numeric" value={nacha.odfiRouting ?? ''} onChange={(e) => setN('odfiRouting', digits(e.target.value, 9))} /></Field>
          <Field label={t('Descripción en el extracto (10)')} hint={t('Palabra que acompaña el pago en el estado de cuenta de la tienda. Ej.: PAYOUT. Hasta 10 caracteres.')}><Input maxLength={10} value={nacha.companyEntryDescription ?? ''} onChange={(e) => setN('companyEntryDescription', e.target.value.toUpperCase())} /></Field>
          <Field label={t('Tipo de pago (código SEC)')} hint={t('CCD: pagos a cuentas de empresas. PPD: pagos a cuentas personales, con autorización del titular. Confírmalo con tu banco.')}>
            <Select value={nacha.secCode ?? 'CCD'} onChange={(e) => setN('secCode', e.target.value)}><option value="CCD">CCD</option><option value="PPD">PPD</option></Select>
          </Field>
          <Field label={t('Días hábiles hasta el pago')} hint={t('Días hábiles entre la descarga del archivo y la fecha en que el banco acredita el pago (fecha efectiva). Tu banco te dice el mínimo. De 0 a 5.')}><Input inputMode="numeric" value={String(nacha.effectiveDays ?? 1)} onChange={(e) => setN('effectiveDays', Number(digits(e.target.value, 1) || 0))} /></Field>
          <Field label={t('Fin de línea')} hint={t('Cómo se separan las líneas del archivo. Usa CRLF salvo que tu banco pida LF.')}><Select value={nacha.lineEnding ?? 'CRLF'} onChange={(e) => setN('lineEnding', e.target.value)}><option value="CRLF">CRLF (Windows)</option><option value="LF">LF</option></Select></Field>
        </div>
      </details>

      <details className="rounded-xl border border-line p-4">
        <summary className="cursor-pointer text-sm font-semibold">{t('ISO 20022 pain.001: cuenta de la empresa que paga')}</summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <Field label={t('Versión')}><Select value={pain.version ?? '001.001.03'} onChange={(e) => setP('version', e.target.value)}><option value="001.001.03">pain.001.001.03</option><option value="001.001.09">pain.001.001.09</option></Select></Field>
          <Field label={t('Nombre de quien inicia')}><Input maxLength={70} value={pain.initiatingPartyName ?? ''} onChange={(e) => setP('initiatingPartyName', e.target.value)} /></Field>
          <Field label={t('ID de quien inicia')} hint={t('Opcional: el que te asigne el banco.')}><Input maxLength={35} value={pain.initiatingPartyId ?? ''} onChange={(e) => setP('initiatingPartyId', e.target.value)} /></Field>
          <Field label={t('Titular de la cuenta ordenante')}><Input maxLength={70} value={pain.debtorName ?? ''} onChange={(e) => setP('debtorName', e.target.value)} /></Field>
          <Field label={t('País de la cuenta ordenante')}><Input maxLength={2} value={pain.debtorCountry ?? ''} onChange={(e) => setP('debtorCountry', e.target.value.toUpperCase().replace(/[^A-Z]/g, ''))} /></Field>
          <Field label={t('IBAN de la cuenta ordenante')} hint={t('Si tu cuenta no tiene IBAN (EE. UU.), usa el número de cuenta.')}><Input value={pain.debtorIban ?? ''} onChange={(e) => setP('debtorIban', alnum(e.target.value, 34))} /></Field>
          <Field label={t('Número de cuenta ordenante')}><Input value={pain.debtorAccount ?? ''} onChange={(e) => setP('debtorAccount', alnum(e.target.value, 34))} /></Field>
          <Field label={t('BIC del banco ordenante')}><Input value={pain.debtorBic ?? ''} onChange={(e) => setP('debtorBic', alnum(e.target.value, 11))} /></Field>
          <Field label={t('Quién paga las comisiones')}>
            <Select value={pain.chargeBearer ?? 'SHAR'} onChange={(e) => setP('chargeBearer', e.target.value)}>
              <option value="SHAR">{t('Compartidas (SHAR)')}</option><option value="DEBT">{t('NEXOVAX (DEBT)')}</option><option value="CRED">{t('La tienda (CRED)')}</option><option value="SLEV">{t('Según el servicio (SLEV, SEPA)')}</option>
            </Select>
          </Field>
          <Field label={t('Nivel de servicio')} hint={t('SEPA exige euros, comisiones SLEV e IBAN en las dos cuentas.')}>
            <Select value={pain.serviceLevel ?? ''} onChange={(e) => setP('serviceLevel', e.target.value)}>
              <option value="">{t('Sin indicar')}</option><option value="SEPA">SEPA</option><option value="URGP">{t('Urgente (URGP)')}</option><option value="NURG">{t('No urgente (NURG)')}</option>
            </Select>
          </Field>
          <Field label={t('Días hábiles hasta la ejecución')}><Input inputMode="numeric" value={String(pain.executionDays ?? 1)} onChange={(e) => setP('executionDays', Number(e.target.value.replace(/\D/g, '').slice(0, 2) || 0))} /></Field>
        </div>
        <div className="mt-3 grid gap-2">
          <label className="flex items-center justify-between gap-4 text-sm"><span>{t('Exigir IBAN en los países que lo usan')}</span><Switch checked={pain.requireIbanWhereUsed !== false} onCheckedChange={(x) => setP('requireIbanWhereUsed', x)} /></label>
          <label className="flex items-center justify-between gap-4 text-sm"><span>{t('Exigir el SWIFT/BIC del banco de la tienda')}</span><Switch checked={pain.requireCreditorBic !== false} onCheckedChange={(x) => setP('requireCreditorBic', x)} /></label>
        </div>
      </details>

      <details className="rounded-xl border border-line p-4">
        <summary className="cursor-pointer text-sm font-semibold">{t('Plantilla CSV para cuentas bancarias')}</summary>
        <CsvTemplate csv={csv} onChange={(x) => set('csv', x)} reset={[{ label: 'Restablecer columnas', columns: DEFAULT_COLUMNS }]} />
      </details>

      <details className="rounded-xl border border-line p-4">
        <summary className="cursor-pointer text-sm font-semibold">{t('Plantilla CSV para PayPal, Zelle y billeteras')}</summary>
        <p className="mt-2 text-sm text-muted">{t('Por defecto sigue el orden de PayPal Payouts: destinatario, monto, moneda, referencia y nota. Comprueba la plantilla vigente en tu cuenta de PayPal antes de subirla.')}</p>
        <CsvTemplate csv={nonBankCsv} onChange={(x) => set('nonBankCsv', x)} reset={[{ label: 'Plantilla PayPal Payouts', columns: PAYPAL_COLUMNS }, { label: 'Restablecer columnas', columns: DEFAULT_COLUMNS }]} />
      </details>
    </div>
  );
}
