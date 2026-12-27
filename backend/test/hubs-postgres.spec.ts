// Real PostgreSQL: sign-up and review of the Hubs (pickup points), with their migration.
// Runs where TEST_POSTGRES_ADMIN_URL points to a server that can create databases (CI); it works in its own
// throwaway database (test/support/disposable-postgres.ts). Storage and mail are in-memory doubles.
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
jest.mock('../src/common/audit', () => ({ recordAudit: jest.fn(async () => undefined) }));

import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { AccountExportService } from '../src/account/account-export.service';
import { DbService } from '../src/db/db.service';
import { DEFAULT_HUB_PROGRAM, declarationFor, HubProgramSettings } from '../src/hubs/hub-program';
import { HubsAdminService } from '../src/hubs/hubs-admin.service';
import { HubsService } from '../src/hubs/hubs.service';
import { DisposablePostgres, startDisposablePostgres } from './support/disposable-postgres';

const withPostgres = process.env.TEST_POSTGRES_ADMIN_URL ? describe : describe.skip;
// Roles are cluster-wide and other suites create them too: names of this run only.
const withRoles = (sql: string) => sql.replace(/\b(anon|authenticated|nexovax_api_runtime)\b/g, (r) => `${r}_hub${process.pid}`);
const MIGRATION = withRoles(readFileSync(resolve(__dirname, '../../supabase/migrations/20261224030000_nexovax_hub_applications.sql'), 'utf8'));

const FIXTURE = `
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table public.system_setting_definitions (key text primary key, description text, value_type text, allowed_scopes jsonb, security_class text, is_runtime_mutable boolean, is_active boolean);
create table public.users (id uuid primary key, email text, locale text, status text default 'ACTIVE', created_at timestamptz default now(), email_verified_at timestamptz);
create table public.user_profiles (user_id uuid, first_name text, last_name text, display_name text);
create table public.roles (id uuid primary key, code text);
create table public.user_roles (user_id uuid, role_id uuid, revoked_at timestamptz);
create table public.sellers (id uuid primary key, slug text, status text, owner_user_id uuid, identity_verified_at timestamptz);
create table public.seller_store_profiles (seller_id uuid, display_name text);
create table public.countries (alpha2 text primary key, name text, is_active boolean default true, phone_prefix text, postal_format text, postal_regex text);
create table public.geo_regions (code text, country_code text, name text, ascii_name text, short_code text);
create table public.city_references (country_code text, name text, ascii_name text, admin1_code text, population int);
insert into public.countries (alpha2, name, phone_prefix) values ('DO', 'Dominican Republic', '1'), ('HT', 'Haiti', '509'), ('US', 'United States', '1');
insert into public.geo_regions values ('DO.25', 'DO', 'Santiago', 'Santiago', null), ('HT.11', 'HT', 'Ouest', 'Ouest', null);
insert into public.city_references values ('DO', 'Santiago de los Caballeros', 'Santiago de los Caballeros', 'DO.25', 1), ('HT', 'Port-au-Prince', 'Port-au-Prince', 'HT.11', 1);
`;

