'use client';
import { Coins } from 'lucide-react';
import { setCurrencyChoice, toLocal, useAvailableLocalCurrency, useCurrencyChoice, useFxDisplay, useLocalCurrency } from '@/lib/fx';
import { getIntlLocale, t } from '@/lib/i18n';
import { cn, currencyDigits, fmtDate, money } from '@/lib/utils';

/** "≈ RD$ 1,234.56": approximate amount in the buyer's local currency. */
function approx(amount: string | number | null | undefined, local: NonNullable<ReturnType<typeof useLocalCurrency>>) {
  const digits = currencyDigits(local.code);
  return `≈ ${money(toLocal(amount, local, digits), local.code)}`;
}

/**
 * A catalog price (cards, product page). With a local currency it shows the approximate local amount
 * first and the real price below; otherwise the price exactly as before.
 */
export function Price({ amount, className, baseClassName, strike }: { amount: string | number | null | undefined; className?: string; baseClassName?: string; strike?: boolean }) {
  const local = useLocalCurrency();
  if (amount == null || amount === '') return <span className={className}>—</span>;
  if (!local) return <span className={className}>{money(amount)}</span>;
  if (strike) return <span className={className}>{approx(amount, local)}</span>;
  return (
    <span className="inline-flex flex-col leading-tight" data-local-price={local.code}>
      <span className={className}>{approx(amount, local)}</span>
      <span className={cn('text-xs font-medium text-muted', baseClassName)} title={t('Precio que se cobra')}>{money(amount)}</span>
    </span>
  );
}

/** Small "≈ RD$ …" line under an amount that is charged in the marketplace currency (cart, checkout). */
export function LocalEquivalent({ amount, className }: { amount: string | number | null | undefined; className?: string }) {
  const local = useLocalCurrency();
  if (!local || amount == null) return null;
  return <span className={cn('block text-xs font-medium text-muted', className)}>{approx(amount, local)}</span>;
}

/** 1 USD = 63.12 DOP · date */
export function RateLine({ className }: { className?: string }) {
  const local = useLocalCurrency();
  const fx = useFxDisplay();
  if (!local) return null;
  const rate = local.rate.toLocaleString(getIntlLocale(), { maximumFractionDigits: 4 });
  return (
    <span className={cn('block text-xs text-muted', className)}>
      {t('Tasa del día: 1 {b} = {r} {c} ({d}).', { b: local.base, r: rate, c: local.code, d: fmtDate(local.rateAt) })}
      {fx?.attribution && <> <a href={fx.attribution.url} target="_blank" rel="noopener noreferrer" className="underline">{fx.attribution.text}</a></>}
    </span>
  );
}

/** Checkout: the card is charged in the marketplace currency; the local amount is only a reference. */
export function ChargeNotice({ total, currency, className }: { total: string | number; currency?: string; className?: string }) {
  const local = useLocalCurrency();
  if (!local || (currency && currency !== local.base)) return null;
  return (
    <div className={cn('rounded-xl border border-line bg-white px-4 py-3 text-xs text-muted', className)} data-charge-notice>
      <p>
        {t('Se cobrará {a} en {b}. Equivale a {l} aproximadamente.', { a: money(total, local.base), b: local.base, l: approx(total, local).replace('≈ ', '') })}
      </p>
      <RateLine />
      <p className="mt-1">{t('Tu banco puede usar su propia tasa de cambio y cobrar una comisión.')}</p>
    </div>
  );
}

/** Header switch between the local currency and the marketplace currency. */
export function CurrencySwitch({ className }: { className?: string }) {
  const available = useAvailableLocalCurrency();
  const fx = useFxDisplay();
  const choice = useCurrencyChoice();
  if (!available || !fx?.showSelector) return null;
  const options = [
    { key: 'LOCAL' as const, code: available.code },
    { key: 'BASE' as const, code: available.base },
  ];
  return (
    <div className={cn('items-center gap-1 rounded-lg border border-line p-0.5 text-xs font-semibold', className)} role="group" aria-label={t('Moneda de los precios')}>
      <Coins className="ml-1 size-3.5 text-brand-600" aria-hidden />
      {options.map((o) => (
        <button key={o.key} type="button" aria-pressed={choice === o.key} onClick={() => setCurrencyChoice(o.key)}
          className={cn('rounded-md px-2 py-1', choice === o.key ? 'bg-brand-50 text-brand-700' : 'text-muted hover:text-ink')}
          title={o.key === 'BASE' ? t('Ver precios en {c}', { c: o.code }) : t('Ver precios aproximados en {c}', { c: o.code })}>
          {o.code}
        </button>
      ))}
    </div>
  );
}

/** Order (receipt, order page): local equivalent frozen at checkout, with the rate the buyer saw. */
export function OrderLocalEquivalent({ fx, className }: { fx?: { baseCurrency: string; currency: string; rate: number; rateAt: string; localTotal: string } | null; className?: string }) {
  if (!fx) return null;
  const rate = Number(fx.rate).toLocaleString(getIntlLocale(), { maximumFractionDigits: 4 });
  return (
    <div className={cn('text-xs text-muted', className)} data-order-local-equivalent>
      <p>{t('Cobrado en {b}. Equivale a ≈ {l}.', { b: fx.baseCurrency, l: money(fx.localTotal, fx.currency) })}</p>
      <p>{t('Tasa del día de la compra: 1 {b} = {r} {c} ({d}). Tu banco puede usar su propia tasa.', { b: fx.baseCurrency, r: rate, c: fx.currency, d: fmtDate(fx.rateAt) })}</p>
    </div>
  );
}
