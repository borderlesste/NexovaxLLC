'use client';
import Link from 'next/link';
import { useState } from 'react';
import { AlertTriangle, Check, Clock, Copy, KeyRound, MapPin, Phone, Truck, Warehouse } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, post, upload } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { cn, fmtDateTime } from '@/lib/utils';
import { hubAddressLine, hubDay, hubPackageStatus, hubSizeLabel } from '@/lib/hubs';
import { WeekHoursList } from '@/components/week-hours';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { HubPhotoButton, HubPhotoInput } from './hub-photo';

type Role = 'customer' | 'seller' | 'admin';

/** Bought to be collected at a pickup point («Hub»), even before its package exists (unpaid order). */
export const isHubOrder = (so: any) => !!so?.hub || so?.shippingMethod?.code === 'NX_HUB';

const Code = ({ label, value, hint, name }: { label: string; value: string; hint: string; name: string }) => (
  <div className="rounded-xl border border-brand-200 bg-brand-50 p-4" data-hub-code={name}>
    <p className="flex items-center gap-2 text-sm font-semibold"><KeyRound className="size-4 text-brand-600" /> {label}</p>
    <p className="mt-1 font-mono text-3xl font-extrabold tracking-[0.25em] text-brand-700">{value}</p>
    <p className="mt-1 text-xs text-muted">{hint}</p>
  </div>
);

const Note = ({ tone = 'gray', children }: { tone?: 'gray' | 'amber' | 'red' | 'green'; children: React.ReactNode }) => (
  <p className={cn('rounded-lg p-3', { gray: 'bg-surface', amber: 'bg-amber-50 text-amber-800', red: 'bg-red-50 text-red-700', green: 'bg-emerald-50 text-emerald-800' }[tone])}>{children}</p>
);

/** What the store does before the box leaves: write the code, photograph it and send it. */
function SendSteps({ so, onChanged }: { so: any; onChanged: () => void }) {
  const k = so.hub;
  const [busy, setBusy] = useState<'photo' | 'send' | null>(null);
  const prepared = ['FULFILLED', 'PARTIALLY_FULFILLED'].includes(so.fulfillmentStatus);
  const photo = k.files.find((f: any) => f.kind === 'DROPOFF');
  const run = async (what: 'photo' | 'send', fn: () => Promise<unknown>, ok: string) => {
    setBusy(what);
    try {
      await fn();
      toast.success(ok);
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
      onChanged();
    } finally {
      setBusy(null);
    }
  };
  const send = (f: File) => {
    const form = new FormData();
    form.set('file', f);
    return run('photo', () => upload(`/seller/seller-orders/${so.id}/hub-photo`, form), t('Foto guardada.'));
  };
  const step = (n: number, done: boolean, title: string, body: React.ReactNode) => (
    <li className="flex gap-3">
      <span className={cn('grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold', done ? 'bg-emerald-500 text-white' : 'bg-brand-100 text-brand-700')}>{done ? <Check className="size-3.5" /> : n}</span>
      <div className="min-w-0 flex-1 space-y-2"><p className="font-semibold">{title}</p>{body}</div>
    </li>
  );
  return (
    <ol className="space-y-4" data-hub-send>
      {step(1, false, t('Escribe este código en la caja'), <p className="text-muted">{t('Grande y con marcador: {code}. El Hub la recibe con ese código.', { code: k.boxCode })}</p>)}
      {step(2, !!photo, t('Toma una foto de la caja cerrada, con el código a la vista'), (
        <div className="flex flex-wrap items-center gap-2">
          {photo && <HubPhotoButton key={photo.id} path={`/seller/hub-packages/${k.id}/files/${photo.id}`} kind={photo.kind} at={photo.at} />}
          <HubPhotoInput label={photo ? t('Cambiar la foto') : t('Subir la foto')} busy={busy === 'photo'} onPick={send} />
        </div>
      ))}
      {step(3, false, t('Llévala o envíala al Hub y márcala como enviada'), (
        <>
          <Button size="sm" disabled={!prepared || !photo} loading={busy === 'send'} data-hub-ship
            onClick={() => run('send', () => post(`/seller/seller-orders/${so.id}/ship`, { mode: 'MANUAL' }), t('Paquete enviado al Hub. El cliente fue notificado.'))}><Truck /> {t('Marcar como enviado al Hub')}</Button>
          {!prepared && <p className="text-xs text-muted">{t('Primero marca el pedido en preparación.')}</p>}
        </>
      ))}
    </ol>
  );
}

