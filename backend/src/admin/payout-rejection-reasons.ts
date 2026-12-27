import { randomUUID } from 'crypto';

/**
 * Causes offered when a payout method is rejected (Admin → Configuración → Comisiones → Motivos de rechazo).
 * Whoever reviews ticks one or more; the store reads each in its own language, so every text says what is
 * wrong and what to do. The texts chosen are copied to the audit trail: editing the list never changes a past decision.
 */
export const REJECTION_LANGS = ['es', 'en', 'fr', 'ht', 'pt'] as const;
type Lang = (typeof REJECTION_LANGS)[number];
export type RejectionText = Record<Lang, string>;
/** BANK: bank accounts only. WALLET: methods paid to an e-mail or a phone. */
export const REJECTION_KINDS = ['ALL', 'BANK', 'WALLET'] as const;
export interface PayoutRejectionReason extends RejectionText {
  id: string;
  kind: (typeof REJECTION_KINDS)[number];
}

export const REJECTION_LIMITS = { reasons: 20, min: 5, max: 200 } as const;
const ID = /^[\w-]{1,40}$/;

const reason = (id: string, kind: PayoutRejectionReason['kind'], es: string, en: string, fr: string, ht: string, pt: string): PayoutRejectionReason => ({ id, kind, es, en, fr, ht, pt });

export const DEFAULT_PAYOUT_REJECTION_REASONS: PayoutRejectionReason[] = [
  reason('HOLDER_MISMATCH', 'ALL',
    'El titular no es el propietario de la tienda ni su empresa. Usa una cuenta a nombre de uno de los dos.',
    'The holder is neither the store owner nor its company. Use an account in the name of one of them.',
    'Le titulaire n’est ni le propriétaire de la boutique ni son entreprise. Utilisez un compte au nom de l’un des deux.',
    'Titilè a pa ni pwopriyetè boutik la ni konpayi li. Sèvi ak yon kont ki sou non youn nan yo.',
    'O titular não é o proprietário da loja nem a empresa dela. Use uma conta em nome de um dos dois.'),
  reason('HOLDER_INCOMPLETE', 'ALL',
    'Falta el nombre completo del titular. Escríbelo igual que aparece en la cuenta.',
    'The holder’s full name is missing. Write it exactly as it appears on the account.',
    'Le nom complet du titulaire manque. Écrivez-le exactement comme il figure sur le compte.',
    'Non konplè titilè a manke. Ekri li menm jan li parèt sou kont lan.',
    'Falta o nome completo do titular. Escreva-o como aparece na conta.'),
  reason('TAX_FORM_MISMATCH', 'ALL',
    'El titular no coincide con tu formulario W-9 o W-8. Corrige el dato que esté mal.',
    'The holder does not match your W-9 or W-8 form. Correct whichever is wrong.',
    'Le titulaire ne correspond pas à votre formulaire W-9 ou W-8. Corrigez l’information erronée.',
    'Titilè a pa koresponn ak fòmilè W-9 oswa W-8 ou a. Korije sa ki pa bon an.',
    'O titular não coincide com o seu formulário W-9 ou W-8. Corrija o dado que estiver errado.'),
  reason('TAX_FORM_MISSING', 'ALL',
    'Falta tu formulario W-9 o W-8. Envíalo en Finanzas → Datos fiscales.',
    'Your W-9 or W-8 form is missing. Submit it in Finance → Tax details.',
    'Votre formulaire W-9 ou W-8 manque. Envoyez-le dans Finances → Informations fiscales.',
    'Fòmilè W-9 oswa W-8 ou a manke. Voye li nan Finans → Enfòmasyon fiskal.',
    'Falta o seu formulário W-9 ou W-8. Envie-o em Finanças → Dados fiscais.'),
  reason('ACCOUNT_NUMBER', 'BANK',
    'El número de cuenta o IBAN está incompleto o no es válido. Cópialo de tu estado de cuenta.',
    'The account number or IBAN is incomplete or not valid. Copy it from your bank statement.',
    'Le numéro de compte ou l’IBAN est incomplet ou non valide. Copiez-le depuis votre relevé bancaire.',
    'Nimewo kont lan oswa IBAN nan pa konplè oswa li pa valab. Kopye li sou relve bank ou.',
    'O número da conta ou IBAN está incompleto ou não é válido. Copie-o do seu extrato bancário.'),
  reason('ROUTING', 'BANK',
    'Falta el routing, SWIFT o BIC, o no corresponde a tu banco. Pídeselo al banco.',
    'The routing, SWIFT or BIC code is missing or is not your bank’s. Ask your bank for it.',
    'Le code routing, SWIFT ou BIC manque ou n’est pas celui de votre banque. Demandez-le à votre banque.',
    'Kòd routing, SWIFT oswa BIC la manke oswa li pa koresponn ak bank ou. Mande bank la li.',
    'Falta o routing, SWIFT ou BIC, ou não corresponde ao seu banco. Peça-o ao banco.'),
  reason('BANK_DETAILS', 'BANK',
    'El banco, el país o el tipo de cuenta no corresponden a esa cuenta. Revisa esos tres datos.',
    'The bank, country or account type does not match that account. Check those three details.',
    'La banque, le pays ou le type de compte ne correspond pas à ce compte. Vérifiez ces trois informations.',
    'Bank la, peyi a oswa kalite kont lan pa koresponn ak kont sa a. Tcheke twa enfòmasyon sa yo.',
    'O banco, o país ou o tipo de conta não correspondem a essa conta. Confira esses três dados.'),
  reason('WALLET_CONTACT', 'WALLET',
    'El correo o teléfono no está registrado en ese servicio de pago. Escribe el que usas en esa cuenta.',
    'The e-mail or phone is not registered with that payment service. Enter the one you use for that account.',
    'L’e-mail ou le téléphone n’est pas enregistré auprès de ce service de paiement. Saisissez celui de ce compte.',
    'Imèl la oswa telefòn nan pa anrejistre nan sèvis peman sa a. Mete sa ou itilize pou kont sa a.',
    'O e-mail ou telefone não está cadastrado nesse serviço de pagamento. Informe o que você usa nessa conta.'),
  reason('CURRENCY', 'ALL',
    'La cuenta no recibe la moneda elegida. Elige otra moneda o usa otra cuenta.',
    'The account does not accept the chosen currency. Choose another currency or use another account.',
    'Le compte n’accepte pas la devise choisie. Choisissez une autre devise ou utilisez un autre compte.',
    'Kont lan pa resevwa lajan ou chwazi a. Chwazi yon lòt lajan oswa sèvi ak yon lòt kont.',
    'A conta não recebe a moeda escolhida. Escolha outra moeda ou use outra conta.'),
  reason('OWNERSHIP', 'ALL',
    'No pudimos confirmar que la cuenta sea tuya. Usa una cuenta a tu nombre o al de tu empresa.',
    'We could not confirm that the account is yours. Use an account in your name or your company’s.',
    'Nous n’avons pas pu confirmer que le compte vous appartient. Utilisez un compte à votre nom ou à celui de votre entreprise.',
    'Nou pa t ka konfime kont lan se pou ou. Sèvi ak yon kont ki sou non ou oswa sou non konpayi ou.',
    'Não conseguimos confirmar que a conta é sua. Use uma conta em seu nome ou no da sua empresa.'),
];

