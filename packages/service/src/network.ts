import { isIP } from 'node:net';

export const LOOPBACK_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]'];

/** Listen addresses are normalized by config, including mapped IPv4 in hex. */
export function isLoopbackListener(host: string): boolean {
  return host === 'localhost' || host === '::1' ||
    (isIP(host) === 4 && host.startsWith('127.')) || /^::ffff:7f[0-9a-f]{2}:/.test(host);
}

export function isDnsName(host: string): boolean {
  return host.length <= 253 && host.replace(/\.$/, '').split('.')
    .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

// A Host is an authority, not a URL. Reject userinfo and alternate IPv4 spellings
// rather than letting URL normalization turn them into an allowed hostname.
export function authorityHostname(authority: string | undefined): string | null {
  if (authority === undefined) return null;
  const match = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(authority);
  const host = match?.[1]?.toLowerCase();
  if (!host || (match?.[2] !== undefined && Number(match[2]) > 65_535)) return null;
  if (!host.startsWith('[') && !isDnsName(host)) return null;
  try {
    const parsed = new URL(`http://${authority}/`).hostname;
    return host.startsWith('[') || parsed === host ? parsed : null;
  } catch {
    return null;
  }
}

export function clientPrefix(forwardedFor: string | null, proxyHops: number, remote: string | undefined): string {
  if (proxyHops > 0) {
    const forwarded = forwardedFor?.split(',').at(-proxyHops)?.trim();
    const prefix = ipPrefix(forwarded);
    if (prefix !== null) return prefix;
  }
  // A fetch without Node bindings has no socket; share a single fallback bucket.
  return ipPrefix(remote?.split('%', 1)[0]) ?? '0.0.0.0/24';
}

function ipPrefix(address: string | undefined): string | null {
  if (!address || address.includes('%')) return null;
  const family = isIP(address);
  if (family === 4) return `${address.slice(0, address.lastIndexOf('.'))}.0/24`;
  if (family !== 6) return null;

  // IPv6 may be compressed and may end in a dotted IPv4 address. Expand it
  // before bucketing so different spellings and IPv4-mapped addresses agree.
  if (address.includes('.')) {
    const colon = address.lastIndexOf(':');
    const octets = address.slice(colon + 1).split('.').map(Number);
    const pair = (i: number) => (Number(octets[i]) * 256 + Number(octets[i + 1])).toString(16);
    address = `${address.slice(0, colon)}:${pair(0)}:${pair(2)}`;
  }
  const halves = address.split('::');
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const parts = [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right].map((part) => parseInt(part, 16));
  if (parts.slice(0, 5).every((part) => part === 0) && parts[5] === 0xffff) {
    const a = Number(parts[6]);
    const b = Number(parts[7]);
    return `${a >> 8}.${a & 255}.${b >> 8}.0/24`;
  }
  return `${parts.slice(0, 4).map((part) => part.toString(16)).join(':')}::/64`;
}
