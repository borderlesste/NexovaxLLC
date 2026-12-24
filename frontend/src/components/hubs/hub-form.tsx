'use client';
import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Camera, FileText, Lock, MapPin, Scale, Send, Warehouse, X } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError, errorMessage, fetchBlobUrl, post, upload } from '@/lib/api';
import { t } from '@/lib/i18n';
import { shrinkPhoto } from '@/lib/shrink-photo';
import { HUB_FILE_KINDS, HUB_IDENTITY_KINDS, hubFileHint, hubFileLabel, type HubFile, type HubFileKind } from '@/lib/hubs';
import { GeoFields, PhoneInput } from '@/components/shop/geo-fields';
import { WeekHours, type HoursRange } from '@/components/week-hours';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';
import { Checkbox, Spinner } from '@/components/ui/misc';

const PHOTOS = 'image/jpeg,image/png,image/webp';
/** Long side of the photos sent: the API keeps the same size, a small print on an ID stays legible. */
const MAX_SIDE = 2400;
type Item = HubFile & { preview?: string };

/** A photo already saved with the application (the ID and the photo of the person are never sent back). */
function SavedPhoto({ file }: { file: Item }) {
  const visible = !file.preview && !HUB_IDENTITY_KINDS.includes(file.kind);
  const q = useQuery({ queryKey: ['my-hub-file', file.id], queryFn: () => fetchBlobUrl(`/me/hub/files/${file.id}`), enabled: visible, staleTime: Infinity });
  const src = file.preview ?? q.data;
  if (src) return <img src={src} alt={hubFileLabel(file.kind)} className="size-full object-cover" />;
  return <span className="grid size-full place-items-center px-2 text-center text-xs text-muted">{visible && !q.isError ? <Spinner /> : <span><FileText className="mx-auto mb-1 size-5" />{file.mime === 'application/pdf' ? 'PDF' : t('Guardada')}</span>}</span>;
}

