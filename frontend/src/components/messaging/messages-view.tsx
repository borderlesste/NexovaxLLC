'use client';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Ban, Bot, ChevronRight, Flag, MessageSquare, MessageSquareText, Settings2, Package, RotateCcw, Search, Send, ShieldAlert, ShoppingCart, Star, Store, Truck, Users, CheckCheck } from 'lucide-react';
import { toast } from 'sonner';
import { del, errorMessage, get, post, upload } from '@/lib/api';
import { AttachmentList, FilePicker, formWith } from '@/components/attachments/attachments';
import { cn, fmtDate, fmtTime, money, relative } from '@/lib/utils';
import { ReportMessageDialog, messageText } from '@/components/messaging/chat-safety';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Empty, Spinner, Avatar } from '@/components/ui/misc';
import { ProductImage } from '@/components/shop/product-card';
import { LogoMark } from '@/components/layout/logo';
import { t, formatDate } from '@/lib/i18n';
import { IdentityMark, SellerTrustBadges } from '@/components/shop/seller-trust';

/**
 * The columns depend on the width this view really has (container queries), not on the screen's:
 * the panel's side menu takes part of the screen. Under 720px: list or conversation; from 720px both;
 * from 1120px also the product column (1040px for the buyer, whose page never gets wider than 1072px).
 */
