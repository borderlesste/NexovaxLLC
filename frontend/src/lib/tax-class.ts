import { t } from './i18n';

/** Tax classes of a category or a product, in the order they are offered. */
export const taxClassOptions = (): [string, string][] => [
  ['STANDARD', t('General (tasa normal)')],
  ['CLOTHING', t('Ropa (regla de cada estado)')],
  ['REDUCED', t('Reducida')],
  ['EXEMPT', t('Exenta (sin impuesto)')],
];

export const taxClassLabel = (code?: string | null) => taxClassOptions().find(([c]) => c === (code || 'STANDARD'))?.[1] ?? '';
