'use client';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Copy, Save, Settings } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, put } from '@/lib/api';
import { sameValues } from '@/lib/form-merge';
import { countryName, t } from '@/lib/i18n';
import { useUnsavedChanges } from '@/lib/unsaved-changes';
import { byLocale, TEXT_LANGS } from '@/lib/language-gaps';
import { useLanguageCheck } from '@/components/admin/language-gaps';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input, Textarea } from '@/components/ui/input';
import { Checkbox, Switch } from '@/components/ui/misc';

/** Admin → Hubs → Ajustes (setting hubs.program). Ranges are enforced by the API (backend/src/hubs/hub-program.ts). */
export function HubSettings({ overview }: { overview: any }) {
  const qc = useQueryClient();
  const [v, setV] = useState<any>(overview.program);
  const [busy, setBusy] = useState(false);
  const { check, dialog } = useLanguageCheck();
  useEffect(() => setV(overview.program), [overview.program]);
  const open: string[] = v.applicationCountries;
  const wasOpen = overview.program.applicationCountries.length > 0;
  const [, textMax] = overview.limits.declaration as [number, number];
  const save = async (done?: () => void) => {
    setBusy(true);
    try {
      await put('/admin/settings', { settings: { 'hubs.program': { ...v, maxPackageValue: Number(v.maxPackageValue), maxHeldValue: Number(v.maxHeldValue) } } });
      await Promise.all([qc.invalidateQueries({ queryKey: ['admin-hubs-overview'] }), qc.invalidateQueries({ queryKey: ['admin-settings'] }), qc.invalidateQueries({ queryKey: ['my-hub'] })]);
      toast.success(t('Configuración guardada.'));
      done?.();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  useUnsavedChanges({ dirty: !sameValues(v, overview.program), where: [t('Ajustes de los Hubs')], save: (done) => check(byLocale(v.declaration, 'Declaración que acepta quien solicita'), () => save(done)) });
  const link = `${typeof window === 'undefined' ? '' : window.location.origin}/cuenta/hub`;
  return (
    <Card data-hub-settings>
      <CardHeader icon={<Settings />} title={t('Ajustes de los Hubs')} subtitle={t('Quién puede solicitarlo, qué se le pide y con qué límites empieza.')} />
      <div className="grid gap-6 p-5 md:grid-cols-2">
        <div className="md:col-span-2">
          <p className="font-semibold">{t('Países que aceptan solicitudes')}</p>
          <p className="text-sm text-muted">{t('Sin ningún país marcado, nadie ve ni puede enviar solicitudes. Los Hubs que ya existen no cambian.')}</p>
          <div className="mt-3 flex flex-wrap gap-6">
            {overview.countries.map((c: string) => (
              <Checkbox key={c} checked={open.includes(c)} label={countryName(c)} onChange={(on) => setV({ ...v, applicationCountries: overview.countries.filter((x: string) => (x === c ? on : open.includes(x))) })} />
            ))}
          </div>
          {open.length > 0 && !wasOpen && (
            <p className="mt-3 flex gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-800" data-hub-legal><AlertTriangle className="size-4 shrink-0" /> {t('Antes de abrir, pide a tu abogado que revise la declaración y el uso que haremos de los documentos de identidad en ese país.')}</p>
          )}
          {wasOpen && (
            <p className="mt-3 flex flex-wrap items-center gap-2 text-sm"><span className="text-muted">{t('Enlace para solicitar:')}</span> <span className="break-all font-semibold">{link}</span>
              <Button size="sm" variant="ghost" aria-label={t('Copiar enlace')} onClick={() => navigator.clipboard.writeText(link).then(() => toast.success(t('Enlace copiado.')))}><Copy /></Button></p>
          )}
        </div>
        <div className="flex items-start justify-between gap-4 rounded-xl border border-line p-4 md:col-span-2">
          <div>
            <p className="font-semibold">{t('Pedir documento de identidad y foto del responsable')}</p>
            <p className="text-sm text-muted">{t('Solo los ven los administradores y se borran {n} días después de la decisión (Configuración → Seguridad).', { n: overview.identityRetentionDays })}</p>
          </div>
          <Switch checked={v.requireIdentity} onCheckedChange={(x) => setV({ ...v, requireIdentity: x })} />
        </div>
        <Field label={t('Valor máximo por paquete al empezar')} hint={`(${overview.currency})`}>
          <Input rule="money" value={String(v.maxPackageValue ?? '')} onChange={(e) => setV({ ...v, maxPackageValue: e.target.value })} />
        </Field>
        <Field label={t('Valor máximo guardado a la vez al empezar')} hint={`(${overview.currency})`}>
          <Input rule="money" value={String(v.maxHeldValue ?? '')} onChange={(e) => setV({ ...v, maxHeldValue: e.target.value })} />
        </Field>
        <p className="-mt-3 text-xs text-muted md:col-span-2">{t('Son los límites propuestos al aprobar. En cada Hub puedes poner otros y subirlos cuando gane confianza.')}</p>
        <div className="md:col-span-2">
          <p className="font-semibold">{t('Declaración que acepta quien solicita')}</p>
          <p className="mb-3 text-sm text-muted">{t('Cada solicitud guarda el texto exacto que la persona aceptó, con la fecha. Un cambio aquí solo vale para las siguientes.')}</p>
          <div className="grid gap-4 lg:grid-cols-2">
            {TEXT_LANGS.map((l) => (
              <Field key={l.locale} label={l.name} required={l.locale === 'es'}>
                <Textarea rows={4} maxLength={textMax} value={v.declaration[l.locale]} data-hub-declaration-lang={l.locale} onChange={(e) => setV({ ...v, declaration: { ...v.declaration, [l.locale]: e.target.value } })} />
              </Field>
            ))}
          </div>
        </div>
      </div>
      <div className="border-t border-line px-5 py-4">
        <Button onClick={() => check(byLocale(v.declaration, 'Declaración que acepta quien solicita'), () => save())} loading={busy} data-hub-settings-save><Save /> {t('Guardar')}</Button>
      </div>
      {dialog}
    </Card>
  );
}
