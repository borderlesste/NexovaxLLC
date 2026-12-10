'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, FileSignature, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, post } from '@/lib/api';
import { t } from '@/lib/i18n';
import { cn, fmtDate, money, num } from '@/lib/utils';
import { PageHeader } from '@/components/layout/dashboard-shell';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field, Input, Select } from '@/components/ui/input';
import { Checkbox, ErrorBox, PageLoader } from '@/components/ui/misc';
import { CountrySelect } from '@/components/shop/geo-fields';
import { FATCA_LABEL, FORM_LABEL, FORM_STATUS, TIN_LABEL, W8BENE_CLASSIFICATION_LABEL, W9_CLASSIFICATION_LABEL } from '@/components/finance/tax-labels';

type FormType = 'W9' | 'W8BEN' | 'W8BENE';

const EMPTY = {
  name: '', businessName: '', taxClassification: '', fatcaStatus: '', countryCode: '', addressLine1: '', addressLine2: '', city: '', region: '', postalCode: '',
  addressCountryCode: '', tinType: '', tin: '', usTinType: '', usTin: '', birthDate: '', backupWithholding: false, signerName: '', signerCapacity: '', certify: false,
};

/**
 * Vendedor → Finanzas → Datos fiscales: the store signs its US tax form (W-9 if it is a US person,
 * W-8BEN / W-8BEN-E otherwise). The taxpayer number is encrypted by the API and never shown again in full.
 */
