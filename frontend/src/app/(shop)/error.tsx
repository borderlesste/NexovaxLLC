'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { startTransition, useEffect } from 'react';
import { CloudOff, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';

/**
 * A shop page could not be built (usually the API failed or took too long). Header and footer stay, the answer is
 * a 5xx, so search engines come back later instead of dropping the page, and «Reintentar» asks the server again.
 */
export default function ShopError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  useEffect(() => {
    // Errors with a digest happened on the server, which already reported them (instrumentation.ts).
    if (!error.digest) import('@sentry/nextjs').then((Sentry) => Sentry.captureException(error)).catch(() => {});
  }, [error]);
  const retry = () =>
    startTransition(() => {
      router.refresh();
      reset();
    });
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center px-4 py-20 text-center" role="alert" data-page-error>
      <span className="grid size-16 place-items-center rounded-2xl bg-brand-50 text-brand-600"><CloudOff className="size-8" /></span>
      <h1 className="mt-5 text-2xl font-bold">{t('No pudimos cargar esta página')}</h1>
      <p className="mt-2 text-muted">{t('Suele ser algo temporal. Inténtalo de nuevo en unos segundos.')}</p>
      <div className="mt-6 flex flex-wrap justify-center gap-3">
        <Button onClick={retry}><RotateCw /> {t('Reintentar')}</Button>
        <Button variant="outline" asChild><Link href="/catalogo">{t('Explorar catálogo')}</Link></Button>
      </div>
    </div>
  );
}
