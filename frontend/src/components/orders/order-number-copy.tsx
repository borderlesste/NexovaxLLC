'use client';
import { Copy } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';

/** Copies the order number; shown in the page header so the number is not repeated in the summary card. */
export function OrderNumberCopy({ number }: { number: string }) {
  return (
    <Button size="sm" variant="outline" onClick={() => navigator.clipboard.writeText(number).then(() => toast.success(t('Copiado.')))}>
      <Copy /> {t('Copiar número')}
    </Button>
  );
}
