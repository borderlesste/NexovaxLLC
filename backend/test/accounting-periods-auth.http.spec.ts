jest.mock('jose', () => ({ createRemoteJWKSet: () => () => { throw new Error('JWT not exercised'); }, jwtVerify: () => { throw new Error('JWT not exercised'); } }));
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthGuard } from '../src/auth/auth';
import { DbService } from '../src/db/db.service';
import { AdminAccountingController } from '../src/admin/accounting-periods.controller';
import { AccountingPeriodsService } from '../src/admin/accounting-periods.service';

// Test-only identities: no token verification, DB, MFA or external auth.
describe('accounting periods role metadata with AuthGuard', () => {
  let app: INestApplication;
  const service = {
    months: jest.fn().mockResolvedValue([]),
    trialBalance: jest.fn().mockResolvedValue({ status: 'OPEN', differences: [] }),
    close: jest.fn().mockResolvedValue({ status: 'CLOSED' }),
    reopen: jest.fn().mockResolvedValue({ status: 'REOPENED' }),
  };
  const routes = [
    ['get', '/admin/accounting/periods', 'months', 200],
    ['get', '/admin/accounting/periods/2026-11', 'trialBalance', 200],
    ['post', '/admin/accounting/periods/2026-11/close', 'close', 201],
    ['post', '/admin/accounting/periods/2026-11/reopen', 'reopen', 201],
  ] as const;
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AdminAccountingController],
      providers: [
        { provide: AccountingPeriodsService, useValue: service },
        { provide: DbService, useValue: {} },
        { provide: APP_GUARD, useClass: AuthGuard },
      ],
    }).compile();
    app = module.createNestApplication();
    // This middleware exists only in the isolated test module.
    app.use((req: any, _res: any, next: any) => {
      const role = req.headers['x-test-role'];
      if (role) req.user = { id: 'synthetic', status: 'ACTIVE', roles: [role], sellers: [] };
      next();
    });
    app.useGlobalPipes(new ValidationPipe({ transform: true }));
    await app.init();
  });
  beforeEach(() => jest.clearAllMocks());
  afterAll(async () => { if (app) await app.close(); });
  it.each(routes)('%s %s enforces the role', async (method, path, call, allowedStatus) => {
    const send = (role?: string) => {
      const r = request(app.getHttpServer())[method](path);
      if (role) r.set('x-test-role', role);
      if (method === 'post') r.send({ note: 'synthetic note' });
      return r;
    };
    await send().expect(401);
    for (const role of ['CUSTOMER', 'SELLER', 'SUPPORT', 'MODERATOR']) {
      await send(role).expect(403);
    }
    expect(service[call]).not.toHaveBeenCalled();
    for (const role of ['ADMIN', 'SUPER_ADMIN']) {
      await send(role).expect(allowedStatus);
    }
    expect(service[call]).toHaveBeenCalledTimes(2);
  });
});