export default function TaxFormPage() {
  const q = useQuery({ queryKey: ['seller-tax-form'], queryFn: () => get('/seller/tax-form') });
  const [editing, setEditing] = useState(false);
  const [usPerson, setUsPerson] = useState<boolean | null>(null);
  const [entity, setEntity] = useState<boolean | null>(null);
  const [f, setF] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  if (q.isLoading) return <PageLoader />;
  if (q.isError || !q.data) return <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  const d = q.data;
  const type: FormType | null = usPerson === true ? 'W9' : usPerson === false && entity != null ? (entity ? 'W8BENE' : 'W8BEN') : null;
  const set = (k: keyof typeof EMPTY, v: any) => setF((x) => ({ ...x, [k]: v }));
  const st = FORM_STATUS[d.status] ?? FORM_STATUS.MISSING;
  const pctOf = (a: number, b: number) => (b > 0 ? Math.min(100, Math.round((a / b) * 100)) : 0);
  const start = () => {
    setF({ ...EMPTY, name: '', signerName: '' });
    setUsPerson(null);
    setEntity(null);
    setEditing(true);
  };
  const submit = async () => {
    if (!type) return;
    setBusy(true);
    try {
      await post('/seller/tax-form', {
        formType: type,
        name: f.name,
        businessName: f.businessName || undefined,
        taxClassification: f.taxClassification || undefined,
        fatcaStatus: type === 'W8BENE' ? f.fatcaStatus : undefined,
        countryCode: type === 'W9' ? undefined : f.countryCode,
        addressLine1: f.addressLine1,
        addressLine2: f.addressLine2 || undefined,
        city: f.city,
        region: f.region || undefined,
        postalCode: f.postalCode || undefined,
        addressCountryCode: f.addressCountryCode,
        tinType: type === 'W9' ? f.tinType : 'FOREIGN',
        tin: f.tin,
        usTinType: type !== 'W9' && f.usTin ? f.usTinType || (type === 'W8BEN' ? 'SSN' : 'EIN') : undefined,
        usTin: type !== 'W9' && f.usTin ? f.usTin : undefined,
        birthDate: type === 'W8BEN' ? f.birthDate : undefined,
        backupWithholding: type === 'W9' ? f.backupWithholding : undefined,
        signerName: f.signerName,
        signerCapacity: type === 'W8BENE' ? f.signerCapacity : undefined,
        certify: f.certify,
      });
      toast.success(t('Formulario firmado. El equipo lo revisará.'));
      setEditing(false);
      q.refetch();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const form = d.form;
  return (
    <>
      <PageHeader crumbs={[{ label: t('Mi tienda') }, { label: t('Finanzas'), href: '/vendedor/finanzas' }, { label: t('Datos fiscales') }]} title={t('Datos fiscales')}
        description={t('NEXOVAX LLC cobra tus ventas y te paga desde EE. UU., por eso el IRS nos pide saber si eres una persona o empresa estadounidense.')} />

      {!d.canWithdraw && !editing && (
        <Card className="mb-5 border-amber-200 bg-amber-50 p-5 text-sm" data-tax-form-required>
          <div className="flex flex-wrap items-start gap-3">
            <AlertTriangle className="mt-0.5 size-5 text-amber-600" />
            <p className="min-w-0 flex-1 text-amber-900">
              {d.status === 'SUBMITTED' ? t('Tus datos fiscales están en revisión: podrás retirar cuando el equipo los apruebe.')
                : d.status === 'EXPIRED' ? t('Tu formulario W-8 venció: fírmalo de nuevo para poder retirar.')
                : t('Necesitas firmar tu formulario fiscal para poder retirar tu dinero.')}
            </p>
          </div>
        </Card>
      )}

      {d.rejected && !editing && (
        <Card className="mb-5 border-red-200 bg-red-50 p-5 text-sm" data-tax-form-rejected>
          <p className="font-semibold text-red-800">{t('El equipo no aprobó tu último formulario')}</p>
          <p className="mt-1 text-red-900/80">{d.rejected.note}</p>
        </Card>
      )}

      {!editing && (
        <div className="grid gap-5 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader icon={<FileSignature />} title={t('Tu formulario')} action={<Badge tone={st.tone}>{t(st.label)}</Badge>} />
            {form ? (
              <dl className="grid gap-x-6 gap-y-3 p-5 text-sm sm:grid-cols-2">
                <div><dt className="text-muted">{t('Formulario')}</dt><dd className="font-semibold">{FORM_LABEL[form.formType]} <span className="font-normal text-muted">({form.revision})</span></dd></div>
                <div><dt className="text-muted">{t('Nombre')}</dt><dd className="font-semibold">{form.name}{form.businessName ? ` · ${form.businessName}` : ''}</dd></div>
                <div><dt className="text-muted">{t('Número fiscal')}</dt><dd className="font-mono">{t(TIN_LABEL[form.tinType])} {form.tinMasked}</dd></div>
                <div><dt className="text-muted">{t('Firmado')}</dt><dd>{fmtDate(form.signedAt)} · {form.signerName}</dd></div>
                {form.expiresAt && <div><dt className="text-muted">{t('Vence')}</dt><dd>{fmtDate(form.expiresAt)}</dd></div>}
                {form.reviewedAt && <div><dt className="text-muted">{t('Revisado')}</dt><dd>{fmtDate(form.reviewedAt)}</dd></div>}
              </dl>
            ) : (
              <p className="p-5 text-sm text-muted">{t('Todavía no has firmado tu formulario fiscal.')}</p>
            )}
            <div className="border-t border-line p-5">
              <Button onClick={start}><FileSignature /> {form ? t('Firmar un formulario nuevo') : t('Firmar mi formulario')}</Button>
              {form && <p className="mt-2 text-xs text-muted">{t('Si cambian tus datos (nombre, dirección, número o país), firma un formulario nuevo en los próximos 30 días. El anterior queda reemplazado.')}</p>}
            </div>
          </Card>
          <Card>
            <CardHeader icon={<ShieldCheck />} title={t('Ventas de {a}', { a: d.year })} subtitle={t('Lo que cuenta para el formulario 1099-K')} />
            <div className="grid gap-4 p-5 text-sm">
              <Meter label={t('Monto bruto')} value={money(d.yearToDate.gross, d.yearToDate.currency)} of={money(d.thresholds.amount, d.yearToDate.currency)} pct={pctOf(Number(d.yearToDate.gross), d.thresholds.amount)} />
              <Meter label={t('Transacciones')} value={num(d.yearToDate.transactions)} of={num(d.thresholds.transactions)} pct={pctOf(d.yearToDate.transactions, d.thresholds.transactions)} />
              <p className="text-xs text-muted">{t('Si eres una persona o empresa de EE. UU. y superas ambos límites en el año, te enviaremos el formulario 1099-K y lo informaremos al IRS. Si tienes un W-8 válido no se informa.')}</p>
            </div>
          </Card>
        </div>
      )}

      {editing && (
        <Card data-tax-form-editor>
          <CardHeader icon={<FileSignature />} title={t('Firmar formulario fiscal')} subtitle={t('Toma 3 minutos. Tu número fiscal se guarda cifrado y nadie lo ve completo, salvo el equipo de finanzas cuando presenta los formularios al IRS.')} />
          <div className="grid gap-5 p-5">
            <Question label={t('¿Eres ciudadano o residente de EE. UU., o una empresa constituida en EE. UU.?')} value={usPerson} onChange={(v) => { setUsPerson(v); setEntity(null); }} yes={t('Sí, soy de EE. UU.')} no={t('No, soy de otro país')} />
            {usPerson === false && <Question label={t('¿Firmas como persona o como empresa?')} value={entity} onChange={setEntity} yes={t('Como empresa')} no={t('Como persona')} />}

            {type && (
              <>
                <p className="rounded-xl bg-brand-50 p-3 text-sm text-brand-800">{t('Te corresponde el formulario {a}.', { a: FORM_LABEL[type] })}{' '}
                  {type === 'W9' ? t('Es el formulario para personas y empresas de EE. UU.') : t('Certifica que no eres una persona de EE. UU.; vence el 31 de diciembre del tercer año después de firmarlo.')}</p>

                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label={type === 'W8BENE' ? t('Nombre legal de la empresa') : t('Nombre completo (como en tu declaración de impuestos)')} required>
                    <Input value={f.name} maxLength={120} onChange={(e) => set('name', e.target.value)} />
                  </Field>
                  {type === 'W9' && (
                    <Field label={t('Nombre comercial (si es distinto)')}>
                      <Input value={f.businessName} maxLength={120} onChange={(e) => set('businessName', e.target.value)} />
                    </Field>
                  )}
                  {type === 'W9' && (
                    <Field label={t('Clasificación fiscal')} required>
                      <Select value={f.taxClassification} onChange={(e) => set('taxClassification', e.target.value)}>
                        <option value="">{t('Elige una opción')}</option>
                        {Object.entries(W9_CLASSIFICATION_LABEL).map(([k, v]) => <option key={k} value={k}>{t(v)}</option>)}
                      </Select>
                    </Field>
                  )}
                  {type === 'W8BENE' && (
                    <>
                      <Field label={t('Tipo de entidad')} required>
                        <Select value={f.taxClassification} onChange={(e) => set('taxClassification', e.target.value)}>
                          <option value="">{t('Elige una opción')}</option>
                          {Object.entries(W8BENE_CLASSIFICATION_LABEL).map(([k, v]) => <option key={k} value={k}>{t(v)}</option>)}
                        </Select>
                      </Field>
                      <Field label={t('Estado FATCA')} required hint={t('Si tu empresa vende productos, normalmente es «NFFE activa».')}>
                        <Select value={f.fatcaStatus} onChange={(e) => set('fatcaStatus', e.target.value)}>
                          <option value="">{t('Elige una opción')}</option>
                          {Object.entries(FATCA_LABEL).map(([k, v]) => <option key={k} value={k}>{t(v)}</option>)}
                        </Select>
                      </Field>
                    </>
                  )}
                  {type !== 'W9' && (
                    <CountrySelect label={type === 'W8BEN' ? t('País de ciudadanía') : t('País donde se constituyó la empresa')} value={f.countryCode} onChange={(v) => set('countryCode', v)} required />
                  )}
                  {type === 'W8BEN' && (
                    <Field label={t('Fecha de nacimiento')} required>
                      <Input type="date" value={f.birthDate} onChange={(e) => set('birthDate', e.target.value)} />
                    </Field>
                  )}
                </div>

                <div>
                  <p className="text-sm font-semibold">{type === 'W9' ? t('Dirección') : t('Dirección de residencia permanente')}</p>
                  {type !== 'W9' && <p className="text-xs text-muted">{t('La de tu país de residencia fiscal: no uses un apartado postal ni una dirección en EE. UU.')}</p>}
                  <div className="mt-2 grid gap-4 sm:grid-cols-2">
                    <Field label={t('Calle y número')} required className="sm:col-span-2"><Input value={f.addressLine1} maxLength={200} onChange={(e) => set('addressLine1', e.target.value)} /></Field>
                    <Field label={t('Apartamento, suite, etc.')} className="sm:col-span-2"><Input value={f.addressLine2} maxLength={200} onChange={(e) => set('addressLine2', e.target.value)} /></Field>
                    <Field label={t('Ciudad')} required><Input value={f.city} maxLength={100} onChange={(e) => set('city', e.target.value)} /></Field>
                    <Field label={type === 'W9' ? t('Estado') : t('Estado o provincia')}><Input value={f.region} maxLength={60} onChange={(e) => set('region', e.target.value)} placeholder={type === 'W9' ? 'PA' : ''} /></Field>
                    <Field label={t('Código postal')}><Input value={f.postalCode} maxLength={20} onChange={(e) => set('postalCode', e.target.value)} /></Field>
                    <CountrySelect label={t('País')} value={f.addressCountryCode} onChange={(v) => set('addressCountryCode', v)} required />
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  {type === 'W9' ? (
                    <>
                      <Field label={t('Tipo de número')} required>
                        <Select value={f.tinType} onChange={(e) => set('tinType', e.target.value)}>
                          <option value="">{t('Elige una opción')}</option>
                          <option value="SSN">{t('SSN (número de Seguro Social)')}</option>
                          <option value="ITIN">{t('ITIN (número de contribuyente individual)')}</option>
                          <option value="EIN">{t('EIN (número de empleador, para empresas)')}</option>
                        </Select>
                      </Field>
                      <Field label={t('Número')} required hint={t('9 dígitos.')}>
                        <Input value={f.tin} inputMode="numeric" autoComplete="off" maxLength={11} onChange={(e) => set('tin', e.target.value)} />
                      </Field>
                    </>
                  ) : (
                    <>
                      <Field label={t('Número de identificación fiscal de tu país')} required hint={t('El que usas para tus impuestos en tu país (por ejemplo, NIF, RNC, CUIT o RFC).')}>
                        <Input value={f.tin} autoComplete="off" maxLength={40} onChange={(e) => set('tin', e.target.value)} />
                      </Field>
                      <Field label={type === 'W8BEN' ? t('SSN o ITIN de EE. UU. (si tienes)') : t('EIN de EE. UU. (si tiene)')}>
                        <Input value={f.usTin} inputMode="numeric" autoComplete="off" maxLength={11} onChange={(e) => set('usTin', e.target.value)} />
                      </Field>
                      {type === 'W8BEN' && f.usTin && (
                        <Field label={t('Tipo de número de EE. UU.')}>
                          <Select value={f.usTinType || 'SSN'} onChange={(e) => set('usTinType', e.target.value)}><option value="SSN">SSN</option><option value="ITIN">ITIN</option></Select>
                        </Field>
                      )}
                    </>
                  )}
                </div>

                {type === 'W9' && (
                  <Checkbox checked={f.backupWithholding} onChange={(v) => set('backupWithholding', v)} label={t('El IRS me notificó que estoy sujeto a retención de respaldo (backup withholding). Marca esta casilla solo si recibiste esa notificación.')} />
                )}

                <div>
                  <p className="text-sm font-semibold">{t('Certificación')}</p>
                  <p className="text-xs text-muted">{t('Texto oficial del IRS en inglés. Al firmar lo declaras bajo pena de perjurio.')}</p>
                  <pre className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap rounded-xl border border-line bg-gray-50 p-4 text-xs leading-relaxed" lang="en" translate="no">{d.certifications[type]}</pre>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label={t('Firma: escribe tu nombre completo')} required><Input value={f.signerName} maxLength={120} onChange={(e) => set('signerName', e.target.value)} /></Field>
                  {type === 'W8BENE' && <Field label={t('Tu cargo en la empresa')} required><Input value={f.signerCapacity} maxLength={80} onChange={(e) => set('signerCapacity', e.target.value)} /></Field>}
                </div>
                <Checkbox checked={f.certify} onChange={(v) => set('certify', v)} label={t('Acepto la certificación anterior y firmo este formulario electrónicamente.')} />
              </>
            )}
          </div>
          <div className="flex flex-wrap justify-end gap-2 border-t border-line p-5">
            <Button variant="secondary" onClick={() => setEditing(false)}>{t('Cancelar')}</Button>
            <Button onClick={submit} loading={busy} disabled={!type || !f.certify || !f.signerName.trim() || !f.name.trim() || !f.tin.trim() || !f.addressCountryCode}><CheckCircle2 /> {t('Firmar y enviar')}</Button>
          </div>
        </Card>
      )}
    </>
  );
}

function Meter({ label, value, of, pct }: { label: string; value: string; of: string; pct: number }) {
  return (
    <div>
      <div className="flex justify-between"><span className="text-muted">{label}</span><span><b>{value}</b> <span className="text-muted">/ {of}</span></span></div>
      <div className="mt-1 h-2 overflow-hidden rounded-full bg-gray-100"><div className={cn('h-full rounded-full', pct >= 80 ? 'bg-amber-500' : 'bg-brand-500')} style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

function Question({ label, value, onChange, yes, no }: { label: string; value: boolean | null; onChange: (v: boolean) => void; yes: string; no: string }) {
  return (
    <div>
      <p className="text-sm font-semibold">{label}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="button" variant={value === true ? 'primary' : 'secondary'} onClick={() => onChange(true)}>{yes}</Button>
        <Button type="button" variant={value === false ? 'primary' : 'secondary'} onClick={() => onChange(false)}>{no}</Button>
      </div>
    </div>
  );
}
