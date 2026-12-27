'use client';
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, BookOpen, Building2, Coins, Plus, Share2, Store, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, put } from '@/lib/api';
import { t } from '@/lib/i18n';
import { keepEdited } from '@/lib/form-merge';
import { commissionsGaps, companyGaps, faqGaps, sellerHelpGaps, type LanguageGap } from '@/lib/language-gaps';
import { useUnsavedChanges } from '@/lib/unsaved-changes';
import { useLanguageCheck } from '@/components/admin/language-gaps';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Switch } from '@/components/ui/misc';
import { SOCIAL_ICONS, SOCIAL_NAMES } from '@/components/layout/social-icons';

type Faq = { q: string; a: string; [k: string]: string | undefined };
type Section = { title: string; body: string; [k: string]: string | undefined };
type Commissions = { body: string; bodyEn?: string; bodyFr?: string; bodyHt?: string; bodyPt?: string; showRate: boolean; showPayoutMinimum: boolean };
type Lang = 'En' | 'Fr' | 'Ht' | 'Pt';
const LANGS: [Lang, string][] = [['En', 'English'], ['Fr', 'Français'], ['Ht', 'Kreyòl ayisyen'], ['Pt', 'Português (Brasil)']];
type Social = { network: string; url: string };
type Company = { legalName: string; jurisdiction: string; address: string; registrationNumber: string; taxId?: string; legalRepresentative?: string; phone: string; supportHours: string; footerText: string; [k: string]: string | undefined };
const EMPTY_COMPANY: Company = { legalName: '', jurisdiction: '', address: '', registrationNumber: '', phone: '', supportHours: '', footerText: '' };

/** The five parts of this page, each saved with its own button. */
const partsOf = (settings: Record<string, any>) => ({
  faq: (settings['help.faq'] ?? []) as Faq[],
  sellers: (settings['help.sellers']?.sections ?? []) as Section[],
  com: (settings['help.commissions'] ?? { body: '', showRate: true, showPayoutMinimum: true }) as Commissions,
  social: (settings['social.links'] ?? []) as Social[],
  company: { ...EMPTY_COMPANY, ...(settings['company.info'] ?? {}) } as Company,
});
type Parts = ReturnType<typeof partsOf>;

