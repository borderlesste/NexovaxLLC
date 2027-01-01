/**
 * Security controls an administrator can tune (Admin → Configuración → Seguridad).
 * Every value is clamped to a safe range so a typo can never switch a protection off entirely.
 */
export interface SecurityControls {
  /** Days a delivered order's seller funds stay pending before they can be paid out (dispute window). */
  payoutHoldDays: number;
  /** Minutes an unpaid card or PayPal purchase keeps its inventory reserved. */
  onlinePaymentReserveMinutes: number;
  /** Hours an unpaid bank-transfer order keeps its inventory reserved. */
  bankTransferReserveHours: number;
  /** Most unpaid bank-transfer orders one buyer may have open at once. */
  bankTransferMaxOpenOrders: number;
  /** Password-recovery e-mails per address per hour. */
  passwordRecoveryPerHour: number;
  /** Hours the link that confirms a new account's address stays valid. */
  emailConfirmationHours: number;
  /** Days «Identidad verificada» documents are kept after the decision, then deleted. */
  identityDocRetentionDays: number;
  /** Distinct non-existent coupon codes one buyer may try per hour before coupons are refused (code guessing). */
  couponFailedAttemptsPerHour: number;
  /** Ofertas: days before a store can send another campaign for the same product. */
  offerProductCooldownDays: number;
  /** Ofertas: days a buyer who got an offer from a store won't get another one from that store. */
  offerPerStoreDays: number;
  /** Ofertas: most offers (all stores) one buyer receives in 7 days. */
  offerMaxPerBuyerWeek: number;
  /** Ofertas: most buyers one campaign reaches. */
  offerMaxRecipients: number;
  /** Chat: messages one account may report per day. */
  chatReportsPerDay: number;
  /** Chat: distinct reports that hide a message automatically until a moderator reviews it. */
  chatReportsToAutoHide: number;
  /** Chat: default days a moderator's messaging restriction lasts. */
  chatRestrictionDays: number;
  /** Chat: saved replies one store can keep. */
  sellerSavedRepliesMax: number;
  /** Chat: hours before the same conversation gets the store's automatic reply again. */
  autoReplyIntervalHours: number;
  /** Support: days after a report is resolved during which the customer can rate the help. */
  supportRatingDays: number;
  /** Data retention: days the e-mail log (recipient, subject) is kept. */
  emailLogRetentionDays: number;
  /** Data retention: days the raw payload of a processed payment/shipping webhook is kept (the record itself stays). */
  webhookPayloadRetentionDays: number;
  /** Data retention: days read or dismissed notifications are kept (unread ones stay). */
  readNotificationRetentionDays: number;
  /** Bell: days a read notice still appears under «Anteriores» in the bell; afterwards it is archived (history only). */
  notificationBellArchiveDays: number;
  /** Stripe/PayPal fees: captured charges looked up per run of the 30-minute job. */
  processorFeeBatchSize: number;
  /** Stripe/PayPal fees: minutes before looking again at a charge not settled yet (doubles each attempt, at most a day). */
  processorFeeRetryMinutes: number;
  /** Stripe/PayPal fees: lookups of one charge before it goes to manual review in Admin → Finanzas. */
  processorFeeMaxAttempts: number;
  /** Stripe payouts: days back the job looks for payouts to the bank (paid or returned) to book them. */
  processorPayoutLookbackDays: number;
}

export const SECURITY_CONTROL_LIMITS: Record<keyof SecurityControls, [min: number, max: number, def: number]> = {
  payoutHoldDays: [1, 90, 7],
  onlinePaymentReserveMinutes: [15, 120, 30],
  bankTransferReserveHours: [1, 168, 24],
  bankTransferMaxOpenOrders: [1, 20, 3],
  passwordRecoveryPerHour: [1, 10, 3],
  emailConfirmationHours: [1, 168, 24],
  identityDocRetentionDays: [7, 180, 30],
  couponFailedAttemptsPerHour: [3, 50, 10],
  offerProductCooldownDays: [1, 90, 7],
  offerPerStoreDays: [1, 90, 7],
  offerMaxPerBuyerWeek: [1, 20, 3],
  offerMaxRecipients: [100, 50000, 5000],
  chatReportsPerDay: [5, 100, 20],
  chatReportsToAutoHide: [2, 20, 3],
  chatRestrictionDays: [1, 365, 7],
  sellerSavedRepliesMax: [5, 200, 50],
  autoReplyIntervalHours: [1, 72, 12],
  supportRatingDays: [1, 90, 14],
  emailLogRetentionDays: [90, 1825, 365],
  webhookPayloadRetentionDays: [30, 365, 90],
  readNotificationRetentionDays: [30, 1825, 365],
  notificationBellArchiveDays: [1, 365, 30],
  processorFeeBatchSize: [5, 200, 25],
  processorFeeRetryMinutes: [15, 1440, 60],
  processorFeeMaxAttempts: [3, 50, 12],
  processorPayoutLookbackDays: [7, 90, 30],
};

export const DEFAULT_SECURITY_CONTROLS: SecurityControls = Object.fromEntries(
  Object.entries(SECURITY_CONTROL_LIMITS).map(([k, [, , d]]) => [k, d]),
) as unknown as SecurityControls;

export function normalizeSecurityControls(v: unknown): SecurityControls {
  const out: any = {};
  for (const [k, [min, max, def]] of Object.entries(SECURITY_CONTROL_LIMITS)) {
    const n = Number((v as any)?.[k]);
    out[k] = Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
  }
  return out;
}

/** Strict validation for an admin save: rejects out-of-range values instead of clamping them. */
export function invalidSecurityControl(v: unknown): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'security.controls';
  for (const [k, [min, max]] of Object.entries(SECURITY_CONTROL_LIMITS)) {
    const n = (v as any)[k];
    if (n == null) continue;
    if (!Number.isInteger(n) || n < min || n > max) return k;
  }
  for (const k of Object.keys(v)) if (!(k in SECURITY_CONTROL_LIMITS)) return k;
  return null;
}
