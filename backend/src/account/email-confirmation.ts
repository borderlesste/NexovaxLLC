import { timingSafeEqual } from 'node:crypto';
import { fingerprint } from '../common/crypto';

/**
 * Our own e-mail confirmation token. Supabase magic links must not be used for this: since Auth v2.198.0
 * (supabase/auth#2887) a magic link used on an unconfirmed account deletes the password chosen at sign-up,
 * so the member could not sign in again from any other browser.
 *
 * Layout: `<userId>.<expiry, base 36>.<HMAC of user, address and expiry>`. It carries no personal data and
 * stops working if the account's address changes.
 */
const sign = (userId: string, email: string, expires: string) =>
  fingerprint(`email-confirmation:v1:${userId}:${email.trim().toLowerCase()}:${expires}`);

export function createConfirmationToken(userId: string, email: string, validHours: number, now = Date.now()): string {
  const expires = (now + validHours * 3_600_000).toString(36);
  return `${userId}.${expires}.${sign(userId, email, expires)}`;
}

/** User named by the token, still unproven: check it with `isConfirmationTokenValid` and the stored address. */
export function confirmationTokenUser(token: string): string | null {
  return /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.[0-9a-z]{1,12}\.[0-9a-f]{64}$/.exec(token)?.[1] ?? null;
}

export function isConfirmationTokenValid(token: string, email: string, now = Date.now()): boolean {
  const userId = confirmationTokenUser(token);
  if (!userId) return false;
  const [, expires, signature] = token.split('.');
  const expected = Buffer.from(sign(userId, email, expires), 'hex');
  return timingSafeEqual(expected, Buffer.from(signature, 'hex')) && parseInt(expires, 36) > now;
}