const move = <T,>(list: T[], i: number, d: number) => {
  const j = i + d;
  if (j < 0 || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
};

function RowTools({ i, n, onMove, onRemove }: { i: number; n: number; onMove: (d: number) => void; onRemove: () => void }) {
  return (
    <div className="flex gap-1">
      <Button variant="ghost" size="icon" disabled={i === 0} onClick={() => onMove(-1)} aria-label={t('Subir')}><ArrowUp /></Button>
      <Button variant="ghost" size="icon" disabled={i === n - 1} onClick={() => onMove(1)} aria-label={t('Bajar')}><ArrowDown /></Button>
      <Button variant="ghost" size="icon" className="text-red-600" onClick={onRemove} aria-label={t('Eliminar')}><Trash2 /></Button>
    </div>
  );
}

/** Admin: help center (FAQ, seller guide, commissions text), company data for the footer and footer social links. */
export function HelpEditor({ settings }: { settings: Record<string, any> }) {
  const qc = useQueryClient();
  const [initial] = useState(() => partsOf(settings));
  const [faq, setFaq] = useState(initial.faq);
  const [sections, setSections] = useState(initial.sellers);
  const [com, setCom] = useState(initial.com);
  const [social, setSocial] = useState(initial.social);
  const [company, setCompany] = useState(initial.company);
  const base = useRef<Parts>(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [lang, setLang] = useState<Lang>('En');
  const languages = useLanguageCheck();
  const langName = LANGS.find((x) => x[0] === lang)![1];
  // Saving one part loads the settings again: the parts still being edited keep what was typed.
  useEffect(() => {
    const from = base.current;
    const next = partsOf(settings);
    base.current = next;
    setFaq((cur) => keepEdited(from.faq, cur, next.faq));
    setSections((cur) => keepEdited(from.sellers, cur, next.sellers));
    setCom((cur) => keepEdited(from.com, cur, next.com));
    setSocial((cur) => keepEdited(from.social, cur, next.social));
    setCompany((cur) => keepEdited(from.company, cur, next.company));
  }, [settings]);
  const co = (k: string, v: string) => setCompany({ ...company, [k]: v });
  const now: Parts = { faq, sellers: sections, com, social, company };
  const PATCH: Record<keyof Parts, Record<string, unknown>> = { faq: { 'help.faq': faq }, sellers: { 'help.sellers': { sections } }, com: { 'help.commissions': com }, social: { 'social.links': social }, company: { 'company.info': company } };
  const GAPS: Record<keyof Parts, () => LanguageGap[]> = { faq: () => faqGaps(faq), sellers: () => sellerHelpGaps(sections), com: () => commissionsGaps(com), social: () => [], company: () => companyGaps(company) };
  const save = (keys: (keyof Parts)[], done?: () => void) => languages.check(keys.flatMap((k) => GAPS[k]()), async () => {
    setBusy(keys[0]);
    try {
      await put('/admin/settings', { settings: Object.assign({}, ...keys.map((k) => PATCH[k])) });
      base.current = { ...base.current, ...Object.fromEntries(keys.map((k) => [k, now[k]])) };
      qc.invalidateQueries({ queryKey: ['admin-settings'] });
      qc.invalidateQueries({ queryKey: ['public-config'] });
      toast.success(t('Cambios guardados. Ya se ven en el sitio.'));
      done?.();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  });
  const stored = partsOf(settings);
  const edited = (Object.keys(now) as (keyof Parts)[]).filter((k) => JSON.stringify(now[k]) !== JSON.stringify(stored[k]));
  useUnsavedChanges({ dirty: edited.length > 0, where: [t('Ayuda y redes')], save: (done) => save(edited, done) });
  const used = new Set(social.map((s) => s.network));
  return (
    <>
      {languages.dialog}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-white p-3 text-sm" data-help-lang>
        <span className="font-semibold">{t('Traducción que editas')}:</span>
        {LANGS.map(([l, n]) => <Button key={l} size="sm" variant={lang === l ? 'primary' : 'outline'} onClick={() => setLang(l)} data-help-lang-btn={l}>{n}</Button>)}
        <span className="text-xs text-muted">{t('Si dejas una traducción vacía, se usa la traducción automática (cuando el texto es el original) o el inglés.')}</span>
      </div>
      <Card data-help-faq>
        <CardHeader icon={<BookOpen />} title={t('Preguntas frecuentes')} subtitle={t('Se muestran en /ayuda#faq. Las traducciones son opcionales.')} />
        <div className="space-y-3 p-5">
          {faq.map((f, i) => (
            <div key={i} className="rounded-xl border border-line p-4" data-faq-row>
              <div className="flex items-start gap-2">
                <div className="grid grid-cols-1 flex-1 gap-3 lg:grid-cols-2">
                  <Field label={`${t('Pregunta')} ${i + 1}`} required><Input value={f.q} maxLength={200} onChange={(e) => setFaq(faq.map((x, j) => (j === i ? { ...x, q: e.target.value } : x)))} /></Field>
                  <Field label={`${t('Pregunta')} (${langName})`}><Input value={f[`q${lang}`] ?? ''} maxLength={200} onChange={(e) => setFaq(faq.map((x, j) => (j === i ? { ...x, [`q${lang}`]: e.target.value } : x)))} data-faq-tr-q /></Field>
                  <Field label={t('Respuesta')} required><Textarea rows={3} value={f.a} maxLength={2000} onChange={(e) => setFaq(faq.map((x, j) => (j === i ? { ...x, a: e.target.value } : x)))} /></Field>
                  <Field label={`${t('Respuesta')} (${langName})`}><Textarea rows={3} value={f[`a${lang}`] ?? ''} maxLength={2000} onChange={(e) => setFaq(faq.map((x, j) => (j === i ? { ...x, [`a${lang}`]: e.target.value } : x)))} data-faq-tr-a /></Field>
                </div>
                <RowTools i={i} n={faq.length} onMove={(d) => setFaq(move(faq, i, d))} onRemove={() => setFaq(faq.filter((_, j) => j !== i))} />
              </div>
            </div>
          ))}
          <div className="flex justify-between gap-2">
            <Button variant="outline" size="sm" disabled={faq.length >= 40} onClick={() => setFaq([...faq, { q: '', a: '' }])} data-faq-add><Plus /> {t('Agregar pregunta')}</Button>
            <Button loading={busy === 'faq'} onClick={() => save(['faq'])} data-faq-save>{t('Guardar preguntas')}</Button>
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader icon={<Store />} title={t('Ayuda para vendedores')} subtitle={t('Se muestra en /ayuda#vendedores.')} />
        <div className="space-y-3 p-5">
          {sections.map((x, i) => (
            <div key={i} className="rounded-xl border border-line p-4">
              <div className="flex items-start gap-2">
                <div className="grid grid-cols-1 flex-1 gap-3 lg:grid-cols-2">
                  <Field label={`${t('Título')} ${i + 1}`} required><Input value={x.title} maxLength={120} onChange={(e) => setSections(sections.map((s, j) => (j === i ? { ...s, title: e.target.value } : s)))} /></Field>
                  <Field label={`${t('Título')} (${langName})`}><Input value={x[`title${lang}`] ?? ''} maxLength={120} onChange={(e) => setSections(sections.map((s, j) => (j === i ? { ...s, [`title${lang}`]: e.target.value } : s)))} /></Field>
                  <Field label={t('Texto')} required><Textarea rows={3} value={x.body} maxLength={3000} onChange={(e) => setSections(sections.map((s, j) => (j === i ? { ...s, body: e.target.value } : s)))} /></Field>
                  <Field label={`${t('Texto')} (${langName})`}><Textarea rows={3} value={x[`body${lang}`] ?? ''} maxLength={3000} onChange={(e) => setSections(sections.map((s, j) => (j === i ? { ...s, [`body${lang}`]: e.target.value } : s)))} /></Field>
                </div>
                <RowTools i={i} n={sections.length} onMove={(d) => setSections(move(sections, i, d))} onRemove={() => setSections(sections.filter((_, j) => j !== i))} />
              </div>
            </div>
          ))}
          <div className="flex justify-between gap-2">
            <Button variant="outline" size="sm" disabled={sections.length >= 12} onClick={() => setSections([...sections, { title: '', body: '' }])}><Plus /> {t('Agregar sección')}</Button>
            <Button loading={busy === 'sellers'} onClick={() => save(['sellers'])}>{t('Guardar ayuda para vendedores')}</Button>
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader icon={<Coins />} title={t('Comisiones y pagos a vendedores')} subtitle={t('Se muestra en /ayuda#comisiones. La comisión y el retiro mínimo salen de la configuración vigente.')} />
        <div className="space-y-4 p-5">
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <Field label={t('Texto')} required><Textarea rows={4} value={com.body} maxLength={3000} onChange={(e) => setCom({ ...com, body: e.target.value })} data-commissions-body /></Field>
            <Field label={`${t('Texto')} (${langName})`}><Textarea rows={4} value={(com as any)[`body${lang}`] ?? ''} maxLength={3000} onChange={(e) => setCom({ ...com, [`body${lang}`]: e.target.value })} /></Field>
          </div>
          <div className="flex flex-wrap gap-6 text-sm">
            <label className="flex items-center gap-2"><Switch checked={com.showRate} onCheckedChange={(v) => setCom({ ...com, showRate: v })} /> {t('Mostrar la comisión vigente')}</label>
            <label className="flex items-center gap-2"><Switch checked={com.showPayoutMinimum} onCheckedChange={(v) => setCom({ ...com, showPayoutMinimum: v })} /> {t('Mostrar el retiro mínimo')}</label>
          </div>
          <div className="flex justify-end"><Button loading={busy === 'com'} onClick={() => save(['com'])} data-commissions-save>{t('Guardar comisiones')}</Button></div>
        </div>
      </Card>

      <Card data-company-editor>
        <CardHeader icon={<Building2 />} title={t('Empresa y pie de página')} subtitle={t('Datos legales y de contacto que se muestran en el pie de página y en /sobre-nosotros. Los campos vacíos no se muestran. El correo de soporte se edita en Configuración → General.')} />
        <div className="space-y-4 p-5">
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <Field label={t('Razón social')}><Input value={company.legalName} maxLength={120} placeholder={t('Ej. NEXOVAX LLC')} onChange={(e) => co('legalName', e.target.value)} data-company-legal-name /></Field>
            <Field label={t('Constituida en (jurisdicción)')}><Input value={company.jurisdiction} maxLength={120} placeholder={t('Ej. Pensilvania, Estados Unidos')} onChange={(e) => co('jurisdiction', e.target.value)} /></Field>
            <Field label={t('Domicilio legal')}><Input value={company.address} maxLength={300} placeholder={t('Calle, ciudad, estado, código postal, país')} onChange={(e) => co('address', e.target.value)} /></Field>
            <Field label={t('Número de registro')} hint={t('(opcional)')}><Input value={company.registrationNumber} maxLength={60} onChange={(e) => co('registrationNumber', e.target.value)} /></Field>
            <Field label={t('Identificación fiscal')} hint={t('(opcional)')}><Input value={company.taxId ?? ''} maxLength={40} placeholder={t('EIN, NIF, RFC, RNC…')} onChange={(e) => co('taxId', e.target.value)} /></Field>
            <Field label={t('Representante legal')} hint={t('(opcional)')}><Input value={company.legalRepresentative ?? ''} maxLength={120} onChange={(e) => co('legalRepresentative', e.target.value)} /></Field>
            <Field label={t('Teléfono de soporte')} hint={t('(opcional)')}><Input value={company.phone} maxLength={40} placeholder="+1 717 555 0100" onChange={(e) => co('phone', e.target.value)} /></Field>
            <Field label={t('Horario de atención')}><Input value={company.supportHours} maxLength={160} placeholder={t('Ej. Lunes a viernes, 9:00–18:00 (hora del Este)')} onChange={(e) => co('supportHours', e.target.value)} data-company-hours /></Field>
            <Field label={`${t('Horario de atención')} (${langName})`}><Input value={company[`supportHours${lang}`] ?? ''} maxLength={160} onChange={(e) => co(`supportHours${lang}`, e.target.value)} /></Field>
            <Field label={t('Texto del pie de página')} hint={t('Vacío = texto predeterminado')}><Textarea rows={3} value={company.footerText} maxLength={400} onChange={(e) => co('footerText', e.target.value)} /></Field>
            <Field label={`${t('Texto del pie de página')} (${langName})`}><Textarea rows={3} value={company[`footerText${lang}`] ?? ''} maxLength={400} onChange={(e) => co(`footerText${lang}`, e.target.value)} /></Field>
          </div>
          <div className="flex justify-end"><Button loading={busy === 'company'} onClick={() => save(['company'])} data-company-save>{t('Guardar datos de la empresa')}</Button></div>
        </div>
      </Card>

      <Card data-social-editor>
        <CardHeader icon={<Share2 />} title={t('Redes sociales')} subtitle={t('Íconos de «Síguenos» en el pie de página. Si no agregas ninguna, la sección no se muestra.')} />
        <div className="space-y-3 p-5">
          {social.map((l, i) => (
            <div key={i} className="flex flex-wrap items-end gap-3 rounded-xl border border-line p-3" data-social-row>
              <span className="grid size-10 place-items-center rounded-lg bg-surface text-brand-700">{SOCIAL_ICONS[l.network]}</span>
              <Field label={t('Red')} className="w-44">
                <Select value={l.network} onChange={(e) => setSocial(social.map((x, j) => (j === i ? { ...x, network: e.target.value } : x)))} data-social-network>
                  {Object.keys(SOCIAL_NAMES).filter((n) => n === l.network || !used.has(n)).map((n) => <option key={n} value={n}>{SOCIAL_NAMES[n]}</option>)}
                </Select>
              </Field>
              <Field label={t('Enlace del perfil')} className="min-w-[240px] flex-1"><Input value={l.url} placeholder="https://" onChange={(e) => setSocial(social.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))} data-social-url /></Field>
              <RowTools i={i} n={social.length} onMove={(d) => setSocial(move(social, i, d))} onRemove={() => setSocial(social.filter((_, j) => j !== i))} />
            </div>
          ))}
          <div className="flex justify-between gap-2">
            <Button variant="outline" size="sm" disabled={social.length >= Object.keys(SOCIAL_NAMES).length}
              onClick={() => setSocial([...social, { network: Object.keys(SOCIAL_NAMES).find((n) => !used.has(n))!, url: '' }])} data-social-add><Plus /> {t('Agregar red social')}</Button>
            <Button loading={busy === 'social'} onClick={() => save(['social'])} data-social-save>{t('Guardar redes sociales')}</Button>
          </div>
        </div>
      </Card>
    </>
  );
}