export function MessagesView({ as = 'customer' }: { as?: 'customer' | 'seller' }) {
  const sp = useSearchParams();
  const router = useRouter();
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const active = sp.get('c');
  const list = useQuery({ queryKey: ['conversations', as, search], queryFn: () => get(`/conversations?as=${as}&q=${encodeURIComponent(search)}`), refetchInterval: 60_000 }); // live updates come from RealtimeInbox; polling is the fallback
  const conv = useQuery({ queryKey: ['conversation', active], queryFn: () => get(`/conversations/${active}`), enabled: !!active, refetchInterval: 20_000 });
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const threadRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const [reporting, setReporting] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const saved = useQuery({ queryKey: ['saved-replies', 'chat'], queryFn: () => get<{ items: { id: string; title: string; body: string }[] }>('/seller/saved-replies'), enabled: as === 'seller' && picker, retry: false });
  const [blocking, setBlocking] = useState(false);
  const toggleBlock = async (on: boolean) => {
    if (on && !window.confirm(isSeller ? t('¿Bloquear a este cliente? No podrá escribirle a tu tienda hasta que lo desbloquees.') : t('¿Bloquear a esta tienda? No podrá escribirte hasta que la desbloquees.'))) return;
    setBlocking(true);
    try {
      await (on ? post(`/conversations/${active}/block`) : del(`/conversations/${active}/block`));
      toast.success(on ? t('Conversación bloqueada.') : t('Conversación desbloqueada.'));
      await qc.invalidateQueries({ queryKey: ['conversation', active] });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBlocking(false);
    }
  };
  const send = useMutation({
    mutationFn: () => upload(`/conversations/${active}/messages`, formWith({ body: text.trim() }, files)),
    onSuccess: (c) => {
      setText('');
      setFiles([]);
      qc.setQueryData(['conversation', active], c);
      qc.invalidateQueries({ queryKey: ['conversations'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  useEffect(() => {
    // Only the thread scrolls to its last message; scrolling the page too took the buyer down to the footer.
    threadRef.current?.scrollTo({ top: threadRef.current.scrollHeight, behavior: 'smooth' });
  }, [conv.data?.id, conv.data?.messages?.length]);
  useEffect(() => {
    // On opening a conversation, the page moves just enough to see the whole chat with its message box.
    if (conv.data?.id) sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [conv.data?.id]);
  useEffect(() => {
    if (conv.data) qc.invalidateQueries({ queryKey: ['me'] });
    // Once per opened conversation (unread badge), not on every refetch of the same one.
  }, [conv.data?.id, qc]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = (id: string) => router.push(`?c=${id}`, { scroll: false });
  const c = conv.data;
  const isSeller = as === 'seller';
  const grouped = useMemo(() => {
    const out: { day: string; items: any[] }[] = [];
    for (const m of c?.messages ?? []) {
      const d = new Date(m.sentAt);
      const today = new Date();
      const day = d.toDateString() === today.toDateString() ? t('Hoy') : formatDate(d, { day: 'numeric', month: 'short' });
      if (!out.length || out[out.length - 1].day !== day) out.push({ day, items: [] });
      out[out.length - 1].items.push(m);
    }
    return out;
  }, [c?.messages]);

  return (
    <div className="@container/chat">
    <div className={cn('grid grid-cols-1 gap-4 @min-[720px]/chat:grid-cols-[280px_minmax(0,1fr)] @min-[900px]/chat:grid-cols-[320px_minmax(0,1fr)]', as === 'seller' ? '@min-[1120px]/chat:grid-cols-[320px_minmax(0,1fr)_300px]' : '@min-[1040px]/chat:grid-cols-[260px_minmax(0,1fr)_280px]')}>
      <aside className={cn('card flex h-[calc(100dvh-220px)] min-h-[520px] flex-col', active && 'hidden @min-[720px]/chat:flex')}>
        <div className="flex items-center justify-between px-5 pt-5">
          <p className="flex items-center gap-2 text-xl font-bold">{t('Conversaciones')}{' '}<span className="rounded-full bg-brand-600 px-2 text-xs font-bold leading-5 text-white">{list.data?.length ?? 0}</span></p>
        </div>
        <div className="px-5 py-3"><Input icon={<Search />} placeholder={t('Buscar conversación...')} value={search} onChange={(e) => setSearch(e.target.value)} /></div>
        <ul className="flex-1 overflow-y-auto px-2 pb-2 scrollbar-thin">
          {list.isLoading && <div className="grid place-items-center py-10"><Spinner /></div>}
          {list.data?.length === 0 && <Empty icon={<MessageSquare />} title={t('Sin conversaciones')} description={isSeller ? t('Cuando un cliente te escriba aparecerá aquí.') : t('Escribe a un vendedor desde un producto o su tienda.')} />}
          {list.data?.map((x: any) => (
            <li key={x.id}>
              <button onClick={() => open(x.id)} className={cn('flex w-full gap-3 rounded-xl p-3 text-left transition', active === x.id ? 'bg-brand-50 ring-1 ring-brand-200' : 'hover:bg-surface')}>
                {isSeller ? <Avatar name={x.customer.name} size={48} /> : (
                  <div className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-xl bg-brand-50">{x.seller.logoUrl ? <img src={x.seller.logoUrl} alt="" className="size-full object-cover" /> : <Store className="size-6 text-brand-600" />}</div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <p className="flex min-w-0 items-center gap-1 font-bold"><span className="truncate">{isSeller ? x.customer.name : x.seller.name}</span> {!isSeller && <IdentityMark trust={x.seller.trust} className="size-4" />}</p>
                    <span className="shrink-0 text-xs text-muted">{relative(x.lastMessageAt)}</span>
                  </div>
                  <p className="truncate text-sm text-muted">{x.lastFromMe ? t('Tú: ') : ''}{x.lastMessage ? messageText(x.lastMessage) : '—'}</p>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1 text-xs text-muted"><Package className="size-3.5 shrink-0" /> <span className="truncate">{x.product?.title ?? x.subject}</span></span>
                    {x.unread > 0 && <span className="rounded-full bg-brand-600 px-1.5 text-[11px] font-bold leading-5 text-white">{x.unread}</span>}
                  </div>
                </div>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section ref={sectionRef} className={cn('card @container/conv flex scroll-mb-4 scroll-mt-20 h-[calc(100dvh-220px)] min-h-[520px] min-w-0 flex-col', !active && 'hidden @min-[720px]/chat:flex')} data-chat-conversation>
        {!active ? (
          <div className="grid flex-1 place-items-center"><Empty icon={<MessageSquare />} title={t('Selecciona una conversación')} /></div>
        ) : !c ? (
          <div className="grid flex-1 place-items-center"><Spinner /></div>
        ) : (
          <>
            <div className="flex items-center gap-3 border-b border-line px-4 py-4 @md/conv:px-5">
              <button className="shrink-0 @min-[720px]/chat:hidden" onClick={() => router.push('?', { scroll: false })} aria-label={t('Volver')}><ChevronRight className="size-5 rotate-180" /></button>
              {isSeller ? <Avatar name={list.data?.find((x: any) => x.id === c.id)?.customer.name} size={44} /> : (
                <div className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-xl border border-line bg-white">{c.seller?.logoUrl ? <img src={c.seller.logoUrl} alt="" className="size-full object-cover" /> : <LogoMark className="size-7" />}</div>
              )}
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-1 text-lg font-bold"><span className="truncate">{isSeller ? list.data?.find((x: any) => x.id === c.id)?.customer.name ?? t('Cliente') : c.seller?.name}</span> {!isSeller && <IdentityMark trust={c.seller?.trust} />}</p>
                <p className="truncate text-sm text-muted" title={c.subject}>{c.subject}</p>
              </div>
              {/* Short of room, the actions keep only their icon so the name always fits. */}
              <div className="flex shrink-0 items-center gap-1 @md/conv:gap-2">
              {!isSeller && c.seller && <Button variant="outline" size="sm" asChild className="hidden @md/conv:inline-flex"><Link href={`/tienda/${c.seller.slug}`} aria-label={t('Ver tienda')} title={t('Ver tienda')}><Store /> <span className="hidden @2xl/conv:inline">{t('Ver tienda')}</span></Link></Button>}
              {c.product && <Button variant="outline" size="sm" asChild><Link href={`/producto/${c.product.slug}`} aria-label={t('Ver producto')} title={t('Ver producto')}><Package /> <span className={cn('hidden', isSeller ? '@xl/conv:inline' : '@2xl/conv:inline')}>{t('Ver producto')}</span></Link></Button>}
              {c.safety?.available && (
                <Button variant="ghost" size="sm" loading={blocking} onClick={() => toggleBlock(!c.safety.blockedByMe)} data-chat-block aria-label={c.safety.blockedByMe ? t('Desbloquear') : isSeller ? t('Bloquear cliente') : t('Bloquear tienda')} title={c.safety.blockedByMe ? t('Desbloquear') : isSeller ? t('Bloquear cliente') : t('Bloquear tienda')}>
                  <Ban /> <span className={cn('hidden', isSeller ? '@xl/conv:inline' : '@2xl/conv:inline')}>{c.safety.blockedByMe ? t('Desbloquear') : t('Bloquear')}</span>
                </Button>
              )}
              </div>
            </div>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overflow-x-hidden px-4 py-4 scrollbar-thin @md/conv:px-5" ref={threadRef} data-chat-thread>
              {c.product && (
                <div className="mx-auto flex max-w-md items-center gap-3 rounded-xl border border-line bg-white p-3 shadow-sm">
                  <ProductImage src={c.product.imageUrl} alt={c.product.title} className="size-14 rounded-lg bg-surface" />
                  <div className="min-w-0 flex-1"><p className="truncate font-bold">{c.product.title}</p><p className="font-semibold">{c.product.price ? money(c.product.price) : ''}</p></div>
                </div>
              )}
              {grouped.map((g) => (
                <div key={g.day} className="space-y-3">
                  <p className="mx-auto w-fit rounded-full bg-surface px-3 py-1 text-xs font-medium text-muted">{g.day}</p>
                  {g.items.map((m: any) => (
                    <div key={m.id} className={cn('group flex items-center gap-2', m.mine ? 'justify-end' : 'justify-start')}>
                      <div className={cn('min-w-0 max-w-[78%] rounded-2xl px-4 py-2.5 text-sm shadow-sm', m.removed ? 'border border-dashed border-line bg-surface italic text-muted' : m.mine ? 'rounded-br-md bg-brand-100/80 text-ink' : 'rounded-bl-md border border-line bg-white')}>
                        {['SUPPORT_AGENT', 'MODERATOR'].includes(m.role) && <p className="mb-1 text-[11px] font-bold text-brand-700">{t('Equipo NEXOVAX')}</p>}
                        {m.autoReply && <p className="mb-1 flex items-center gap-1 text-[11px] font-bold text-muted"><Bot className="size-3.5" /> {t('Respuesta automática')}</p>}
                        {!(m.attachments?.length && m.body.startsWith('📎')) && <p className="whitespace-pre-line [overflow-wrap:anywhere]">{messageText(m.body)}</p>}
                        <AttachmentList base={`/conversations/${c.id}/attachments`} items={m.attachments} />
                        <p className="mt-1 flex items-center justify-end gap-1 text-[11px] text-muted">{fmtTime(m.sentAt)} {m.mine && <CheckCheck className="size-3.5 text-brand-500" />}</p>
                      </div>
                      {!m.mine && !m.removed && c.safety?.available && !['SUPPORT_AGENT', 'MODERATOR'].includes(m.role) && (
                        m.reportedByMe
                          ? <span className="text-[11px] text-muted" title={t('Reportado')}><Flag className="size-3.5 fill-current" /></span>
                          : <button type="button" onClick={() => setReporting(m.id)} className="rounded-lg p-1 text-muted opacity-60 transition hover:bg-surface hover:text-red-600 group-hover:opacity-100 focus:opacity-100" aria-label={t('Reportar mensaje')} title={t('Reportar mensaje')} data-report-message><Flag className="size-3.5" /></button>
                      )}
                    </div>
                  ))}
                </div>
              ))}
            </div>
            {c.safety && (c.safety.blockedByMe || c.safety.blockedByOther || c.safety.restrictedUntil) ? (
              <div className="flex items-center gap-3 border-t border-line bg-surface/60 p-4 text-sm" data-chat-locked>
                <ShieldAlert className="size-5 shrink-0 text-amber-600" />
                <p className="flex-1">
                  {c.safety.restrictedUntil
                    ? t('Tu cuenta no puede enviar mensajes hasta el {d} por una decisión de moderación.', { d: fmtDate(c.safety.restrictedUntil) })
                    : c.safety.blockedByMe ? t('Bloqueaste esta conversación. No recibirás mensajes nuevos.') : t('No puedes enviar mensajes en esta conversación.')}
                </p>
                {c.safety.blockedByMe && !c.safety.restrictedUntil && <Button size="sm" variant="outline" loading={blocking} onClick={() => toggleBlock(false)}>{t('Desbloquear')}</Button>}
              </div>
            ) : (
            <form onSubmit={(e) => { e.preventDefault(); if (text.trim() || files.length) send.mutate(); }} className="border-t border-line p-4">
              {files.length > 0 && <FilePicker files={files} onChange={setFiles} className="mb-3 [&>button]:hidden" />}
              <div className={cn('flex items-center gap-2', isSeller && '@max-sm/conv:flex-wrap')}>
                {c.status === 'OPEN' && <FilePicker files={[]} onChange={(f) => setFiles([...files, ...f].slice(0, 4))} max={4 - files.length} />}
                {isSeller && c.status === 'OPEN' && (
                  <div className="relative">
                    <Button type="button" variant="ghost" size="icon" className="size-11" onClick={() => setPicker(!picker)} aria-label={t('Respuestas guardadas')} title={t('Respuestas guardadas')} data-saved-replies-picker><MessageSquareText /></Button>
                    {picker && (
                      <div className="absolute bottom-12 left-0 z-20 w-72 max-w-[calc(100cqw-76px)] rounded-xl border border-line bg-white p-2 shadow-xl" data-saved-replies-menu>
                        <p className="px-2 pb-1 text-xs font-semibold text-muted">{t('Respuestas guardadas')}</p>
                        {saved.isLoading ? <div className="grid place-items-center py-4"><Spinner /></div> : saved.isError ? <p className="px-2 py-2 text-sm text-muted">{errorMessage(saved.error)}</p> : !saved.data?.items.length ? (
                          <p className="px-2 py-2 text-sm text-muted">{t('Aún no tienes respuestas guardadas')}</p>
                        ) : (
                          <ul className="max-h-64 overflow-y-auto">
                            {saved.data.items.map((r) => (
                              <li key={r.id}>
                                <button type="button" className="w-full rounded-lg px-2 py-1.5 text-left text-sm hover:bg-surface" onClick={() => {
                                  const name = list.data?.find((x: any) => x.id === c.id)?.customer.name ?? '';
                                  const body = r.body.replace(/\{(cliente|customer|client|kliyan)\}/gi, name.split(' ')[0] || name);
                                  setText(text.trim() ? `${text.trimEnd()} ${body}` : body);
                                  setPicker(false);
                                }}><b className="block truncate">{r.title}</b><span className="line-clamp-1 text-xs text-muted">{r.body}</span></button>
                              </li>
                            ))}
                          </ul>
                        )}
                        <Link href="/vendedor/mensajes/respuestas" className="mt-1 flex items-center gap-2 border-t border-line px-2 pt-2 text-xs font-semibold text-brand-700"><Settings2 className="size-3.5" /> {t('Gestionar respuestas')}</Link>
                      </div>
                    )}
                  </div>
                )}
                <div className={cn('min-w-0 flex-1', isSeller && '@max-sm/conv:order-first @max-sm/conv:basis-full')}><Input placeholder={c.status === 'OPEN' ? t('Escribe un mensaje...') : t('Esta conversación está cerrada')} disabled={c.status !== 'OPEN'} value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} className="h-11" /></div>
                <Button type="submit" size="icon" className="ml-auto size-11 shrink-0" loading={send.isPending} disabled={!text.trim() && !files.length} aria-label={t('Enviar')}><Send /></Button>
              </div>
            </form>
            )}
            <ReportMessageDialog conversationId={c.id} messageId={reporting} onClose={() => setReporting(null)} onDone={() => { setReporting(null); qc.invalidateQueries({ queryKey: ['conversation', active] }); }} />
          </>
        )}
      </section>

      {c && (
        <aside className={cn('hidden space-y-4', isSeller ? '@min-[1120px]/chat:block' : '@min-[1040px]/chat:block')}>
          {c.product && (
            <div className="card p-5">
              <p className="text-lg font-bold">{t('Producto en conversación')}</p>
              <div className="mt-3 flex gap-3">
                <ProductImage src={c.product.imageUrl} alt={c.product.title} className="size-24 rounded-xl bg-surface" />
                <div><p className="font-bold">{c.product.title}</p><p className="mt-1 flex items-center gap-1 text-sm"><Star className="size-4 fill-amber-400 text-amber-400" /> <b>{c.product.rating ? c.product.rating.toFixed(1) : '—'}</b> <span className="text-muted">({c.product.reviews} {t('opiniones)')}</span></p><p className="mt-1 text-xl font-extrabold">{c.product.price ? money(c.product.price) : ''}</p></div>
              </div>
              {c.product.shortDescription && <p className="mt-3 text-sm text-muted">{c.product.shortDescription}</p>}
              {!isSeller && (
                <div className="mt-4 grid gap-2">
                  <Button asChild><Link href={`/producto/${c.product.slug}`}><ShoppingCart /> {t('Comprar ahora')}</Link></Button>
                </div>
              )}
            </div>
          )}
          {!isSeller && c.seller && (
            <div className="card p-5">
              <p className="text-lg font-bold">{t('Sobre el vendedor')}</p>
              <p className="mt-3 flex items-center gap-1 font-bold">{c.seller.name} <IdentityMark trust={c.seller.trust} className="size-4" /></p>
              <SellerTrustBadges trust={c.seller.trust} className="mt-1" />
              <dl className="mt-3 space-y-2 text-sm">
                <div className="flex justify-between"><dt className="flex items-center gap-2 text-muted"><Star className="size-4" /> {t('Calificación')}</dt><dd className="font-semibold">{c.seller.rating ? c.seller.rating.toFixed(1) : '—'} ({c.seller.reviews})</dd></div>
                <div className="flex justify-between"><dt className="flex items-center gap-2 text-muted"><Users className="size-4" /> {t('Seguidores')}</dt><dd className="font-semibold">{c.seller.followers}</dd></div>
                <div className="flex justify-between"><dt className="flex items-center gap-2 text-muted"><Truck className="size-4" /> {t('Cobertura de envíos')}</dt><dd className="font-semibold">{t('Nacional e internacional')}</dd></div>
              </dl>
            </div>
          )}
          {!isSeller && (
            <div className="card p-5">
              <p className="text-lg font-bold">{t('¿Necesitas ayuda con tu compra?')}</p>
              <div className="mt-3 grid gap-2">
                {[[Truck, t('Consultar envío'), '/cuenta/pedidos'], [RotateCcw, t('Solicitar devolución'), '/ayuda/reportar?tipo=PURCHASE'], [AlertCircle, t('Reportar problema'), '/ayuda/reportar']].map(([I, lbl, h]: any) => (
                  <Link key={lbl} href={h} className="flex items-center gap-3 rounded-xl border border-line px-4 py-3 text-sm font-semibold hover:bg-brand-50"><I className="size-5 text-brand-600" /> {t(lbl)} <ChevronRight className="ml-auto size-4" /></Link>
                ))}
              </div>
            </div>
          )}
        </aside>
      )}
    </div>
    </div>
  );
}
