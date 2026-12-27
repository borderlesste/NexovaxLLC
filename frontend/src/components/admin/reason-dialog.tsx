'use client';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Textarea } from '@/components/ui/input';
import { Dialog } from '@/components/ui/misc';
import { t } from '@/lib/i18n';

/**
 * Confirmation of a staff action, with its reason. Closing it in any way (Cancel, ✕, Escape, outside)
 * sends nothing. Mount it only while it is needed, so each time it opens with an empty reason.
 */
export function ReasonDialog({ title, description, confirmLabel, reason = 'required', danger = true, children, onClose, onConfirm }: {
  title: string;
  description?: string;
  confirmLabel: string;
  /** Whether the reason is asked for: compulsory, optional or not at all. */
  reason?: 'required' | 'optional' | 'none';
  danger?: boolean;
  children?: React.ReactNode;
  onClose: () => void;
  /** Resolves to true when the action was done (the dialog then closes); the caller shows any error. */
  onConfirm: (reason: string) => Promise<boolean>;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    setBusy(true);
    try {
      if (await onConfirm(text.trim())) onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()} title={title} description={description}
      footer={<>
        <Button variant="secondary" disabled={busy} onClick={onClose}>{t('Cancelar')}</Button>
        <Button variant={danger ? 'dangerSolid' : 'primary'} loading={busy} disabled={reason === 'required' && !text.trim()} onClick={confirm} data-reason-confirm>{confirmLabel}</Button>
      </>}>
      {children}
      {reason !== 'none' && (
        <Field label={t('Motivo')} required={reason === 'required'} hint={reason === 'optional' ? t('(opcional)') : undefined}>
          <Textarea rows={3} maxLength={300} value={text} onChange={(e) => setText(e.target.value)} data-reason-text />
        </Field>
      )}
    </Dialog>
  );
}
