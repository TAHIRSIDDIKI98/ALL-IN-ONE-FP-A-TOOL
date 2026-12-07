import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { AppError } from '../../shared/errors.js';

export type DnsLookupAll = (
  hostname: string,
  options: { all: true },
) => Promise<ReadonlyArray<{ readonly address: string; readonly family: number }>>;

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  return false;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const normalized = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const zoneIdx = normalized.indexOf('%');
  const ip = zoneIdx >= 0 ? normalized.slice(0, zoneIdx) : normalized;

  const ipType = isIP(ip);
  if (ipType === 4) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (ipType === 6) {
    if (ip === '::' || ip === '::1' || ip === '0:0:0:0:0:0:0:1') return true;
    if (ip.startsWith('::ffff:')) {
      const mappedV4 = ip.slice('::ffff:'.length);
      if (isIP(mappedV4) === 4) {
        return isPrivateOrReservedIpv4(mappedV4);
      }
      // Hex mapped v4 e.g. ::ffff:7f00:1
      const hexParts = mappedV4.split(':');
      if (hexParts.length === 2) {
        const hi = Number.parseInt(hexParts[0]!, 16);
        const lo = Number.parseInt(hexParts[1]!, 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          return isPrivateOrReservedIpv4(v4);
        }
      }
      return true;
    }
    // fc00::/7 Unique Local IPv6 (fc.. or fd..)
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
    // fe80::/10 Link-local IPv6 (fe80..febf)
    if (/^fe[89ab][0-9a-f]/i.test(ip)) return true;
    return false;
  }
  return true;
}

export async function assertSafeWebhookUrl(
  rawUrl: string,
  options?: {
    readonly dnsLookup?: DnsLookupAll;
    readonly requireDnsResolution?: boolean;
  },
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'Webhook URL is malformed.',
      details: { code: 'WEBHOOK_URL_INVALID' },
    });
  }

  if (parsed.protocol !== 'https:') {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'Webhook URLs must use HTTPS.',
      details: { code: 'WEBHOOK_HTTPS_REQUIRED' },
    });
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'Webhook URLs cannot embed credentials.',
      details: { code: 'WEBHOOK_SSRF_BLOCKED' },
    });
  }

  const hostname = parsed.hostname.trim().toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (
    hostname.length === 0 ||
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.localhost')
  ) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'Webhook host cannot target localhost or internal domains.',
      details: { code: 'WEBHOOK_SSRF_BLOCKED' },
    });
  }

  if (isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new AppError('VALIDATION_FAILED', {
        userMessage: 'Webhook URL cannot target private or reserved IP ranges.',
        details: { code: 'WEBHOOK_SSRF_BLOCKED' },
      });
    }
    return parsed;
  }

  if (!hostname.includes('.')) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'Webhook hostname must be a qualified public domain.',
      details: { code: 'WEBHOOK_SSRF_BLOCKED' },
    });
  }

  const lookupFn: DnsLookupAll = options?.dnsLookup ?? ((h, opts) => lookup(h, opts));
  try {
    const records = await lookupFn(hostname, { all: true });
    if (records.length === 0 && options?.requireDnsResolution) {
      throw new AppError('VALIDATION_FAILED', {
        userMessage: 'Webhook hostname did not resolve to any address.',
        details: { code: 'WEBHOOK_SSRF_BLOCKED' },
      });
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        throw new AppError('VALIDATION_FAILED', {
          userMessage: 'Webhook hostname resolved to a private or reserved IP address.',
          details: { code: 'WEBHOOK_SSRF_BLOCKED' },
        });
      }
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (options?.requireDnsResolution) {
      throw new AppError('VALIDATION_FAILED', {
        userMessage: 'Webhook hostname DNS resolution failed.',
        details: { code: 'WEBHOOK_SSRF_BLOCKED' },
      });
    }
  }

  return parsed;
}
