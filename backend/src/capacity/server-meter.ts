import { readFileSync } from 'node:fs';

/** `null` limit: the server does not say how much it has. */
export type MemoryReading = { usedMb: number; limitMb: number | null; source: 'container' | 'process' };
export type CpuReading = { seconds: number; cores: number | null; source: 'container' | 'process' };

const MB = 1024 * 1024;
/** "No limit" is written as a huge number in the old layout. */
const HUGE = 2 ** 50;
const V2 = '/sys/fs/cgroup';
const V1_MEMORY = '/sys/fs/cgroup/memory';

type Read = (path: string) => string | null;
const readFile: Read = (path) => {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return null;
  }
};
const num = (s: string | null | undefined): number | null => {
  const n = s == null || s === '' ? NaN : Number(s);
  return Number.isFinite(n) ? n : null;
};
const field = (s: string | null, key: string) => num(s?.split('\n').find((l) => l.startsWith(`${key} `))?.slice(key.length + 1));

/**
 * Memory and processor of the machine this API runs on, read from the container itself (cgroup v2, then v1), so no
 * key of the hosting provider is needed. Outside a container it falls back to the figures of this process.
 */
export class ServerMeter {
  constructor(private readonly read: Read = readFile) {}

  /** Memory that cannot be given back: file cache the system can drop at any time does not count. */
  memory(): MemoryReading {
    const used2 = num(this.read(`${V2}/memory.current`));
    if (used2 !== null) {
      const cache = field(this.read(`${V2}/memory.stat`), 'inactive_file') ?? 0;
      return { usedMb: Math.max(0, used2 - cache) / MB, limitMb: this.limit(this.read(`${V2}/memory.max`)), source: 'container' };
    }
    const used1 = num(this.read(`${V1_MEMORY}/memory.usage_in_bytes`));
    if (used1 !== null) {
      const cache = field(this.read(`${V1_MEMORY}/memory.stat`), 'total_inactive_file') ?? 0;
      return { usedMb: Math.max(0, used1 - cache) / MB, limitMb: this.limit(this.read(`${V1_MEMORY}/memory.limit_in_bytes`)), source: 'container' };
    }
    return { usedMb: process.memoryUsage.rss() / MB, limitMb: null, source: 'process' };
  }

  private limit(raw: string | null) {
    const n = num(raw); // "max" = no limit
    return n !== null && n > 0 && n < HUGE ? n / MB : null;
  }

  /** Processor time used so far, in seconds, and the cores the server may use. */
  cpu(): CpuReading {
    const usec = field(this.read(`${V2}/cpu.stat`), 'usage_usec');
    if (usec !== null) {
      const [quota, period] = (this.read(`${V2}/cpu.max`) ?? '').split(/\s+/);
      return { seconds: usec / 1e6, cores: this.cores(num(quota), num(period)), source: 'container' };
    }
    const nsec = num(this.read(`${V2}/cpuacct/cpuacct.usage`));
    if (nsec !== null)
      return { seconds: nsec / 1e9, cores: this.cores(num(this.read(`${V2}/cpu/cpu.cfs_quota_us`)), num(this.read(`${V2}/cpu/cpu.cfs_period_us`))), source: 'container' };
    const u = process.cpuUsage();
    return { seconds: (u.user + u.system) / 1e6, cores: null, source: 'process' };
  }

  private cores(quota: number | null, period: number | null) {
    return quota !== null && period !== null && quota > 0 && period > 0 ? quota / period : null;
  }
}
