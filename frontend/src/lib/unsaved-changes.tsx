'use client';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/misc';
import { t } from '@/lib/i18n';

/**
 * Asks before leaving a page with edits that were not saved: links, menu, search box, notifications, sign out, the
 * back button and closing or reloading the tab. Each form declares its edits with `useUnsavedChanges`; one
 * `<UnsavedChangesGuard />` (providers) does the asking.
 */
export interface Unsaved {
  dirty: boolean;
  /** Names of what is not saved, shown in the question. */
  where: string[];
  /** Saves and calls `done` only if it worked. Without it the question offers no «Guardar y continuar». */
  save?: (done: () => void) => void;
  /** Path where the form stays alive: going to another page under it does not lose the edits. */
  keptIn?: string;
}

const forms = new Set<{ current: Unsaved }>();
const unsaved = () => [...forms].map((f) => f.current).filter((f) => f.dirty);

export function useUnsavedChanges(form: Unsaved) {
  const ref = useRef(form);
  useEffect(() => { ref.current = form; });
  useEffect(() => {
    forms.add(ref);
    return () => { forms.delete(ref); };
  }, []);
}

type Question = { path?: string; proceed: () => void };
let ask: ((q: Question) => void) | null = null;

/** Runs `proceed` at once when nothing is lost; otherwise asks first. `url`: where it goes, if it is another page. */
export function leaveSafely(proceed: () => void, url?: string) {
  if (!ask || !unsaved().length) return proceed();
  ask({ proceed, path: url === undefined ? undefined : new URL(url, window.location.href).pathname });
}

/** Position in the tab's history (browsers without the Navigation API: unknown). */
const position = (): number | undefined => (window as any).navigation?.currentEntry?.index;

export function UnsavedChangesGuard() {
  const router = useRouter();
  const pathname = usePathname();
  const [question, setQuestion] = useState<(Question & { forms: Unsaved[]; lost: boolean }) | null>(null);
  const here = useRef<{ path: string; at?: number }>({ path: pathname });
  useEffect(() => { here.current = { path: pathname, at: position() }; }, [pathname]);
  useEffect(() => {
    /** Moves of the history started here: `own` puts the address back (nobody else sees it), `pass` is the one the person confirmed. */
    let own = 0;
    let pass = 0;
    let leaving = false;
    ask = (q) => {
      const all = unsaved();
      const lost = all.filter((f) => !f.keptIn || !q.path || !(q.path === f.keptIn || q.path.startsWith(`${f.keptIn}/`)));
      setQuestion({ ...q, forms: lost.length ? lost : all, lost: lost.length > 0 });
    };
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.<HTMLAnchorElement>('a[href]');
      if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
      const to = new URL(a.href, window.location.href);
      const inside = to.origin === window.location.origin;
      if (!/^https?:$/.test(to.protocol) || (inside && to.pathname === window.location.pathname) || !unsaved().length) return;
      e.preventDefault();
      e.stopPropagation();
      // The link of an open menu: close it, since its own click no longer does.
      if (a.closest('[role=menu]')) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      leaveSafely(() => {
        if (inside) return router.push(to.pathname + to.search + to.hash);
        leaving = true;
        window.location.assign(to.href);
      }, inside ? to.href : undefined);
    };
    // The address already changed when the browser tells it: go back to this page's entry, ask, and then repeat the move.
    const onPop = (e: PopStateEvent) => {
      if (own > 0) {
        own -= 1;
        e.stopImmediatePropagation();
        return;
      }
      if (pass > 0) {
        pass -= 1;
        return;
      }
      if (window.location.pathname === here.current.path || !unsaved().length) return;
      const from = here.current.at;
      const now = position();
      const move = (from !== undefined && now !== undefined && now - from) || -1;
      const url = window.location.href;
      e.stopImmediatePropagation();
      own += 1;
      window.history.go(-move);
      ask?.({ path: new URL(url).pathname, proceed: () => { pass += 1; window.history.go(move); } });
    };
    const onUnload = (e: BeforeUnloadEvent) => {
      if (leaving || !unsaved().length) return;
      e.preventDefault();
      e.returnValue = '';
    };
    document.addEventListener('click', onClick, true);
    window.addEventListener('popstate', onPop, true);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      ask = null;
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('popstate', onPop, true);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [router]);
  if (!question) return null;
  const close = () => setQuestion(null);
  const saveAll = (i: number) => (i < question.forms.length ? question.forms[i].save!(() => saveAll(i + 1)) : question.proceed());
  return (
    <Dialog open onOpenChange={(o) => !o && close()} size="lg" title={t('Tienes cambios sin guardar')}
      footer={<>
        <Button variant="ghost" onClick={close} data-unsaved-stay>{t('Seguir editando')}</Button>
        <Button variant="secondary" onClick={() => { close(); question.proceed(); }} data-unsaved-leave>{question.lost ? t('Salir sin guardar') : t('Continuar sin guardar')}</Button>
        {question.forms.every((f) => f.save) && <Button onClick={() => { close(); saveAll(0); }} data-unsaved-save>{t('Guardar y continuar')}</Button>}
      </>}>
      <div className="space-y-2 text-sm" data-unsaved-question>
        <p>{t('Sin guardar: {a}.', { a: [...new Set(question.forms.flatMap((f) => f.where))].join(', ') })}</p>
        <p className="text-muted">{question.lost ? t('Si sales sin guardar, esos cambios se pierden.') : t('Si continúas sin guardar, quedan pendientes mientras no salgas de Configuración.')}</p>
      </div>
    </Dialog>
  );
}
