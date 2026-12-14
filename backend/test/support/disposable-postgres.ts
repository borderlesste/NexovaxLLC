// A throwaway PostgreSQL for the concurrency suites. With TEST_POSTGRES_ADMIN_URL (any server you
// can create databases on, e.g. a CI service) it creates and later drops its own database; otherwise
// it starts a disposable postgres:17-alpine container with Docker. Never point it at a real database.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool, PoolConfig } from 'pg';

export type DisposablePostgres = { connection: PoolConfig; stop: () => Promise<void> };

async function ready(pool: Pool) {
  for (let attempt = 0; ; attempt++) {
    try { await pool.query('select 1'); return; } catch (err) {
      if (attempt >= 100) throw err;
      await delay(150);
    }
  }
}

export async function startDisposablePostgres(): Promise<DisposablePostgres> {
  const adminUrl = process.env.TEST_POSTGRES_ADMIN_URL;
  if (adminUrl) {
    const name = `nx_test_${randomUUID().replace(/-/g, '')}`;
    const admin = new Pool({ connectionString: adminUrl, max: 1 });
    await ready(admin);
    await admin.query(`create database ${name}`);
    const url = new URL(adminUrl);
    const connection = { host: url.hostname, port: Number(url.port || 5432), user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password), database: name };
    return {
      connection,
      stop: async () => {
        try {
          // Closed pool connections can take a moment to leave the server: wait for them, then force.
          for (let attempt = 0; ; attempt++) {
            try { await admin.query(`drop database if exists ${name}`); break; } catch (err) {
              if (attempt >= 20) { await admin.query(`drop database if exists ${name} with (force)`); break; }
              await delay(100);
            }
          }
        } finally { await admin.end(); }
      },
    };
  }
  const password = randomUUID();
  const container = execFileSync('docker', ['run', '--rm', '-d', '-e', `POSTGRES_PASSWORD=${password}`,
    '-p', '127.0.0.1::5432', 'postgres:17-alpine'], { encoding: 'utf8' }).trim();
  const port = Number(execFileSync('docker', ['port', container, '5432/tcp'], { encoding: 'utf8' }).trim().split(':').pop());
  const connection = { host: '127.0.0.1', port, user: 'postgres', password, database: 'postgres' };
  const probe = new Pool({ ...connection, max: 1 });
  try { await ready(probe); } finally { await probe.end(); }
  return { connection, stop: async () => { execFileSync('docker', ['rm', '-f', container]); } };
}
