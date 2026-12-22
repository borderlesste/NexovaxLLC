// HTTP contract only: service is mocked; no database or auth coverage.
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AdminAccountingController } from '../src/admin/accounting-periods.controller';
import { AccountingPeriodsService } from '../src/admin/accounting-periods.service';

describe('GET accounting periods comparison contract (mock service)', () => {
    let app: INestApplication;
    const trialBalance = jest.fn();
    const unavailable = { status: 'CLOSED', comparisonAvailable: false, differences: [] };
    beforeAll(async () => {
    const module = await Test.createTestingModule({
    controllers: [AdminAccountingController],
    providers: [{ provide: AccountingPeriodsService, useValue: { trialBalance } }],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true }));
    await app.init();
    });
    afterAll(async () => { await app.close(); });
    beforeEach(() => { trialBalance.mockReset(); });

    it('rejects a legacy request when a closed comparison is unavailable', async () => {
            trialBalance.mockResolvedValue(unavailable);
            await request(app.getHttpServer()).get('/admin/accounting/periods/2026-11').expect(409);
            expect(trialBalance).toHaveBeenCalledWith('2026-11');
    });
    it('returns the unavailable marker for the opt-in client', async () => {
        trialBalance.mockResolvedValue(unavailable);
        const res = await request(app.getHttpServer()).get('/admin/accounting/periods/2026-11').query({ comparisonContract: '1' }).expect(200);
        expect(res.body).toEqual(unavailable);
    });
    it.each(['0', 'true', '2'])('rejects unsupported opt-in value %s', async (value) => {
        trialBalance.mockResolvedValue(unavailable);
        await request(app.getHttpServer()).get('/admin/accounting/periods/2026-11').query({ comparisonContract: value }).expect(409);
    });
    it.each([
        { status: 'CLOSED', comparisonAvailable: true, differences: [] },
        { status: 'OPEN', comparisonAvailable: false, differences: [] },
        ])('passes through a comparable or open result', async (result) => {
        trialBalance.mockResolvedValue(result);
        const res = await request(app.getHttpServer()).get('/admin/accounting/periods/2026-11').expect(200);
        expect(res.body).toEqual(result);
        });
})