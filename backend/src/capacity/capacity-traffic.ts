import { config } from '../config';

/**
 * Sent by our web server when it asks for the data of a page (frontend/src/lib/server-fetch.ts): the browser or robot
 * that is opening that page. Without it those requests would look like our own.
 */
export const VISITOR_AGENT_HEADER = 'x-nx-visitor-agent';
/** Requests that say nothing about visits: the host's checks and the administrators' own panel. */
const IGNORED = /^\/api\/(health|admin)(\/|$)/;
/** Our own check of the home page (capacity.service.ts). */
const OWN_AGENT = /^NexovaX-/;
const ROBOT = /[a-z][\w-]*(?:bot|crawler|spider)[\w-]*|(?:bot|crawler|spider)[\w-]+|facebookexternalhit|headlesschrome|slurp|lighthouse|python-requests|python-urllib|go-http-client|scrapy|curl|wget|axios|okhttp/i;
/** Under an attack there can be as many names and addresses as requests: these are enough to tell. */
const MAX_NAMES = 50;
const MAX_ADDRESSES = 10_000;

/** Name a robot gives itself («bingbot», «facebookexternalhit»), or null for a person's browser. Letters, digits, «-» and «_» only. */
export function robotName(agent: string | undefined | null): string | null {
  // Addresses can hold the word too, and Cubot is a brand of phones.
  const m = ROBOT.exec(String(agent ?? '').slice(0, 400).replace(/https?:\/\/\S*|\bcubot\w*/gi, ' '));
  return m ? m[0].slice(0, 30) : null;
}

export type Traffic = { requests: number; robots: number; robot: string | null; robotRequests: number; refused: number; visitors: number };

/**
 * Who is asking this server for things, counted in memory and read every 5 minutes, to be able to say why it is busy.
 * Only the totals are stored. The visitors' addresses are used to tell them apart and forgotten with each reading:
 * they are never written anywhere (privacy notice).
 */
export class TrafficCounter {
  private requests = 0;
  private robots = 0;
  private refused = 0;
  private names = new Map<string, number>();
  private addresses = new Set<string>();

  readonly middleware = (req: any, res: any, next: () => void) => {
    res.on('close', () => this.count(req, res.statusCode));
    next();
  };

  count(req: any, status: number) {
    const path = String(req.originalUrl ?? req.url ?? '').split('?')[0];
    if (IGNORED.test(path) || req.method === 'OPTIONS') return;
    const header = (name: string) => {
      const v = req.headers?.[name];
      return (Array.isArray(v) ? v[0] : v) as string | undefined;
    };
    const forwarded = header(VISITOR_AGENT_HEADER);
    const agent = forwarded ?? header('user-agent');
    if (agent && OWN_AGENT.test(agent)) return;
    /** Data of a page, asked for by our web server: its address is not the visitor's. */
    const web = forwarded !== undefined;
    this.requests++;
    const robot = robotName(agent);
    if (robot) {
      this.robots++;
      if (this.names.has(robot) || this.names.size < MAX_NAMES) this.names.set(robot, (this.names.get(robot) ?? 0) + 1);
    }
    // Too many requests from one address. For our web server it only means many pages at once, not somebody insisting.
    if (status === 429 && !web) this.refused++;
    // Without the shared secret the address is the one of our web server, the same for everybody.
    if (!web && !robot && req.clientIp && config.proxySharedSecret && this.addresses.size < MAX_ADDRESSES) this.addresses.add(req.clientIp);
  }

  /** Totals since the last call, and starts again from zero. */
  take(): Traffic {
    const [robot, robotRequests] = [...this.names].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
    const t = { requests: this.requests, robots: this.robots, robot, robotRequests, refused: this.refused, visitors: this.addresses.size };
    this.requests = this.robots = this.refused = 0;
    this.names = new Map();
    this.addresses = new Set();
    return t;
  }
}
