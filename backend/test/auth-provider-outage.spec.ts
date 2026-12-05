// NEXOVAX-API-7: Supabase Auth answered 503/502 for about a minute and every login became a Sentry error.
process.env.SUPABASE_PUBLISHABLE_KEY ??= 'sb_publishable_test';
import { HttpStatus } from '@nestjs/common';
import { UpstreamUnavailableError } from '../src/common/errors';
import { SupabaseAdminService } from '../src/storage/supabase-admin.service';

const session = { access_token: 'a', refresh_token: 'r', expires_in: 3600, expires_at: 1, token_type: 'bearer', user: { id: 'u' } };
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('sign-in while the auth provider is down', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });
  const service = () => new SupabaseAdminService({} as any);

  it('retries a transient 503 and signs in when the provider recovers', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(json(503, { message: 'Service Unavailable' }))
      .mockResolvedValueOnce(json(200, session));
    global.fetch = fetchMock as any;
    const res = await service().signInWithPassword('a@b.co', 'secret');
    expect(res.access_token).toBe('a');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('answers 503 as a temporary outage (not a 502 bug) when the provider stays down', async () => {
    const fetchMock = jest.fn().mockImplementation(async () => json(502, { message: 'Bad Gateway' }));
    global.fetch = fetchMock as any;
    const err = await service().signInWithPassword('a@b.co', 'secret').catch((e) => e);
    expect(err).toBeInstanceOf(UpstreamUnavailableError);
    expect(err.getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(err.code).toBe('AUTH_PROVIDER_ERROR');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not retry wrong credentials', async () => {
    const fetchMock = jest.fn().mockImplementation(async () => json(400, { code: 'invalid_credentials', msg: 'Invalid login credentials' }));
    global.fetch = fetchMock as any;
    const err = await service().signInWithPassword('a@b.co', 'bad').catch((e) => e);
    expect(err.code).toBe('INVALID_CREDENTIALS');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
