// The dashboard card «Dinero para retirar» shows one situation at a time, and says the same as Finanzas.
import { sellerWithdrawal } from '../../frontend/src/lib/seller-withdrawal';

const finance = (available: string, extra: object = {}) => ({ balances: { available }, payoutPolicy: { minimum: '25.00' }, openPayouts: [], ...extra });
const payout = (amount: string, status: string) => ({ amount, status });

describe('what a store can do with its money', () => {
  it('can be requested from exactly the minimum', () => {
    expect(sellerWithdrawal(finance('25.00'))).toMatchObject({ state: 'READY', canRequest: true, withdrawable: 25, missing: 0, progress: 100 });
    expect(sellerWithdrawal(finance('118.08'))).toMatchObject({ state: 'READY', withdrawable: 118.08, progress: 100 });
    expect(sellerWithdrawal(finance('24.99'))).toMatchObject({ state: 'BELOW_MINIMUM', canRequest: false, missing: 0.01 });
  });

  it('says how much is left to reach it', () => {
    expect(sellerWithdrawal(finance('10.00'))).toMatchObject({ state: 'BELOW_MINIMUM', missing: 15, progress: 40 });
    expect(sellerWithdrawal(finance('10.10')).missing).toBe(14.9);
  });

  it('does not count the money held by the rolling reserve', () => {
    expect(sellerWithdrawal(finance('27.00', { reserve: { withdrawable: '24.30' } }))).toMatchObject({ state: 'BELOW_MINIMUM', withdrawable: 24.3, missing: 0.7 });
  });

  it('shows a withdrawal on its way before anything else, even with enough money for another', () => {
    const w = sellerWithdrawal(finance('40.00', { openPayouts: [payout('118.08', 'APPROVED')] }));
    expect(w).toMatchObject({ state: 'IN_PROGRESS', inProgress: 118.08, step: 'APPROVED', openCount: 1, canRequest: true });
  });

  it('adds up several withdrawals and gives a status only when they share it', () => {
    const w = (a: string, b: string) => sellerWithdrawal(finance('0.00', { openPayouts: [payout('30.10', a), payout('25.20', b)] }));
    expect(w('REQUESTED', 'APPROVAL_REQUIRED')).toMatchObject({ inProgress: 55.3, openCount: 2, step: 'PENDING' });
    expect(w('APPROVED', 'PROCESSING').step).toBeNull();
  });

  it('never offers an empty or negative balance, with or without a minimum', () => {
    for (const available of ['0.00', '-3.00'])
      for (const payoutPolicy of [null, { minimum: '0.00' }])
        expect(sellerWithdrawal(finance(available, { payoutPolicy }))).toMatchObject({ state: 'BELOW_MINIMUM', canRequest: false, progress: 0 });
    expect(sellerWithdrawal(finance('0.50', { payoutPolicy: null }))).toMatchObject({ state: 'READY', canRequest: true });
  });
});
