'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RateSupport } from '@/components/support/support-rating';
import { AlertCircle, Send } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage, get, upload } from '@/lib/api';
import { AttachmentList, FilePicker, formWith } from '@/components/attachments/attachments';
import { useSellerStatsRows } from '@/lib/config';
import { fmtDateTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/badge';
import { PagedList } from '@/components/ui/paged-list';
import { Dialog, Empty, PageLoader } from '@/components/ui/misc';
import { QueryError, queryFailed } from '@/components/ui/query-error';
import { Textarea } from '@/components/ui/input';
import { t } from '@/lib/i18n';

export default function MyReportsPage() {
  const q = useQuery({ queryKey: ['my-reports'], queryFn: () => get('/support/reports') });
  const [open, setOpen] = useState<string | null>(null);
  const d = useQuery({ queryKey: ['my-report', open], queryFn: () => get(`/support/reports/${open}`), enabled: !!open });
  // What is being written belongs to one report: opening another one must not carry it along.
  const [drafts, setDrafts] = useState<Record<string, { text: string; files: File[] }>>({});
  const { text: reply, files } = (open && drafts[open]) || { text: '', files: [] as File[] };
  const draft = (id: string, v: Partial<{ text: string; files: File[] }>) => setDrafts((all) => ({ ...all, [id]: { ...(all[id] ?? { text: '', files: [] }), ...v } }));
  const pageSize = useSellerStatsRows().accountListRows;
  const [sending, setSending] = useState(false);
  const qc = useQueryClient();
  // Link from the «report resolved» e-mail: /cuenta/reportes?r=<id> opens it to rate the help.
  useEffect(() => { const id = new URLSearchParams(window.location.search).get('r'); if (id && /^[0-9a-f-]{36}$/i.test(id)) setOpen(id); }, []);
  const send = async () => {
    const id = open;
    if (!id) return;
    setSending(true);
    try {
      const r = await upload(`/support/reports/${id}/messages`, formWith({ body: reply.trim() }, files));
      draft(id, { text: '', files: [] });
      qc.setQueryData(['my-report', id], r);
      // Writing can change the status of the report in the list.
      void qc.invalidateQueries({ queryKey: ['my-reports'] });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSending(false);
    }
  };
  if (q.isLoading) return <PageLoader />;
  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-3xl font-extrabold">{t('Mis reportes')}</h1><p className="text-muted">{t('Seguimiento de los problemas que has reportado.')}</p></div>
        <Button asChild><Link href="/ayuda/reportar"><AlertCircle /> {t('Nuevo reporte')}</Link></Button>
      </div>
      <div className="card mt-6">
        {queryFailed(q) ? <QueryError q={q} /> : !q.data?.length ? <Empty icon={<AlertCircle />} title={t('No has enviado reportes')} /> : (
          <PagedList always items={q.data as any[]} pageSize={pageSize} label="reportes">{(page) => <ul className="divide-y divide-line">
            {page.map((r) => (
              <li key={r.id}>
                <button onClick={() => setOpen(r.id)} className="flex w-full items-center gap-4 p-5 text-left hover:bg-surface">
                  <div className="min-w-0 flex-1"><p className="font-bold">{r.subject}</p><p className="text-sm text-muted">{r.code} · {t(r.category)} · {fmtDateTime(r.createdAt)}</p></div>
                  <StatusBadge status={r.status} label={t(r.statusLabel)} />
                </button>
              </li>
            ))}
          </ul>}</PagedList>
        )}
      </div>
      <Dialog open={!!open} onOpenChange={(o) => !o && setOpen(null)} title={d.data?.subject ?? t('Reporte')} description={d.data ? `${d.data.trackingCode} · ${t(d.data.statusLabel)}` : ''} size="lg">
        <div className="space-y-3">
          {!!open && queryFailed(d) && <QueryError q={d} className="" />}
          {d.data?.messages.map((m: any) => (
            <div key={m.id} className={`rounded-xl p-3 text-sm ${m.staff ? 'bg-brand-50' : 'bg-surface'}`}>
              <p className="text-xs font-bold">{m.staff ? t('Equipo NEXOVAX') : t('Tú')} · {fmtDateTime(m.at)}</p>
              {!(m.attachments?.length && m.body.startsWith('📎')) && <p className="mt-1 whitespace-pre-line">{m.body}</p>}
              <AttachmentList base={`/support/conversations/${d.data.conversationId}/attachments`} items={m.attachments} />
            </div>
          ))}
          {d.data && <RateSupport key={d.data.id} ticketId={d.data.id} rating={d.data.rating} canRate={!!d.data.canRate} onDone={(x) => qc.setQueryData(['my-report', open], x)} />}
          {d.data && !['CLOSED', 'CANCELLED'].includes(d.data.status) && (
            <div>
              <div className="flex gap-2"><Textarea rows={2} value={reply} onChange={(e) => draft(d.data.id, { text: e.target.value })} placeholder={t('Agregar información…')} /><Button onClick={send} loading={sending} disabled={!reply.trim() && !files.length} size="icon" aria-label={t('Enviar')}><Send /></Button></div>
              {d.data.status === 'RESOLVED' && <p className="mt-1 text-xs text-muted">{t('Si escribes, el reporte se abre de nuevo.')}</p>}
              <FilePicker files={files} onChange={(f) => draft(d.data.id, { files: f })} label={t('Adjuntar archivos')} className="mt-2" />
            </div>
          )}
        </div>
      </Dialog>
    </div>
  );
}