function PhotoSlot({ kind, max, files, onAdd, onRemove }: { kind: HubFileKind; max: number; files: Item[]; onAdd: (f: Item) => void; onRemove: (id: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(false);
  const pick = async (list: FileList | null) => {
    const picked = Array.from(list ?? []).slice(0, max - files.length);
    if (input.current) input.current.value = '';
    setSending(true);
    // One by one: with a slow connection only the photo that failed has to be sent again.
    for (const original of picked) {
      try {
        const f = original.type.startsWith('image/') ? await shrinkPhoto(original, MAX_SIDE, 0.9) : original;
        const form = new FormData();
        form.set('kind', kind);
        form.set('file', f);
        const saved = await upload<HubFile>('/me/hub/files', form);
        onAdd({ ...saved, preview: f.type.startsWith('image/') ? URL.createObjectURL(f) : undefined });
      } catch (e) {
        toast.error(errorMessage(e));
      }
    }
    setSending(false);
  };
  return (
    <div className="rounded-xl border border-line p-4" data-hub-photo={kind}>
      <p className="text-sm font-semibold">{hubFileLabel(kind)}<span className="ml-0.5 text-red-500">*</span></p>
      <p className="mb-3 text-xs text-muted">{hubFileHint(kind)} {max > 1 && t('Hasta {n} fotos.', { n: max })}</p>
      <div className="flex flex-wrap gap-2">
        {files.map((f) => (
          <div key={f.id} className="relative size-24 overflow-hidden rounded-lg border border-line bg-surface">
            <SavedPhoto file={f} />
            <button type="button" onClick={() => onRemove(f.id)} aria-label={t('Quitar')} className="absolute right-1 top-1 grid size-6 place-items-center rounded-full bg-white/90 shadow"><X className="size-3.5" /></button>
          </div>
        ))}
        {(files.length < max || sending) && (
          <button type="button" onClick={() => input.current?.click()} disabled={sending} className="grid size-24 place-items-center rounded-lg border-2 border-dashed border-line text-xs font-semibold text-muted hover:border-brand-400 hover:text-brand-700">
            {sending ? <Spinner /> : <span className="text-center"><Camera className="mx-auto mb-1 size-5" />{t('Agregar')}</span>}
          </button>
        )}
      </div>
      <input ref={input} type="file" accept={kind === 'ID_DOCUMENT' ? `${PHOTOS},application/pdf` : PHOTOS} multiple={max > 1} className="hidden" onChange={(e) => pick(e.target.files)} />
    </div>
  );
}

const EMPTY = { countryCode: '', region: '', city: '', postalCode: '', sector: '', addressLine: '', reference: '', pointName: '', contactName: '', phone: '', capacityPackages: '' };
const WEEKDAYS: HoursRange[] = [1, 2, 3, 4, 5, 6].map((day) => ({ day, open: '08:00', close: '18:00' }));

/**
 * New Hub application, or the correction of the one that came back (`data.application` with CHANGES_REQUESTED:
 * the photos already sent are kept). `onSent` receives what GET /me/hub would answer.
 */
export function HubForm({ data, onSent, onStale }: { data: any; onSent: (d: any) => void; onStale: () => void }) {
  const app = data.application;
  const correcting = app?.status === 'CHANGES_REQUESTED';
  const countries: string[] = correcting ? [app.countryCode] : data.countries;
  const [f, setF] = useState(() => ({
    ...EMPTY,
    ...(app && countries.includes(app.countryCode)
      ? {
          countryCode: app.countryCode, region: app.region ?? '', city: app.city, sector: app.sector, addressLine: app.addressLine, reference: app.reference ?? '',
          pointName: app.pointName, contactName: app.contactName, phone: app.phone, capacityPackages: String(app.capacityPackages),
        }
      : countries.length === 1 ? { countryCode: countries[0] } : {}),
  }));
  const [hours, setHours] = useState<HoursRange[]>(app?.hours?.length ? app.hours : WEEKDAYS);
  const [files, setFiles] = useState<Item[]>(correcting ? app.files : []);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<typeof EMPTY>) => setF((s) => ({ ...s, ...p }));
  const text = (k: keyof typeof EMPTY) => ({ value: f[k], onChange: (e: React.ChangeEvent<HTMLInputElement>) => set({ [k]: e.target.value }) });
  const kinds = HUB_FILE_KINDS.filter((k) => data.requireIdentity || !HUB_IDENTITY_KINDS.includes(k));
  const counts = (k: HubFileKind): [number, number] => data.fileCounts[k];
  const missing = [
    !f.countryCode && t('País'),
    !f.city.trim() && t('Ciudad'),
    !f.sector.trim() && t('Sector o barrio'),
    !f.addressLine.trim() && t('Dirección'),
    !f.pointName.trim() && t('Nombre del punto'),
    !f.contactName.trim() && t('Nombre del responsable'),
    !f.phone.trim() && t('Teléfono'),
    !Number(f.capacityPackages) && t('Capacidad'),
    !hours.length && t('Horario del punto'),
    ...kinds.map((k) => files.filter((x) => x.kind === k).length < counts(k)[0] && hubFileLabel(k)),
  ].filter(Boolean) as string[];

  const send = async () => {
    setBusy(true);
    try {
      const { postalCode: _postalCode, region, reference, capacityPackages, ...rest } = f;
      const r = await post('/me/hub/application', {
        ...rest, region: region || undefined, reference: reference.trim() || undefined, capacityPackages: Number(capacityPackages), hours,
        files: files.filter((x) => kinds.includes(x.kind)).map((x) => x.id), acceptDeclaration: accepted, declarationHash: data.declaration.hash,
      });
      toast.success(t('Solicitud enviada. Te avisaremos por correo cuando la revisemos.'));
      onSent(r);
    } catch (e) {
      toast.error(errorMessage(e));
      // The text changed, or the application is no longer in the state this form was opened with: show what is there now.
      if (e instanceof ApiError && ['HUB_DECLARATION_CHANGED', 'HUB_APPLICATION_PENDING', 'HUB_ALREADY_APPROVED', 'HUB_APPLICATIONS_CLOSED'].includes(e.code)) {
        setAccepted(false);
        onStale();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5" data-hub-form>
      <Card>
        <CardHeader icon={<MapPin />} title={t('Dónde está el punto')} subtitle={t('La dirección exacta donde la gente llevaría y recogería sus paquetes.')} />
        <div className="grid gap-4 p-5 sm:grid-cols-2">
          <GeoFields value={f} onChange={set} only={countries} local />
          <Field label={t('Sector o barrio')} required><Input {...text('sector')} maxLength={100} /></Field>
          <Field label={t('Dirección')} required className="sm:col-span-2"><Input {...text('addressLine')} maxLength={200} placeholder={t('Calle y número')} /></Field>
          <Field label={t('Punto de referencia')} className="sm:col-span-2"><Input {...text('reference')} maxLength={200} placeholder={t('Ej.: frente a la farmacia, al lado del banco')} /></Field>
        </div>
      </Card>
      <Card>
        <CardHeader icon={<Warehouse />} title={t('El punto y su responsable')} subtitle={t('Podemos llamarte para comprobar estos datos.')} />
        <div className="grid gap-4 p-5 sm:grid-cols-2">
          <Field label={t('Nombre del punto')} required><Input rule="businessName" {...text('pointName')} maxLength={120} placeholder={t('Ej.: Colmado La Esquina')} /></Field>
          <Field label={t('Nombre del responsable')} required><Input rule="personName" {...text('contactName')} placeholder={t('Nombre y apellido')} /></Field>
          <Field label={t('Teléfono')} required><PhoneInput countryCode={f.countryCode} value={f.phone} onChange={(phone) => set({ phone })} /></Field>
          <Field label={t('Capacidad')} required hint={t('Paquetes que puedes guardar a la vez.')}><Input rule="integer" {...text('capacityPackages')} /></Field>
          <Field label={t('Horario del punto')} required className="sm:col-span-2"><WeekHours value={hours} onChange={setHours} /></Field>
        </div>
      </Card>
      <Card>
        <CardHeader icon={<Camera />} title={t('Fotos')} subtitle={t('Puedes tomarlas ahora con el teléfono.')} />
        <div className="space-y-3 p-5">
          <div className="grid gap-3 sm:grid-cols-2">
            {kinds.map((k) => (
              <PhotoSlot key={k} kind={k} max={counts(k)[1]} files={files.filter((x) => x.kind === k)} onAdd={(x) => setFiles((s) => [...s, x])} onRemove={(id) => setFiles((s) => s.filter((x) => x.id !== id))} />
            ))}
          </div>
          <p className="flex gap-2 text-xs text-muted"><Lock className="size-3.5 shrink-0" /> {data.requireIdentity
            ? t('Todo se guarda en un espacio privado al que solo acceden los administradores. El documento y la foto del responsable se borran {n} días después de la decisión.', { n: data.identityRetentionDays })
            : t('Todo se guarda en un espacio privado al que solo acceden los administradores.')}</p>
        </div>
      </Card>
      <Card>
        <CardHeader icon={<Scale />} title={t('Declaración')} />
        <div className="space-y-4 p-5 text-sm">
          <p className="rounded-xl bg-surface p-4 font-semibold" data-hub-declaration>{data.declaration.text}</p>
          <Checkbox className="flex" checked={accepted} onChange={setAccepted} label={t('He leído la declaración y la acepto.')} />
          {missing.length > 0 && <p className="text-xs text-muted" data-hub-missing>{t('Te falta: {a}.', { a: missing.join(', ') })}</p>}
          <Button onClick={send} loading={busy} disabled={!accepted || missing.length > 0} data-hub-send><Send /> {correcting ? t('Enviar la corrección') : t('Enviar solicitud')}</Button>
        </div>
      </Card>
    </div>
  );
}
