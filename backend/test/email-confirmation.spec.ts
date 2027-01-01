jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}) }));

import { config } from '../src/config';
import { AccountService } from '../src/account/account.service';
import { confirmationTokenUser, createConfirmationToken, isConfirmationTokenValid } from '../src/account/email-confirmation';

const ID = '10000000-0000-4000-8000-000000000001';
const OTHER = '10000000-0000-4000-8000-000000000002';
const EMAIL = 'member@example.com';
(config as { dataEncryptionKey?: string }).dataEncryptionKey = Buffer.alloc(32, 7).toString('base64');

/**
 * Stands in for Supabase Auth v2.198.0+: signing in with a magic link deletes the password of an account
 * that is not confirmed yet (supabase/auth#2887).
 */
function fixture(status = 'PENDING_VERIFICATION') {
  const row = { email: EMAIL, status, email_verified_at: null as Date | null, password: 'chosen-at-sign-up' as string | null };
  const supa = {
    confirmEmail: jest.fn(async () => { row.email_verified_at = new Date(); }),
    signInTokenHash: jest.fn(async () => {
      if (!row.email_verified_at) row.password = null;
      return 'one-time' as string | null;
    }),
  };
  const db = { one: jest.fn(async (_sql: string, [id]: string[]) => (id === ID ? row : null)) };
  const account = new AccountService(db as never, supa as never, {} as never, {} as never, {} as never);
  return { account, supa, db, row };
}

describe('confirmation link of a new account', () => {
  it('confirms the address, keeps the password and signs in', async () => {
    const { account, row } = fixture();
    await expect(account.confirmEmail(createConfirmationToken(ID, EMAIL, 24))).resolves.toEqual({ confirmed: true, signInToken: 'one-time' });
    expect(row.email_verified_at).toBeInstanceOf(Date);
    expect(row.password).toBe('chosen-at-sign-up');
  });

  it('opened twice, says it is confirmed but does not sign in again', async () => {
    const { account, supa } = fixture();
    const token = createConfirmationToken(ID, EMAIL, 24);
    await account.confirmEmail(token);
    await expect(account.confirmEmail(token)).resolves.toEqual({ confirmed: true, signInToken: null });
    expect(supa.signInTokenHash).toHaveBeenCalledTimes(1);
  });

  it('stays confirmed when the sign-in token cannot be made', async () => {
    const { account, supa } = fixture();
    supa.signInTokenHash.mockResolvedValueOnce(null);
    await expect(account.confirmEmail(createConfirmationToken(ID, EMAIL, 24))).resolves.toEqual({ confirmed: true, signInToken: null });
  });

  it('refuses forged, expired, foreign and malformed links', async () => {
    const { account, supa, row } = fixture();
    const good = createConfirmationToken(ID, EMAIL, 24);
    const later = good.split('.');
    later[1] = (Date.now() + 999 * 3_600_000).toString(36);
    for (const bad of [
      good.replace(ID, OTHER),
      later.join('.'),
      `${good.slice(0, -1)}${good.endsWith('0') ? '1' : '0'}`,
      createConfirmationToken(ID, EMAIL, 24, Date.now() - 25 * 3_600_000),
      createConfirmationToken(ID, 'old@example.com', 24),
      '', 'x.y.z', `${good}.extra`,
    ]) await expect(account.confirmEmail(bad)).rejects.toMatchObject({ code: 'CONFIRMATION_LINK_INVALID' });
    expect(supa.confirmEmail).not.toHaveBeenCalled();
    expect(row.email_verified_at).toBeNull();
  });

  it('does not confirm a suspended account', async () => {
    const { account, supa } = fixture('SUSPENDED');
    await expect(account.confirmEmail(createConfirmationToken(ID, EMAIL, 24))).rejects.toMatchObject({ code: 'ACCOUNT_RESTRICTED' });
    expect(supa.confirmEmail).not.toHaveBeenCalled();
  });

  it('carries no address and ignores its capitals', () => {
    const token = createConfirmationToken(ID, 'Member@Example.com ', 1);
    expect(token).not.toContain('@');
    expect(confirmationTokenUser(token)).toBe(ID);
    expect(isConfirmationTokenValid(token, EMAIL)).toBe(true);
  });
});