withPostgres('Hub applications in PostgreSQL', () => {
  jest.setTimeout(60_000);
  let pg: DisposablePostgres;
  let pool: Pool;
  let db: DbService;
  let hubs: HubsService;
  let admin: HubsAdminService;
  let program: HubProgramSettings;
  const stored = new Map<string, Buffer>();
  const mails: string[] = [];
  const notices: { userId: string; key: string }[] = [];
  let storageUp = true;
  const user = (): any => ({ id: randomUUID(), roles: ['CUSTOMER'] });
  const ADMIN: any = { id: randomUUID(), roles: ['ADMIN'] };
  const META = { locale: 'es', ip: '200.1.1.1', userAgent: 'jest' };
  const settings: any = { get: async (k: string) => (k === 'hubs.program' ? program : k === 'security.controls' ? { identityDocRetentionDays: 30 } : undefined), currency: async () => 'USD' };
  const storage: any = {
    uploadPrivateDocument: async (_b: string, prefix: string, file: any) => {
      const key = `${prefix}/${randomUUID()}.webp`;
      stored.set(key, file.buffer);
      return { key, name: file.originalname, mime: 'image/webp', size: file.buffer.length, sha256: createHash('sha256').update(file.buffer).digest('hex') };
    },
    purgePrivateObject: async (_b: string, key: string) => storageUp && (stored.delete(key), true),
    removeObjects: async (_b: string, keys: string[]) => keys.forEach((k) => stored.delete(k)),
    download: async (_b: string, key: string) => stored.get(key),
  };
  const mail: any = {
    fire: (f: () => Promise<unknown>) => void f(),
    hubApplicationEvent: async (_id: string, e: string) => mails.push(e),
    hubStatusChanged: async (_id: string, s: string) => mails.push(s),
  };

  async function newUser() {
    const u = user();
    await pool.query(`insert into public.users (id, email, locale) values ($1, $2, 'es')`, [u.id, `${u.id}@example.com`]);
    return u;
  }
  const photo = (u: any, kind: any, content: string = randomUUID()) => hubs.uploadFile(u, kind, { originalname: `${kind}.jpg`, mimetype: 'image/jpeg', size: 10, buffer: Buffer.from(content) }).then((f) => f.id);
  const photos = async (u: any) => [await photo(u, 'EXTERIOR'), await photo(u, 'INTERIOR'), await photo(u, 'ID_DOCUMENT'), await photo(u, 'CONTACT_PHOTO')];
  const form = (files: string[], over: object = {}) => ({
    countryCode: 'DO', pointName: 'Colmado Ana', contactName: 'Ana Pérez', phone: '809 555 0101', region: 'Santiago', city: 'santiago de los caballeros', sector: 'Los Jardines',
    addressLine: 'Calle 5 #12', reference: 'Frente al parque', hours: [{ day: 1, open: '08:00', close: '18:00' }], capacityPackages: 30, files, acceptDeclaration: true,
    declarationHash: declarationFor(program, 'es').hash, ...over,
  });
  const apply = async (u: any, over: object = {}) => (await hubs.submit(u, form(await photos(u), over), META)).application!;
  const approve = async (id: string, submission = 1, over: object = {}) => {
    await admin.saveReview(ADMIN, id, { submission, checks: ['CALLED', 'ADDRESS', 'PHOTOS', 'IDENTITY'] });
    return admin.decide(ADMIN, id, { decision: 'APPROVE', submission, maxPackageValue: 50, maxHeldValue: 250, ...over });
  };
  const code = (c: string) => expect.objectContaining({ code: c });

  beforeAll(async () => {
    pg = await startDisposablePostgres();
    pool = new Pool({ ...pg.connection, max: 5 });
    pool.on('error', () => undefined);
    for (const r of ['anon', 'authenticated', 'nexovax_api_runtime']) await pool.query(withRoles(`create role ${r}`));
    await pool.query(FIXTURE);
    const role = randomUUID();
    await pool.query(`insert into public.roles values ($1, 'ADMIN')`, [role]);
    await pool.query(`insert into public.users (id, email) values ($1, 'admin@example.com')`, [ADMIN.id]);
    await pool.query(`insert into public.user_roles values ($1, $2, null)`, [ADMIN.id, role]);
    db = Object.assign(Object.create(DbService.prototype), { pool, logger: { error() {}, warn() {} } }) as DbService;
    const make = () => {
      const h = new HubsService(db, storage, settings, mail, { notify: async (userId: string, n: any) => void notices.push({ userId, key: n.dedupeKey }) } as any);
      return [h, new HubsAdminService(db, h, storage, settings, mail)] as const;
    };
    // Before the migration: nothing breaks and nothing can be sent.
    program = { ...DEFAULT_HUB_PROGRAM, applicationCountries: ['DO'] };
    [hubs, admin] = make();
    const early = await newUser();
    expect(await hubs.mine(early, 'es')).toMatchObject({ available: false, open: false });
    expect([await hubs.pendingCount(), await hubs.purgeExpired(), await hubs.blocksAccountDeletion(early.id)]).toEqual([0, 0, false]);
    await hubs.forgetUser(early.id);
    expect((await admin.overview()).ready).toBe(false);
    await expect(hubs.submit(early, form([]), META)).rejects.toEqual(code('HUBS_UNAVAILABLE'));
    await pool.query(MIGRATION);
    await pool.query(MIGRATION);
    [hubs, admin] = make();
  });
  beforeEach(() => {
    program = { ...DEFAULT_HUB_PROGRAM, applicationCountries: ['DO'] };
    storageUp = true;
    mails.length = notices.length = 0;
  });
  afterAll(async () => {
    try {
      for (const r of ['nexovax_api_runtime', 'authenticated', 'anon']) await pool?.query(withRoles(`drop owned by ${r}; drop role ${r}`)).catch(() => undefined);
      await pool?.end();
    } finally {
      await pg?.stop();
    }
  });

  it('is private: RLS on, the browser roles get nothing and the evidence cannot be changed by the API', async () => {
    const r = await pool.query(withRoles(`
      select c.relname, c.relrowsecurity as rls, has_table_privilege('anon', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'select') as public,
             has_table_privilege('nexovax_api_runtime', c.oid, 'insert') as ins, has_table_privilege('nexovax_api_runtime', c.oid, 'update') or has_table_privilege('nexovax_api_runtime', c.oid, 'delete') as change
        from pg_class c where c.relname in ('nx_hub_applications','nx_hub_files','nx_hub_declarations','nx_hubs','nx_hub_events') order by 1`));
    expect(r.rows).toHaveLength(5);
    for (const t of r.rows) expect([t.relname, t.rls, t.public, t.ins, t.change]).toEqual([t.relname, true, false, true, !/declarations|events/.test(t.relname)]);
    const f = await pool.query(withRoles(`select has_function_privilege('anon', 'public.nx_hub_forget_user(uuid)', 'execute') as a, has_function_privilege('authenticated', 'public.nx_hub_forget_user(uuid)', 'execute') as b, has_function_privilege('nexovax_api_runtime', 'public.nx_hub_forget_user(uuid)', 'execute') as c`));
    expect(f.rows[0]).toEqual({ a: false, b: false, c: true });
    expect((await pool.query(`select public from storage.buckets where id = 'nx-hub-documents'`)).rows[0].public).toBe(false);
  });

  it('is closed until a country is opened', async () => {
    program = DEFAULT_HUB_PROGRAM;
    const u = await newUser();
    expect(await hubs.mine(u, 'es')).toMatchObject({ available: true, open: false, countries: [], application: null, hub: null });
    await expect(photo(u, 'EXTERIOR')).rejects.toEqual(code('HUB_APPLICATIONS_CLOSED'));
    program = { ...program, applicationCountries: ['HT'] };
    await expect(hubs.submit(u, form(await photos(u)), META)).rejects.toEqual(code('HUB_COUNTRY_CLOSED'));
  });

  it('keeps the data, the exact declaration and who to tell', async () => {
    const u = await newUser();
    const files = await photos(u);
    await expect(hubs.submit(u, form(files, { acceptDeclaration: false }), META)).rejects.toEqual(code('HUB_DECLARATION_REQUIRED'));
    await expect(hubs.submit(u, form(files.slice(1)), META)).rejects.toMatchObject({ code: 'HUB_FILES_MISSING', message: 'Falta una foto del exterior del local.' });
    await expect(hubs.submit(u, form(files, { hours: [] }), META)).rejects.toEqual(code('HUB_HOURS_REQUIRED'));
    await expect(hubs.submit(u, form(files, { region: '' }), META)).rejects.toEqual(code('REGION_REQUIRED'));
    const hash = declarationFor(program, 'es').hash;
    program = { ...program, declaration: { ...program.declaration, es: 'Otro texto que el abogado revisó y que ahora es el que se acepta.' } };
    await expect(hubs.submit(u, form(files, { declarationHash: hash }), META)).rejects.toEqual(code('HUB_DECLARATION_CHANGED'));
    program = { ...DEFAULT_HUB_PROGRAM, applicationCountries: ['DO'] };
    const other = await newUser();
    await expect(hubs.submit(other, form(files), META)).rejects.toEqual(code('HUB_FILES_EXPIRED'));

    const loose = await photo(u, 'EXTERIOR');
    const r = await hubs.submit(u, form(files), META);
    expect(r.application).toMatchObject({ status: 'PENDING', city: 'Santiago de los Caballeros', region: 'Santiago', phone: '+18095550101', capacityPackages: 30, submissions: 1 });
    expect(r.application!.files.map((f: any) => f.kind)).toEqual(['CONTACT_PHOTO', 'EXTERIOR', 'ID_DOCUMENT', 'INTERIOR']);
    const d = (await pool.query(`select * from public.nx_hub_declarations where application_id = $1`, [r.application!.id])).rows;
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ locale: 'es', declaration_text: DEFAULT_HUB_PROGRAM.declaration.es, ip: '200.1.1.1', user_agent: 'jest' });
    expect(d[0].declared).toMatchObject({ pointName: 'Colmado Ana', phone: '+18095550101' });
    expect(d[0].declared.files).toHaveLength(4);
    // A photo uploaded and left out does not stay in Storage.
    expect((await pool.query(`select deleted_at is not null as gone from public.nx_hub_files where id = $1`, [loose])).rows[0].gone).toBe(true);
    expect([mails, notices]).toEqual([['RECEIVED'], [{ userId: ADMIN.id, key: `hub-application:${r.application!.id}:1` }]]);
    await expect(photo(u, 'EXTERIOR')).rejects.toEqual(code('HUB_APPLICATION_PENDING'));
    // The applicant sees the premises again, never the ID; nobody else sees anything.
    const id = (k: string) => (r.application!.files as any[]).find((f) => f.kind === k).id;
    expect((await hubs.ownFile(u, id('EXTERIOR'))).buffer).toBeInstanceOf(Buffer);
    await expect(hubs.ownFile(u, id('ID_DOCUMENT'))).rejects.toEqual(code('NOT_FOUND'));
    await expect(hubs.ownFile(other, id('EXTERIOR'))).rejects.toEqual(code('NOT_FOUND'));
  });

  it('two submissions at once leave a single open application', async () => {
    const u = await newUser();
    const [a, b] = [await photos(u), await photos(u)];
    const r = await Promise.allSettled([hubs.submit(u, form(a), META), hubs.submit(u, form(b), META)]);
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await pool.query(`select count(*)::int as n from public.nx_hub_applications where user_id = $1`, [u.id])).rows[0].n).toBe(1);
  });

  it('asks for corrections and starts the checks again with the corrected data', async () => {
    const u = await newUser();
    const app = await apply(u);
    await admin.saveReview(ADMIN, app.id, { submission: 1, checks: ['CALLED', 'ADDRESS'], internalNote: 'Contestó rápido.' });
    await expect(admin.decide(ADMIN, app.id, { decision: 'CHANGES', submission: 1, reason: 'PHOTOS' })).rejects.toEqual(code('REASON_REQUIRED'));
    await expect(admin.decide(ADMIN, app.id, { decision: 'CHANGES', submission: 1, reason: 'UNVERIFIED', note: 'x' })).rejects.toEqual(code('REASON_REQUIRED'));
    await admin.decide(ADMIN, app.id, { decision: 'CHANGES', submission: 1, reason: 'PHOTOS', note: 'La foto de la fachada está borrosa.' });
    // Even if the country closes meanwhile, the correction can be sent.
    program = DEFAULT_HUB_PROGRAM;
    const mine = await hubs.mine(u, 'fr');
    expect(mine).toMatchObject({ open: false, application: { status: 'CHANGES_REQUESTED', reason: 'PHOTOS', note: 'La foto de la fachada está borrosa.' }, declaration: { locale: 'fr' } });
    expect(JSON.stringify(mine)).not.toContain('Contestó rápido');
    const keep = (mine.application!.files as any[]).filter((f) => f.kind !== 'EXTERIOR').map((f) => f.id);
    const old = (mine.application!.files as any[]).find((f) => f.kind === 'EXTERIOR').id;
    await expect(hubs.submit(u, form([...keep, old], { countryCode: 'HT', region: 'Ouest', city: 'Port-au-Prince', phone: '+50934567890' }), META)).rejects.toEqual(code('HUB_COUNTRY_CLOSED'));
    const next = await hubs.submit(u, form([await photo(u, 'EXTERIOR'), ...keep], { declarationHash: mine.declaration!.hash }), { ...META, locale: 'fr' });
    expect(next.application).toMatchObject({ id: app.id, status: 'PENDING', submissions: 2 });
    expect((await pool.query(`select deleted_at is not null as gone from public.nx_hub_files where id = $1`, [old])).rows[0].gone).toBe(true);
    const d = await admin.application(app.id);
    expect(d).toMatchObject({ checks: { CALLED: false, ADDRESS: false }, internalNote: 'Contestó rápido.' });
    expect(d.declarations.map((x: any) => [x.submission, x.locale])).toEqual([[2, 'fr'], [1, 'es']]);
    // Someone still looking at the first version cannot decide on the second one.
    await expect(admin.decide(ADMIN, app.id, { decision: 'REJECT', submission: 1, reason: 'UNVERIFIED' })).rejects.toEqual(code('HUB_APPLICATION_CHANGED'));
  });

  it('approves only a finished investigation, with limits, and deletes the ID afterwards', async () => {
    const u = await newUser();
    const app = await apply(u);
    const go = (over = {}) => admin.decide(ADMIN, app.id, { decision: 'APPROVE', submission: 1, maxPackageValue: 50, maxHeldValue: 250, ...over });
    await expect(go()).rejects.toEqual(code('HUB_CHECKS_MISSING'));
    await admin.saveReview(ADMIN, app.id, { submission: 1, checks: ['CALLED', 'ADDRESS', 'PHOTOS'] });
    await expect(go()).rejects.toEqual(code('HUB_CHECKS_MISSING'));
    await admin.saveReview(ADMIN, app.id, { submission: 1, checks: ['CALLED', 'ADDRESS', 'PHOTOS', 'IDENTITY'] });
    await expect(go({ maxHeldValue: 20 })).rejects.toEqual(code('HUB_LIMITS_INVALID'));
    await expect(go({ maxPackageValue: undefined })).rejects.toEqual(code('HUB_LIMITS_INVALID'));
    await expect(admin.decide({ ...ADMIN, id: u.id }, app.id, { decision: 'APPROVE', submission: 1, maxPackageValue: 50, maxHeldValue: 250 })).rejects.toEqual(code('FORBIDDEN'));
    const done = await go();
    expect(done.hub).toMatchObject({ status: 'ACTIVE', name: 'Colmado Ana', currency: 'USD', maxPackageValue: 50, maxHeldValue: 250 });
    expect(done.hub!.number).toMatch(/^HUB-\d{4}$/);
    await expect(go()).rejects.toEqual(code('HUB_APPLICATION_DECIDED'));
    await expect(photo(u, 'EXTERIOR')).rejects.toEqual(code('HUB_ALREADY_APPROVED'));
    const idFile = done.files.find((f: any) => f.kind === 'ID_DOCUMENT');
    await admin.file(ADMIN, app.id, idFile.id);
    expect((await admin.application(app.id)).events.map((e: any) => e.action)).toEqual(['VIEW_FILE', 'APPROVE', 'CHECKS', 'CHECKS', 'SUBMIT']);
    // 30 days later: ID and personal photo are gone, the photos of the premises stay.
    await pool.query(`update public.nx_hub_files set purge_after = purge_after - interval '30 days' where application_id = $1`, [app.id]);
    storageUp = false;
    expect(await hubs.purgeExpired()).toBe(0);
    storageUp = true;
    expect(await hubs.purgeExpired()).toBe(2);
    expect((await admin.application(app.id)).files.map((f: any) => f.kind)).toEqual(['EXTERIOR', 'INTERIOR']);
    await expect(admin.file(ADMIN, app.id, idFile.id)).rejects.toEqual(code('NOT_FOUND'));
  });

  it('suspends, reactivates, changes limits and closes; a closed Hub lets the person apply again', async () => {
    const u = await newUser();
    const app = await apply(u);
    const hub = (await approve(app.id)).hub!;
    expect(await admin.updateLimits(ADMIN, hub.id, { maxPackageValue: 80, maxHeldValue: 400 })).toMatchObject({ hub: { maxPackageValue: 80, maxHeldValue: 400 } });
    await expect(admin.setStatus(ADMIN, hub.id, 'SUSPEND')).rejects.toEqual(code('REASON_REQUIRED'));
    expect((await admin.setStatus(ADMIN, hub.id, 'SUSPEND', 'Local cerrado en la visita.')).hub).toMatchObject({ status: 'SUSPENDED', statusReason: 'Local cerrado en la visita.' });
    await expect(admin.setStatus(ADMIN, hub.id, 'SUSPEND', 'Otra vez.')).rejects.toEqual(code('INVALID_TRANSITION'));
    expect((await admin.setStatus(ADMIN, hub.id, 'REACTIVATE')).hub).toMatchObject({ status: 'ACTIVE', statusReason: null });
    expect(await hubs.blocksAccountDeletion(u.id)).toBe(true);
    await expect(hubs.forgetUser(u.id)).rejects.toEqual(code('HUB_NOT_CLOSED'));
    await expect(db.exec(`select public.nx_hub_forget_user($1)`, [u.id])).rejects.toEqual(code('HUB_NOT_CLOSED'));
    await admin.setStatus(ADMIN, hub.id, 'CLOSE', 'Lo pidió el responsable.');
    expect(mails).toEqual(['RECEIVED', 'APPROVED', 'SUSPENDED', 'ACTIVE', 'CLOSED']);
    expect((await admin.list('CLOSED')).map((h: any) => h.id)).toContain(hub.id);
    const again = await apply(u);
    expect((await approve(again.id)).hub!.id).not.toBe(hub.id);
  });

  it('warns about data repeated in other accounts and the person’s own store', async () => {
    const [u, v] = [await newUser(), await newUser()];
    await pool.query(`insert into public.sellers values ($1, 'ana', 'ACTIVE', $2, now())`, [randomUUID(), u.id]);
    const over = { phone: '829 555 7777' };
    const first = await hubs.submit(v, form([await photo(v, 'EXTERIOR', 'misma'), ...(await photos(v)).slice(1)], over), { ...META, ip: '10.9.9.9' });
    const second = await hubs.submit(u, form([await photo(u, 'EXTERIOR', 'misma'), ...(await photos(u)).slice(1)], over), { ...META, ip: '10.9.9.9' });
    const { signals } = await admin.application(second.application!.id);
    const only = [expect.objectContaining({ id: first.application!.id })];
    expect(signals).toEqual({ previous: [], samePhone: only, sameIp: only, samePhoto: only, stores: [expect.objectContaining({ slug: 'ana', identityVerified: true })] });
  });

  it('withdrawing deletes every file; a rejected application keeps none after the retention', async () => {
    const u = await newUser();
    const app = await apply(u);
    const keys = (await pool.query(`select storage_key as k from public.nx_hub_files where application_id = $1`, [app.id])).rows.map((r) => r.k);
    expect(keys.every((k) => stored.has(k))).toBe(true);
    expect((await hubs.cancel(u, 'es')).application).toMatchObject({ status: 'CANCELLED', files: [] });
    expect(keys.some((k) => stored.has(k))).toBe(false);
    await expect(hubs.cancel(u, 'es')).rejects.toEqual(code('NOT_FOUND'));
    const again = await apply(u);
    await admin.decide(ADMIN, again.id, { decision: 'REJECT', submission: 1, reason: 'AREA_COVERED' });
    const left = await pool.query(`select count(*)::int as n from public.nx_hub_files where application_id = $1 and purge_after is null`, [again.id]);
    expect(left.rows[0].n).toBe(0);
  });

  it('goes with the account: whole applications when there was no Hub, no personal data when there was one', async () => {
    const [u, v] = [await newUser(), await newUser()];
    await apply(u);
    const out: any = await new AccountExportService(db).export(u.id);
    expect(out.hubs).toEqual([expect.objectContaining({ pointName: 'Colmado Ana', phone: '+18095550101', declarations: [expect.objectContaining({ ip: '200.1.1.1' })], hub: null })]);
    storageUp = false;
    await expect(hubs.forgetUser(u.id)).rejects.toEqual(code('HUB_FILES_PENDING'));
    storageUp = true;
    await hubs.forgetUser(u.id);
    expect((await pool.query(`select count(*)::int as n from public.nx_hub_applications where user_id = $1`, [u.id])).rows[0].n).toBe(0);
    const app = await apply(v);
    await admin.setStatus(ADMIN, (await approve(app.id)).hub!.id, 'CLOSE', 'Fin.');
    await hubs.forgetUser(v.id);
    const kept = await admin.application(app.id);
    expect(kept).toMatchObject({ contactName: 'Usuario eliminado', phone: '0000000', files: [], hub: { status: 'CLOSED', contactName: 'Usuario eliminado' }, declarations: [expect.objectContaining({ ip: null })] });
    expect(JSON.stringify(kept)).not.toContain('Ana Pérez');
  });
});
