/**
 * Currencies the marketplace can run in (Admin → Configuración → Moneda).
 * Every one has two decimals: prices, taxes, discounts, the ledger and the processors all work in
 * hundredths. Zero-decimal currencies (CLP, JPY…) and three-decimal ones (KWD…) stay out until
 * that precision is modelled end to end; otherwise a charge could differ from the order total.
 */
export const MARKETPLACE_CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'MXN', 'DOP', 'COP', 'PEN', 'ARS', 'BRL'];

/**
 * Currencies PayPal takes payments in (https://developer.paypal.com/api/rest/reference/currency-codes/).
 * BRL works only with a Brazilian PayPal account; PayPal itself refuses it otherwise.
 */
const PAYPAL_CURRENCIES = new Set(['AUD', 'BRL', 'CAD', 'CHF', 'CZK', 'DKK', 'EUR', 'GBP', 'HKD', 'HUF', 'ILS', 'JPY', 'MXN', 'NOK', 'NZD', 'PHP', 'PLN', 'SEK', 'SGD', 'THB', 'TWD', 'USD']);

export const paypalSupports = (currency: string) => PAYPAL_CURRENCIES.has(currency.toUpperCase());

/**
 * Currencies charged without decimals (https://docs.stripe.com/currencies#zero-decimal). Not the
 * runtime's Intl data on purpose: it shows COP without cents, while processors charge COP in cents.
 */
export const ZERO_DECIMAL_CURRENCIES = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF']);

/** Decimals an amount in this currency is shown and charged with. */
export const currencyDigits = (currency: string) => (ZERO_DECIMAL_CURRENCIES.has(currency.toUpperCase()) ? 0 : 2);
