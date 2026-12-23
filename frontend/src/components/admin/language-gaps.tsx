'use client';
import { useState } from 'react';
import { Languages } from 'lucide-react';
import { t } from '@/lib/i18n';
import type { LanguageGap } from '@/lib/language-gaps';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/misc';

/**
 * Asks before saving texts that lack one of the site's languages. `check(gaps, save)` saves at once when
 * nothing is missing; render `dialog` in the page.
 */
export function useLanguageCheck() {
  const [pending, setPending] = useState<{ gaps: LanguageGap[]; save: () => void } | null>(null);
  const check = (gaps: LanguageGap[], save: () => void) => (gaps.length ? setPending({ gaps, save }) : save());
  const close = () => setPending(null);
  const dialog = pending && (
    <Dialog open onOpenChange={(o) => !o && close()} title={t('Faltan traducciones')}
      description={t('Quien use un idioma que falta verá ese texto en otro idioma.')}
      footer={<>
        <Button variant="secondary" onClick={() => { close(); pending.save(); }} data-language-gaps-save>{t('Guardar de todos modos')}</Button>
        <Button onClick={close} data-language-gaps-back>{t('Volver y completar')}</Button>
      </>}>
      <ul className="space-y-3 text-sm" data-language-gaps>
        {pending.gaps.map((g, i) => (
          <li key={i} className="flex items-start gap-2">
            <Languages className="mt-0.5 size-4 shrink-0 text-amber-600" />
            <span><b className="block">{t(g.label, { n: g.n, a: g.a && t(g.a) })}</b><span className="text-muted">{t('Falta en: {a}', { a: g.missing.join(', ') })}</span></span>
          </li>
        ))}
      </ul>
    </Dialog>
  );
  return { check, dialog };
}