function BuyerState({ k, refunded }: { k: any; refunded: boolean }) {
  const day = hubDay(k.deadline, k.hub.countryCode);
  if (k.status === 'CREATED') return <Note>{t('La tienda está preparando tu paquete. Te avisaremos cuando llegue al Hub.')}</Note>;
  if (k.status === 'SENT') return <Note>{t('Tu paquete va camino al Hub. Cuando llegue verás aquí el código para retirarlo.')}</Note>;
  if (k.status === 'AT_HUB')
    return (
      <>
        {k.locked
          ? <Note tone="amber">{t('Se escribieron varios códigos incorrectos y bloqueamos la entrega para protegerte. Nuestro equipo lo revisará y verás aquí un código nuevo.')}</Note>
          : k.pickupCode && <Code name="pickup" label={t('Tu código para retirar')} value={k.pickupCode} hint={t('Dáselo a quien atiende el Hub solo cuando tengas la caja delante. Quien tenga este código puede llevarse el paquete.')} />}
        <p className="flex items-center gap-2 font-semibold"><Clock className="size-4 text-brand-600" /> {t('Tienes hasta el {d} para retirarlo.', { d: day })}</p>
      </>
    );
  if (k.status === 'DELIVERED') return <Note tone="green">{t('Retirado el {d}.', { d: fmtDateTime(k.deliveredAt) })}</Note>;
  if (k.status === 'TO_RETURN') return <Note tone="amber">{t('El paquete no se retiró a tiempo y vuelve a la tienda. Cuando la tienda lo reciba te devolvemos el dinero de los productos. Si todavía lo quieres, escribe a soporte cuanto antes.')}</Note>;
  if (k.status === 'RETURNED') return <Note tone="amber">{refunded ? t('El paquete volvió a la tienda y ya te devolvimos el dinero.') : t('El paquete volvió a la tienda. Estamos devolviéndote el dinero: te avisaremos por correo.')}</Note>;
  if (k.status === 'LOST') return <Note tone="red">{refunded ? t('No encontramos tu paquete y ya te devolvimos el dinero.') : t('No encontramos tu paquete. Estamos devolviéndote el dinero: te avisaremos por correo.')}</Note>;
  return null;
}

function SellerState({ so, blocked, onChanged }: { so: any; blocked: boolean; onChanged: () => void }) {
  const k = so.hub;
  if (k.status === 'CREATED') return blocked ? null : <SendSteps so={so} onChanged={onChanged} />;
  if (k.status === 'SENT') return <Note>{t('Lo enviaste el {d}. El Hub confirmará cuando lo reciba.', { d: fmtDateTime(k.sentAt) })}</Note>;
  if (k.status === 'AT_HUB') return <Note>{t('Está en el Hub desde el {a}. El comprador tiene hasta el {b} para retirarlo.', { a: fmtDateTime(k.receivedAt), b: hubDay(k.deadline, k.hub.countryCode) })}</Note>;
  if (k.status === 'DELIVERED') return <Note tone="green">{t('Retirado el {d}.', { d: fmtDateTime(k.deliveredAt) })}</Note>;
  if (k.status === 'TO_RETURN')
    return (
      <>
        <Note tone="amber">{t('El comprador no lo retiró a tiempo. Pasa a buscarlo al Hub.')}</Note>
        {k.locked ? <Note tone="amber">{t('Se escribieron varios códigos incorrectos. Nuestro equipo lo revisará y verás aquí un código nuevo.')}</Note>
          : k.returnCode && <Code name="return" label={t('Tu código para recogerlo')} value={k.returnCode} hint={t('Dáselo a quien atiende el Hub solo cuando tengas la caja delante.')} />}
      </>
    );
  if (k.status === 'RETURNED') return <Note>{t('Recogiste el paquete en el Hub.')}</Note>;
  if (k.status === 'LOST') return <Note tone="red">{t('El paquete no aparece. Nuestro equipo lo está resolviendo.')}</Note>;
  return null;
}

