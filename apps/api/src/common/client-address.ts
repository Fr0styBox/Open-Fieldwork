import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { Request } from 'express';

/**
 * Who sent a request, for rate limits and sign-in protection (public request forms, Client Hub sign-in, job follow-up
 * surveys, password resets and staff sign-in). X-Forwarded-For is read only through trusted proxies: loopback (the web
 * server in local development) and the entries of TRUSTED_PROXIES. In containers the peer is the web container's
 * private address, so a container deployment sets TRUSTED_PROXIES=web. The reverse proxy in front must append the
 * address it received the request from (nginx `$proxy_add_x_forwarded_for`, Caddy and most load balancers do), or
 * replace the header; the right-most untrusted address is the client, so values a client sends cannot be chosen.
 *
 * TRUSTED_PROXIES: comma-separated IP addresses, IPv4 ranges (a.b.c.d/n) or host names (resolved now and every minute,
 * such as the compose service name `web`). A malformed entry stops start-up.
 */
export type TrustedProxies = { addresses: Set<string>; ranges: { base: number; mask: number }[]; hosts: string[] };
const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const LOOPBACK = new Set(['127.0.0.1', '::1']);
const ipv4 = (value: string) => value.split('.').reduce((sum, part) => sum * 256 + Number(part), 0);
/** "::ffff:10.0.0.5" and "10.0.0.5" are the same peer. */
export const normalizeAddress = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '');

export function trustedProxiesConfig(env: NodeJS.ProcessEnv = process.env): TrustedProxies {
  const config: TrustedProxies = { addresses: new Set(), ranges: [], hosts: [] };
  for (const entry of (env.TRUSTED_PROXIES ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)) {
    const range = entry.match(/^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/);
    if (range && isIP(range[1]) === 4 && Number(range[2]) <= 32) {
      const bits = Number(range[2]),
        mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      config.ranges.push({ base: (ipv4(range[1]) & mask) >>> 0, mask });
    } else if (isIP(entry)) config.addresses.add(normalizeAddress(entry));
    else if (HOST.test(entry)) config.hosts.push(entry.toLowerCase());
    else throw new Error('TRUSTED_PROXIES must be comma-separated IP addresses, IPv4 ranges (a.b.c.d/n) or host names');
  }
  return config;
}

type Resolver = (host: string) => Promise<string[]>;
const dnsResolver: Resolver = async (host) => (await lookup(host, { all: true })).map((row) => row.address);
let config: TrustedProxies | undefined;
let resolver: Resolver = dnsResolver;
const resolved = new Map<string, Set<string>>();
let refresher: NodeJS.Timeout | undefined;
/** Resolves the configured host names again; a name that does not resolve yet keeps its last answer. */
export async function refreshTrustedHosts() {
  for (const host of config?.hosts ?? []) {
    try {
      resolved.set(host, new Set((await resolver(host)).map(normalizeAddress)));
    } catch {
      /* Not resolvable yet (for example before the web container starts): try again in a minute. */
    }
  }
}
/** Reads TRUSTED_PROXIES once and starts resolving its host names; called at start-up so a wrong value stops it. */
export function trustedProxies(env: NodeJS.ProcessEnv = process.env, resolve: Resolver = dnsResolver) {
  if (!config) {
    config = trustedProxiesConfig(env);
    resolver = resolve;
    if (config.hosts.length) {
      void refreshTrustedHosts();
      refresher = setInterval(() => void refreshTrustedHosts(), 60_000);
      refresher.unref();
    }
  }
  return config;
}

export function isTrustedProxy(peer: string, trusted: TrustedProxies = trustedProxies()) {
  const address = normalizeAddress(peer);
  if (LOOPBACK.has(address) || trusted.addresses.has(address)) return true;
  if (isIP(address) === 4 && trusted.ranges.some((range) => (ipv4(address) & range.mask) >>> 0 === range.base))
    return true;
  return trusted.hosts.some((host) => resolved.get(host)?.has(address) ?? false);
}

/**
 * The client's address. Starting from the direct peer, each trusted proxy hands over to the X-Forwarded-For entry to
 * its left (proxies append the address they received the request from), and the first address that is not a trusted
 * proxy is the client. Entries a client wrote itself sit left of the first address a trusted proxy appended, so they
 * are never reached. A value that is not an IP address stops the walk at the proxy that forwarded it.
 */
export function clientAddress(
  req: Pick<Request, 'ip' | 'headers'> & { socket?: { remoteAddress?: string } },
  trusted?: TrustedProxies,
) {
  let address = normalizeAddress(req.ip ?? req.socket?.remoteAddress ?? 'unknown');
  const header = req.headers['x-forwarded-for'];
  const chain = (Array.isArray(header) ? header.join(',') : String(header ?? ''))
    .split(',')
    .map(normalizeAddress)
    .filter(Boolean);
  while (chain.length && isTrustedProxy(address, trusted)) {
    const next = chain.pop()!;
    if (!isIP(next)) break;
    address = next;
  }
  return address;
}

/** Tests only: forget the cached configuration and resolved names. */
export function resetTrustedProxies() {
  config = undefined;
  resolver = dnsResolver;
  resolved.clear();
  if (refresher) clearInterval(refresher);
  refresher = undefined;
}
