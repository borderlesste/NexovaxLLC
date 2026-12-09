'use client';
import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/lib/auth';
import { flushRefs, rememberRef } from '@/lib/affiliates';
import { rememberPath } from '@/lib/analytics';
import { flushShares, rememberShare } from '@/lib/shares';
import { rememberAcquisition, watchAcquisitionConsent } from '@/lib/acquisition';

/** Captures affiliate links (?ref=CODE), shared links (?s=CODE) and campaign links (utm_*), and attributes them once the visitor is signed in. */
export function RefTracker() {
  const pathname = usePathname();
  const { session, me } = useAuth();
  useEffect(() => watchAcquisitionConsent(), []);
  useEffect(() => {
    rememberAcquisition();
    rememberRef();
    rememberShare();
    rememberPath(window.location.pathname, window.location.search);
    if (session && me) {
      void flushRefs();
      void flushShares();
    }
  }, [pathname, session, me]);
  return null;
}
