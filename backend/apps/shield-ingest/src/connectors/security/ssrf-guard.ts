import { BadRequestException } from '@nestjs/common';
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
