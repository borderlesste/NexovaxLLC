'use client';
import { useState } from 'react';
import { Save } from 'lucide-react';
import { t } from '@/lib/i18n';
import { GeoFields, PhoneInput } from '@/components/shop/geo-fields';
import { WeekHours, type HoursRange } from '@/components/week-hours';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';

/**
 * Data of an approved Hub. Its person in charge changes the phone, landmark, hours and capacity; with `full`
 * (administrators) also the name, who answers for it and the address. The country never changes.
 */
export function HubDataForm({ hub, full, busy, onSave }: { hub: any; full?: boolean; busy: boolean; onSave: (v: any) => void }) {
  const [f, setF] = useState({
    name: hub.name, contactName: hub.contactName, phone: hub.phone, countryCode: hub.countryCode, region: hub.region ?? '', city: hub.city, postalCode: '',
    sector: hub.sector, addressLine: hub.addressLine, reference: hub.reference ?? '', capacityPackages: String(hub.capacityPackages),
  });
  const [hours, setHours] = useState<HoursRange[]>(hub.hours);
  const set = (p: Partial<typeof f>) => setF((s) => ({ ...s, ...p }));
  const text = (k: keyof typeof f) => ({ value: f[k], onChange: (e: React.ChangeEvent<HTMLInputElement>) => set({ [k]: e.target.value }) });
  const ready = !!f.phone.trim() && Number(f.capacityPackages) > 0 && hours.length > 0 && (!full || [f.name, f.contactName, f.city, f.sector, f.addressLine].every((v) => v.trim()));
  const save = () => onSave({
    phone: f.phone, reference: f.reference.trim() || undefined, hours, capacityPackages: Number(f.capacityPackages),
    ...(full ? { name: f.name, contactName: f.contactName, region: f.region || undefined, city: f.city, sector: f.sector, addressLine: f.addressLine } : {}),
  });
  return (
    <div className="grid gap-4 sm:grid-cols-2" data-hub-data-form>
      {full && (
        <>
          <Field label={t('Nombre del punto')} required><Input rule="businessName" {...text('name')} maxLength={120} /></Field>
          <Field label={t('Nombre del responsable')} required><Input rule="personName" {...text('contactName')} /></Field>
          <GeoFields value={f} onChange={set} only={[hub.countryCode]} local />
          <Field label={t('Sector o barrio')} required><Input {...text('sector')} maxLength={100} /></Field>
          <Field label={t('Dirección')} required className="sm:col-span-2"><Input {...text('addressLine')} maxLength={200} /></Field>
        </>
      )}
      <Field label={t('Punto de referencia')} className="sm:col-span-2"><Input {...text('reference')} maxLength={200} placeholder={t('Ej.: frente a la farmacia, al lado del banco')} /></Field>
      <Field label={t('Teléfono')} required><PhoneInput countryCode={hub.countryCode} value={f.phone} onChange={(phone) => set({ phone })} /></Field>
      <Field label={t('Capacidad')} required hint={t('Paquetes que puedes guardar a la vez.')}><Input rule="integer" {...text('capacityPackages')} /></Field>
      <Field label={t('Horario del punto')} required className="sm:col-span-2"><WeekHours value={hours} onChange={setHours} /></Field>
      <div className="sm:col-span-2"><Button onClick={save} loading={busy} disabled={!ready} data-hub-data-save><Save /> {t('Guardar')}</Button></div>
    </div>
  );
}
