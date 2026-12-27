'use client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { useEffect, useState } from 'react';
import { AuthProvider } from '@/lib/auth';
import { RealtimeInbox } from '@/lib/realtime';
import { PolicyGate } from '@/components/layout/policy-gate';
import { MaintenanceGate } from '@/components/layout/maintenance-gate';
import { MfaGate } from '@/components/account/mfa';
import { configureI18n, dictionaryMissing, loadDictionary, type Locale } from '@/lib/i18n';
import { UnsavedChangesGuard } from '@/lib/unsaved-changes';

export function Providers({ children, locale, currency, dictSrc }: { children: React.ReactNode; locale: Locale; currency: string; dictSrc?: string }) {
  configureI18n(locale, currency);
  // Only after a failed page: wait for the strings instead of drawing it all in Spanish.
  const [waiting, setWaiting] = useState(() => !!dictSrc && dictionaryMissing(locale));
  useEffect(() => {
    if (waiting && dictSrc) void loadDictionary(dictSrc).then(() => setWaiting(false));
  }, [waiting, dictSrc]);
  const [qc] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { refetchOnWindowFocus: false, retry: (n, e: any) => n < 1 && ![401, 403, 404].includes(e?.status) } },
      }),
  );
  if (waiting) return null;
  return (
    <QueryClientProvider client={qc}>
      <AuthProvider><MaintenanceGate>{children}<PolicyGate /></MaintenanceGate><MfaGate /><RealtimeInbox /></AuthProvider>
      <UnsavedChangesGuard />
      <Toaster position="top-right" richColors closeButton />
    </QueryClientProvider>
  );
}