const clean = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export function normalizePayoutRejectionReasons(v: unknown): PayoutRejectionReason[] {
  const seen = new Set<string>();
  const out = (Array.isArray(v) ? v : [])
    .filter((r) => r && typeof r === 'object' && clean(r.es))
    .slice(0, REJECTION_LIMITS.reasons)
    .map((r): PayoutRejectionReason => {
      const id = typeof r.id === 'string' && ID.test(r.id) && !seen.has(r.id) ? r.id : randomUUID();
      seen.add(id);
      const texts = Object.fromEntries(REJECTION_LANGS.map((l) => [l, clean(r[l]).slice(0, REJECTION_LIMITS.max)])) as RejectionText;
      return { id, kind: REJECTION_KINDS.includes(r.kind) ? r.kind : 'ALL', ...texts };
    });
  return out.length ? out : DEFAULT_PAYOUT_REJECTION_REASONS;
}

/** Message for the admin when the list can't be saved (null = valid). */
export function invalidPayoutRejectionReasons(v: unknown): string | null {
  if (!Array.isArray(v) || !v.length) return 'Indica al menos un motivo de rechazo.';
  if (v.length > REJECTION_LIMITS.reasons) return `Máximo ${REJECTION_LIMITS.reasons} motivos.`;
  const ok = (t: string, optional: boolean) => (optional && !t) || (t.length >= REJECTION_LIMITS.min && t.length <= REJECTION_LIMITS.max && !/[\u0000-\u001f<>]/.test(t));
  if (v.some((r) => !r || typeof r !== 'object' || REJECTION_LANGS.some((l) => !ok(clean(r[l]), l !== 'es'))))
    return 'Cada motivo de rechazo necesita su texto en español, de 5 a 200 caracteres y sin etiquetas.';
  return null;
}

/** The text in that language; a language left empty reads in English, or else in Spanish. */
export const rejectionText = (r: Partial<RejectionText>, lang: Lang) => r[lang] || (lang !== 'es' && r.en) || r.es || '';

/** Texts of the chosen causes, in the order of the list and complete in the five languages. Null when none was chosen or one is no longer in the list. */
export function chosenRejections(list: PayoutRejectionReason[], ids: string[] | undefined): { ids: string[]; texts: RejectionText[] } | null {
  const wanted = new Set(ids ?? []);
  const chosen = list.filter((r) => wanted.has(r.id));
  if (!chosen.length || chosen.length !== wanted.size) return null;
  return { ids: chosen.map((r) => r.id), texts: chosen.map((r) => Object.fromEntries(REJECTION_LANGS.map((l) => [l, rejectionText(r, l)])) as RejectionText) };
}