/** Part of an order that is collected at a Hub: where, in which state, and what each one has to do now. */
export function HubOrderPackage({ so, role, blocked, onChanged }: { so: any; role: Role; blocked: boolean; onChanged: () => void }) {
  const { can } = useAuth();
  const k = so.hub;
  if (!k) return null;
  const h = k.hub;
  const [label, tone] = hubPackageStatus(k.status);
  const files = role === 'admin' || (role === 'seller' && k.status === 'CREATED') ? [] : k.files;
  const base = role === 'customer' ? '/me/hub-packages' : '/seller/hub-packages';
  return (
    <div className="border-b border-line px-5 py-4 text-sm" data-hub-package={k.status}>
      <div className="flex flex-wrap items-center gap-2">
        <Warehouse className="size-4 text-brand-600" /> <b>{t('Retiro en el Hub {name}', { name: h.name })}</b> <Badge tone={tone}>{label}</Badge>
      </div>
      <div className="mt-3 grid gap-5 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <div className="space-y-3">
          {role === 'customer' ? <BuyerState k={k} refunded={so.cancellation?.status === 'REFUNDED'} /> : role === 'seller' ? <SellerState so={so} blocked={blocked} onChanged={onChanged} /> : null}
          {k.damaged && <p className="flex gap-2 rounded-lg bg-amber-50 p-3 text-amber-800"><AlertTriangle className="size-4 shrink-0" /> {t('El Hub anotó un daño en la caja:')} {k.conditionNote}</p>}
          {files.length > 0 && <div className="flex flex-wrap gap-2">{files.map((f: any) => <HubPhotoButton key={f.id} path={`${base}/${k.id}/files/${f.id}`} kind={f.kind} at={f.at} />)}</div>}
          {role === 'admin' && can('hubs') && <Button size="sm" variant="outline" asChild><Link href={`/admin/hubs/paquetes/${k.id}`}><Warehouse /> {t('Ver el paquete')}</Link></Button>}
        </div>
        <dl className="space-y-2 md:border-l md:border-line md:pl-5">
          <div><dt className="text-xs text-muted">{t('Código de la caja')}</dt>
            <dd className="flex items-center gap-2 font-mono text-base font-bold tracking-wider">{k.boxCode}
              <button onClick={() => navigator.clipboard.writeText(k.boxCode).then(() => toast.success(t('Copiado.')))} aria-label={t('Copiar')}><Copy className="size-3.5" /></button>
              <span className="font-sans text-xs font-normal tracking-normal text-muted">{hubSizeLabel(k.size)}</span></dd></div>
          <div className="flex gap-2"><MapPin className="mt-0.5 size-4 shrink-0 text-muted" /><span>{hubAddressLine(h)}{h.reference && <span className="block text-muted">{h.reference}</span>}</span></div>
          {h.phone && <a href={`tel:${h.phone}`} className="flex items-center gap-2 text-brand-700 hover:underline"><Phone className="size-4 text-muted" /> {h.phone}{h.contactName ? ` · ${h.contactName}` : ''}</a>}
          {!!h.hours?.length && <div className="flex gap-2"><Clock className="mt-0.5 size-4 shrink-0 text-muted" /><div className="w-60 max-w-full text-muted"><WeekHoursList value={h.hours} /></div></div>}
        </dl>
      </div>
    </div>
  );
}
