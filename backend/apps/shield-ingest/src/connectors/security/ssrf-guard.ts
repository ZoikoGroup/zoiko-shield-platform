import { BadRequestException } from '@nestjs/common';
import * as dns from 'dns';
import * as net from 'net';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // ULA
  if (normalized.startsWith('fe80')) return true; // link-local
  if (normalized.startsWith('::ffff:')) {
    return isPrivateOrReservedIpv4(normalized.slice(7));
  }
  return false;
}

/**
 * E02: SSRF egress validator for connector webhook/API endpoints.
 * Rejects non-HTTPS URLs, loopback, RFC1918 private IPs, and cloud metadata endpoints.
 */
export function assertSafeConnectorEgressUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new BadRequestException('Invalid connector endpoint URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new BadRequestException(
      'Connector egress endpoints must use https://',
    );
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || BLOCKED_HOSTNAMES.has(host) || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new BadRequestException(
      `Connector egress host '${host}' is blocked by SSRF policy`,
    );
  }

  const ipVersion = net.isIP(host);
  if (ipVersion === 4 && isPrivateOrReservedIpv4(host)) {
    throw new BadRequestException(
      `Connector egress IPv4 '${host}' is in a private or reserved range`,
    );
  }
  if (ipVersion === 6 && isPrivateOrReservedIpv6(host)) {
    throw new BadRequestException(
      `Connector egress IPv6 '${host}' is in a private or reserved range`,
    );
  }

  return parsed;
}

/**
 * E02: Async SSRF egress validator with DNS resolution check.
 * Prevents DNS-rebinding / public-hostname-to-private-IP bypasses (e.g. resolving to 169.254.169.254 or 127.0.0.1).
 */
export async function assertSafeConnectorEgressUrlResolved(
  rawUrl: string,
): Promise<URL> {
  const parsed = assertSafeConnectorEgressUrl(rawUrl);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  if (net.isIP(host) !== 0) {
    return parsed;
  }

  let records: dns.LookupAddress[];
  try {
    records = await dns.promises.lookup(host, { all: true });
  } catch {
    throw new BadRequestException(
      `Connector egress host '${host}' could not be resolved safely`,
    );
  }

  if (!records || records.length === 0) {
    throw new BadRequestException(
      `Connector egress host '${host}' returned no DNS records`,
    );
  }

  for (const rec of records) {
    if (rec.family === 4 && isPrivateOrReservedIpv4(rec.address)) {
      throw new BadRequestException(
        `Connector egress host '${host}' resolved to private/reserved IPv4 '${rec.address}'`,
      );
    }
    if (rec.family === 6 && isPrivateOrReservedIpv6(rec.address)) {
      throw new BadRequestException(
        `Connector egress host '${host}' resolved to private/reserved IPv6 '${rec.address}'`,
      );
    }
  }

  return parsed;
}
