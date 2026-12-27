import { toMinor } from '../src/common/money';
import { DEFAULT_HUB_MONEY, hubBalance, HubFigures, hubLaunchReady, hubRefundDefaults, invalidHubMoney, mustRefundFee, normalizeHubMoney, splitHubFee } from '../src/hubs/hub-money';

const S = DEFAULT_HUB_MONEY;
const money = (matured: string, used = '0', debt = '0'): HubFigures => ({ matured: toMinor(matured), used: toMinor(used), debt: toMinor(debt) });

describe('Hub money: split and balance', () => {
  it('splits the fee without losing a cent', () => {
    for (let c = 1; c <= 2500; c++) {
      const fee = BigInt(c) * toMinor('0.01');
      const { hub, platform } = splitHubFee(fee, 80);
      expect(hub + platform).toBe(fee);
      expect(hub >= 0n && platform >= 0n).toBe(true);
    }
    expect(splitHubFee(toMinor('5'), 80)).toEqual({ hub: toMinor('4'), platform: toMinor('1') });
    expect([splitHubFee(toMinor('5'), 100).platform, splitHubFee(toMinor('5'), 0).hub]).toEqual([0n, 0n]);
  });

  it('keeps part as a guarantee up to its limit, and pays from the minimum on', () => {
    expect(hubBalance(money('30'), S, false)).toMatchObject({ guarantee: toMinor('6'), payable: toMinor('24'), canPay: false });
    expect(hubBalance(money('31.25'), S, false)).toMatchObject({ payable: toMinor('25'), canPay: true });
    expect(hubBalance(money('1000'), S, false)).toMatchObject({ guarantee: toMinor('50'), payable: toMinor('950') });
    // Already paid once: the guarantee follows everything earned, not each payment.
    expect(hubBalance(money('100', '80'), S, false)).toMatchObject({ guarantee: toMinor('20'), payable: 0n, canPay: false });
    expect(hubBalance(money('100', '80'), S, true)).toMatchObject({ guarantee: 0n, payable: toMinor('20'), canPay: true });
    expect(hubBalance(money('0'), { ...S, minimumPayout: 0 }, false).canPay).toBe(false);
  });

  it('a debt goes first, and a balance is never negative', () => {
    expect(hubBalance(money('60', '0', '40'), S, false)).toMatchObject({ guarantee: toMinor('12'), payable: toMinor('8') });
    expect(hubBalance(money('60', '0', '90'), S, true)).toMatchObject({ guarantee: 0n, payable: 0n, canPay: false });
    expect(hubBalance(money('10', '30'), S, true)).toMatchObject({ balance: 0n, payable: 0n });
  });
});

describe('Hub money: who answers for a package', () => {
  const k = { status: 'RETURNED', received: true, damaged: false, expired: true, keepAgreed: true };
  it('the fee is kept only from who accepted it and had the package waiting', () => {
    expect(hubRefundDefaults(k)).toEqual({ liable: 'STORE', refundFee: false, restock: true });
    for (const x of [{ keepAgreed: false }, { expired: false }, { damaged: true }]) expect(hubRefundDefaults({ ...k, ...x }).refundFee).toBe(true);
    expect(hubRefundDefaults({ ...k, status: 'LOST' })).toEqual({ liable: 'HUB', refundFee: true, restock: false });
    expect(hubRefundDefaults({ ...k, status: 'LOST', received: false }).liable).toBe('STORE');
    expect([mustRefundFee({ ...k, liable: 'STORE' }), mustRefundFee({ ...k, liable: 'HUB' }), mustRefundFee({ ...k, status: 'LOST', liable: 'STORE' }), mustRefundFee({ ...k, keepAgreed: false, liable: 'STORE' })]).toEqual([false, true, true, true]);
  });
});

describe('Hub money: settings', () => {
  it('refuses values out of range and repairs stored ones', () => {
    expect(invalidHubMoney(S)).toBeNull();
    expect(invalidHubMoney(null)).toBeTruthy();
    for (const x of [{ hubSharePercent: 101 }, { holdDays: -1 }, { minimumPayout: '' as any }, { guaranteePercent: 200 }, { guaranteeAmount: 9999 }]) expect(invalidHubMoney({ ...S, ...x })).toBeTruthy();
    expect(normalizeHubMoney(undefined)).toEqual(S);
    expect(normalizeHubMoney({ hubSharePercent: 70, holdDays: 'x', checks: { legal: 'yes', processor: true } })).toEqual({ ...S, hubSharePercent: 70, checks: { processor: true, legal: false, rehearsal: false } });
  });
  it('is off until the three checks are confirmed', () => {
    expect(hubLaunchReady(S)).toBe(false);
    expect(hubLaunchReady({ ...S, checks: { processor: true, legal: true, rehearsal: false } })).toBe(false);
    expect(hubLaunchReady({ ...S, checks: { processor: true, legal: true, rehearsal: true } })).toBe(true);
  });
});
