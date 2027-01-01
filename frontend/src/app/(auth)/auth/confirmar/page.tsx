'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, MailCheck, MailWarning } from 'lucide-react';
import { ApiError, post } from '@/lib/api';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { PENDING_EMAIL_KEY, takeBadgeSignup, welcomeBadgeIntro } from '@/lib/auth-pending';
import { safeNextPath } from '@/lib/safe-redirect';

type State = 'working' | 'invalid' | 'unavailable' | 'confirmed';

/** Exchanges a one-time token for a session in this browser; null when it is used or expired. */
async function startSession(tokenHash: string) {
  const { data, error } = await supabase().auth.verifyOtp({ token_hash: tokenHash, type: 'email' });
  return error || !data.session ? null : data.user;
}

/** Landing page of the e-mailed confirmation link: confirms the address through our API and signs the user in. */
export default function ConfirmEmailPage() {
  const [state, setState] = useState<State>('working');
  const [next, setNext] = useState('/');
  const link = useRef<{ token: string | null; legacyHash: string | null; next: string } | null>(null);

  const confirm = useCallback(async () => {
    const l = link.current!;
    setState('working');
    try {
      if (l.legacyHash) {
        // Links sent before 2027-01-02 are Supabase magic links, which delete the password: ask for it again.
        if (!(await startSession(l.legacyHash))) return setState('invalid');
        return window.location.replace('/auth/restablecer');
      }
      if (!l.token) return setState('invalid');
      const r = await post<{ signInToken: string | null }>('/auth/confirm-email', { token: l.token });
      try { sessionStorage.removeItem(PENDING_EMAIL_KEY); } catch {}
      const user = r.signInToken ? await startSession(r.signInToken).catch(() => null) : null;
      // Confirmed earlier, or the session could not start here: the password works from now on.
      if (!user) return setState('confirmed');
      const savedNext = takeBadgeSignup(user.email);
      if (window.location.pathname === '/auth/confirmar') {
        window.location.replace(welcomeBadgeIntro(l.next === '/' ? savedNext ?? '/' : l.next));
      }
    } catch (e) {
      // Only a refusal of the link itself means "ask for a new one"; anything else can be retried.
      setState(e instanceof ApiError && e.status < 500 && e.status !== 429 ? 'invalid' : 'unavailable');
    }
  }, []);

  useEffect(() => {
    if (link.current) return;
    const q = new URLSearchParams(window.location.search);
    link.current = { token: q.get('token'), legacyHash: q.get('token_hash'), next: safeNextPath(q.get('next')) };
    setNext(link.current.next);
    window.history.replaceState(null, '', '/auth/confirmar');
    void confirm();
  }, [confirm]);

  const nextQuery = next === '/' ? '' : `next=${encodeURIComponent(next)}`;
  const view = {
    working: [t('Confirmando tu correo…'), t('Un momento, por favor.')],
    invalid: [t('No pudimos confirmar tu correo'), t('El enlace expiró o ya fue usado. Inicia sesión para solicitar uno nuevo.')],
    unavailable: [t('No pudimos confirmar tu correo'), t('El servicio no responde en este momento. Tu enlace sigue siendo válido: inténtalo de nuevo en unos segundos.')],
    confirmed: [t('Tu correo está confirmado'), t('Ya puedes iniciar sesión con tu correo y tu contraseña.')],
  }[state];
  return (
    <div className="card mx-auto max-w-md rounded-3xl p-8 text-center">
      {state === 'working' ? <Loader2 aria-hidden className="mx-auto size-12 text-brand-700 motion-safe:animate-spin" />
        : state === 'confirmed' ? <MailCheck aria-hidden className="mx-auto size-12 text-emerald-600" />
        : <MailWarning aria-hidden className="mx-auto size-12 text-accent-700" />}
      <h1 className="mt-4 text-2xl font-extrabold">{view[0]}</h1>
      <p className="mt-2 text-muted">{view[1]}</p>
      {state === 'unavailable' && <Button className="mt-6 w-full" onClick={confirm}>{t('Reintentar')}</Button>}
      {state === 'invalid' && (
        <Button asChild className="mt-6 w-full">
          <Link href={`/auth/iniciar-sesion?registered=1${nextQuery && `&${nextQuery}`}`}>{t('Ir a iniciar sesión')}</Link>
        </Button>
      )}
      {state === 'confirmed' && (
        <Button asChild className="mt-6 w-full">
          <Link href={`/auth/iniciar-sesion${nextQuery && `?${nextQuery}`}`}>{t('Ir a iniciar sesión')}</Link>
        </Button>
      )}
    </div>
  );
}
