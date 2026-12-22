// Synthetic verifier and database doubles: no JWT signature or JWKS is exercised.
jest.mock('jose', () => ({
  createRemoteJWKSet: () => ({}),
  jwtVerify: jest.fn(async (token: string) => {
    if (token === 'reject-fixture') throw new Error('synthetic rejection');
    return { payload: { sub: token, aal: 'aal1', session_id: 'fixture-session', is_anonymous: token === 'anonymous-fixture' } };
  }),
}));
import { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { jwtVerify } from 'jose';
import { AuthGuard } from '../src/auth/auth';
import { DbService } from '../src/db/db.service';
import { AdminAccountingController } from '../src/admin/accounting-periods.controller';
import { AccountingPeriodsService } from '../src/admin/accounting-periods.service';

describe('accounting periods Bearer path with doubles', () => {
  let app: INestApplication;
  const service = { months: jest.fn().mockResolvedValue([]) };
  const db = {
    one: jest.fn(async (_sql: string, args: string[]) => ({ id: args[0], email: 'fixture@example.invalid', status: 'ACTIVE', email_verified_at: '2026-01-01' })),
    many: jest.fn(async (sql: string, args: string[]) => sql.includes('public.user_roles') ? [{ code: args[0] === 'admin-fixture' ? 'ADMIN' : 'CUSTOMER' }] : []),
    exec: jest.fn().mockResolvedValue(undefined),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AdminAccountingController],
      providers: [
        { provide: AccountingPeriodsService, useValue: service },
        { provide: DbService, useValue: db },
        { provide: APP_GUARD, useClass: AuthGuard },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  beforeEach(() => jest.clearAllMocks());
  afterAll(async () => { if (app) await app.close(); });
  const get = () => request(app.getHttpServer()).get('/admin/accounting/periods');
  it('rejects absent credentials without invoking the verifier', async () => {
    await get().expect(401);
    expect(jwtVerify).not.toHaveBeenCalled();
    expect(service.months).not.toHaveBeenCalled();
  });
  it('rejects a verifier failure before database lookup', async () => {
    await get().set('Authorization', 'Bearer reject-fixture').expect(401);
    expect(jwtVerify).toHaveBeenCalled();
    expect(db.one).not.toHaveBeenCalled();
    expect(service.months).not.toHaveBeenCalled();
  });
  it('rejects an anonymous claim before database lookup', async () => {
    await get().set('Authorization', 'Bearer anonymous-fixture').expect(401);
    expect(db.one).not.toHaveBeenCalled();
    expect(service.months).not.toHaveBeenCalled();
  });
  it('denies a resolved CUSTOMER role', async () => {
    await get().set('Authorization', 'Bearer customer-fixture').expect(403);
    expect(db.one).toHaveBeenCalled();
    expect(db.many).toHaveBeenCalled();
    expect(service.months).not.toHaveBeenCalled();
  });
  it('allows a resolved ADMIN role and passes issuer and audience to the verifier', async () => {
    await get().set('Authorization', 'Bearer admin-fixture').expect(200);
    expect(jwtVerify).toHaveBeenCalledWith('admin-fixture', expect.anything(), expect.objectContaining({ issuer: expect.any(String), audience: 'authenticated' }));
    expect(db.one).toHaveBeenCalled();
    expect(db.many).toHaveBeenCalled();
    expect(service.months).toHaveBeenCalledTimes(1);
  });
});
