/** What the store can do with its money right now. Finanzas and the dashboard card both read it from here, so they never disagree. */
export interface SellerWithdrawal {
  /** The only situation the dashboard card shows: a withdrawal on its way comes first, then whether the minimum is reached. */
  state: 'IN_PROGRESS' | 'READY' | 'BELOW_MINIMUM';
  /** Money of the open withdrawals together. */
  inProgress: number;
  openCount: number;
  /** Status shared by every open withdrawal; null when they are at different steps. */
  step: PayoutStep | null;
  /** What can be asked for now, without the part held by the rolling reserve. */
  withdrawable: number;
  /** Smallest withdrawal of the payout policy (0 when there is none). */
  minimum: number;
  /** How much is left to reach the minimum. */
  missing: number;
  /** 0–100, how close the money is to the minimum. */
  progress: number;
  canRequest: boolean;
}

export type PayoutStep = 'PENDING' | 'APPROVED' | 'PROCESSING';

const STEP: Record<string, PayoutStep> = { REQUESTED: 'PENDING', APPROVAL_REQUIRED: 'PENDING', APPROVED: 'APPROVED', PROCESSING: 'PROCESSING' };

type Finance = {
  balances: { available: string };
  reserve?: { withdrawable: string } | null;
  payoutPolicy?: { minimum: string } | null;
  openPayouts?: { amount: string; status: string }[];
};

/** Sums and differences are made in cents, so 25 − 10.10 is 14.90. */
const cents = (v: string | number | null | undefined) => Math.round(Number(v ?? 0) * 100);

export function sellerWithdrawal(d: Finance): SellerWithdrawal {
  const open = d.openPayouts ?? [];
  const can = cents(d.reserve ? d.reserve.withdrawable : d.balances.available);
  const min = cents(d.payoutPolicy?.minimum);
  const canRequest = can > 0 && can >= min;
  const steps = new Set(open.map((p) => STEP[p.status] ?? 'PENDING'));
  return {
    state: open.length ? 'IN_PROGRESS' : canRequest ? 'READY' : 'BELOW_MINIMUM',
    inProgress: open.reduce((a, p) => a + cents(p.amount), 0) / 100,
    openCount: open.length,
    step: steps.size === 1 ? [...steps][0] : null,
    withdrawable: can / 100,
    minimum: min / 100,
    missing: canRequest ? 0 : Math.max(0, min - can) / 100,
    progress: canRequest ? 100 : min > 0 ? Math.min(100, Math.max(0, Math.round((can / min) * 100))) : 0,
    canRequest,
  };
}

/** Withdrawals still on their way; the others are paid or went back to the balance. */
export const OPEN_PAYOUT = Object.keys(STEP);

/** Where a withdrawal goes. Wallets paid by e-mail have no last digits. */
export const payoutDestination = (label?: string | null, last4?: string | null) => [label, last4 && `****${last4}`].filter(Boolean).join(' ');
