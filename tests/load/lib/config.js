// Shared settings for the k6 load tests (see tests/load/README.md).
/** API base, ending in /api. Default: production. */
export const API = (__ENV.API_URL || 'https://api.nexovax.com/api').replace(/\/+$/, '');

/** Which profile to run: smoke | load | stress | spike | capacity. */
export const PROFILE = (__ENV.PROFILE || 'smoke').toLowerCase();

/**
 * The API rate-limits 300 requests/minute per visitor IP. From one machine every virtual user
 * would share that limit, so with PROXY_SHARED_SECRET each virtual user presents its own
 * synthetic IP (198.18.0.0/15, reserved for benchmarks), the way our web proxy does for real visitors.
 * Without the secret, expect 429 responses beyond ~5 req/s: they are counted apart, not as errors.
 */
// The secret is only ever sent to our own API (or a local one), never to a host typed by hand.
const TRUSTED_HOSTS = ['api.nexovax.com', 'localhost', '127.0.0.1'];
const API_HOST = (/^https?:\/\/([^/:]+)/i.exec(API) || [])[1] || '';
const SECRET = TRUSTED_HOSTS.includes(API_HOST.toLowerCase()) ? __ENV.PROXY_SHARED_SECRET || '' : '';

export function visitorHeaders() {
  const h = { Accept: 'application/json', 'x-locale': 'es', 'User-Agent': 'nexovax-k6' };
  if (SECRET) {
    h['x-nx-proxy-secret'] = SECRET;
    h['x-nx-client-ip'] = `198.${18 + ((__VU >> 16) & 1)}.${(__VU >> 8) & 255}.${__VU & 255}`;
  }
  return h;
}

/** Load profiles. Render 0.5 CPU / 512 MB + Supabase pooler: start with smoke, then load. */
const PROFILES = {
  smoke: { executor: 'constant-vus', vus: 1, duration: '30s' },
  load: {
    executor: 'ramping-vus',
    startVUs: 0,
    stages: [
      { duration: '1m', target: 10 },
      { duration: '3m', target: 10 },
      { duration: '30s', target: 0 },
    ],
    gracefulRampDown: '15s',
  },
  stress: {
    executor: 'ramping-vus',
    startVUs: 0,
    stages: [
      { duration: '1m', target: 20 },
      { duration: '2m', target: 40 },
      { duration: '2m', target: 60 },
      { duration: '1m', target: 0 },
    ],
    gracefulRampDown: '15s',
  },
  spike: {
    executor: 'ramping-vus',
    startVUs: 0,
    stages: [
      { duration: '10s', target: 50 },
      { duration: '1m', target: 50 },
      { duration: '10s', target: 0 },
    ],
    gracefulRampDown: '10s',
  },
};

/**
 * capacity: three steps of simultaneous visitors, one after the other, each reported on its own
 * (scenario cap_050, cap_100, cap_200) so the summary shows at which level it starts to fail.
 * Levels can be changed with CAPACITY_LEVELS=50,100,200 and the time per step with CAPACITY_STEP=2m.
 */
export const CAPACITY_LEVELS = (__ENV.CAPACITY_LEVELS || '50,100,200')
  .split(',').map((n) => Math.trunc(Number(n))).filter((n) => n > 0 && n <= 1000).slice(0, 5);
const STEP = __ENV.CAPACITY_STEP || '2m';
const stepSeconds = (() => {
  const m = /^(\d+)(s|m)$/.exec(STEP);
  if (!m) throw new Error(`CAPACITY_STEP must look like 90s or 2m (got "${STEP}")`);
  return Number(m[1]) * (m[2] === 'm' ? 60 : 1);
})();
export const capacityName = (n) => `cap_${String(n).padStart(3, '0')}`;

function capacityScenarios(exec) {
  const out = {};
  CAPACITY_LEVELS.forEach((vus, i) => {
    out[capacityName(vus)] = {
      executor: 'ramping-vus',
      exec,
      startVUs: 0,
      // 20 s to ramp up, the step at full load, then a short pause so the server settles before the next level.
      startTime: `${i * (stepSeconds + 40)}s`,
      stages: [{ duration: '20s', target: vus }, { duration: STEP, target: vus }, { duration: '5s', target: 0 }],
      gracefulRampDown: '10s',
    };
  });
  return out;
}

export function scenarios(exec) {
  if (PROFILE === 'capacity') return capacityScenarios(exec);
  const p = PROFILES[PROFILE];
  if (!p) throw new Error(`Unknown PROFILE "${PROFILE}" (smoke | load | stress | spike | capacity)`);
  return { [PROFILE]: { ...p, exec } };
}

/** Pass/fail criteria. Stress, spike and capacity look for the breaking point, so they only fail on errors. */
export function thresholds() {
  if (PROFILE === 'capacity') {
    // One line per level in the summary; the whole test stops early if more than 20 % of requests fail,
    // so a saturated production server is not kept under load.
    const t = { http_req_failed: [{ threshold: 'rate<0.20', abortOnFail: true, delayAbortEval: '30s' }], rate_limited: ['count>=0'] };
    for (const n of CAPACITY_LEVELS) {
      t[`http_req_duration{scenario:${capacityName(n)}}`] = ['p(95)<3000'];
      t[`http_req_failed{scenario:${capacityName(n)}}`] = ['rate<0.05'];
    }
    return t;
  }
  const strict = PROFILE === 'smoke' || PROFILE === 'load';
  return {
    http_req_failed: [strict ? 'rate<0.01' : 'rate<0.05'],
    'http_req_duration{kind:list}': [strict ? 'p(95)<800' : 'p(95)<3000'],
    'http_req_duration{kind:detail}': [strict ? 'p(95)<1000' : 'p(95)<3000'],
    'http_req_duration{kind:search}': [strict ? 'p(95)<600' : 'p(95)<3000'],
    checks: ['rate>0.99'],
    rate_limited: ['count>=0'],
  };
}

/** Think time between pages, in seconds. */
export const pause = (min = 1, max = 3) => min + Math.random() * (max - min);
export const randomItem = (arr) => arr[Math.floor(Math.random() * arr.length)];
