'use client';
import { Handshake } from 'lucide-react';
import { t } from '@/lib/i18n';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';

/**
 * Setting finance.affiliate_payouts (Admin → Configuración → Comisiones): smallest amount paid to an affiliate.
 * Limits are enforced by the API (backend/src/promotions/affiliate-payout-settings.ts).
 */
export function AffiliatePayoutSettingsCard({ value, onChange }: { value: any; onChange: (v: any) => void }) {
  return (
    <Card className="mt-5" data-affiliate-payout-settings>
      <CardHeader icon={<Handshake />} title={t('Pagos a afiliados')} subtitle={t('Desde qué monto se le puede pagar a un afiliado.')} />
      <div className="p-5">
        <Field label={t('Monto mínimo para pagar a un afiliado')} hint={t('Entre 0 y 1000, en la moneda del marketplace. Con 0 no hay mínimo. Lo que no llega al mínimo se sigue acumulando.')} className="max-w-md">
          <Input rule="money" value={String(value?.minimumAmount ?? '')} onChange={(e) => onChange({ ...value, minimumAmount: e.target.value.replace(/[^\d.]/g, '') })} />
        </Field>
      </div>
    </Card>
  );
}
