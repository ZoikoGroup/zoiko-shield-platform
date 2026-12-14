import { BadRequestException } from '@nestjs/common';
import { assertSafeConnectorEgressUrl } from './ssrf-guard';

describe('Reconciliation E02: SSRF Egress Guard', () => {
  it('blocks cloud metadata, loopback, RFC1918, and non-HTTPS URLs', () => {
    expect(() =>
      assertSafeConnectorEgressUrl('http://api.crowdstrike.com/v1'),
    ).toThrow(BadRequestException);
    expect(() =>
      assertSafeConnectorEgressUrl('https://169.254.169.254/latest/meta-data/'),
    ).toThrow(BadRequestException);
    expect(() =>
      assertSafeConnectorEgressUrl('https://metadata.google.internal/computeMetadata/v1/'),
    ).toThrow(BadRequestException);
    expect(() =>
      assertSafeConnectorEgressUrl('https://127.0.0.1/admin'),
    ).toThrow(BadRequestException);
    expect(() =>
      assertSafeConnectorEgressUrl('https://10.0.0.5/internal'),
    ).toThrow(BadRequestException);
    expect(() =>
      assertSafeConnectorEgressUrl('https://192.168.1.10/webhook'),
    ).toThrow(BadRequestException);
  });

  it('allows public HTTPS provider URLs', () => {
    const parsed = assertSafeConnectorEgressUrl('https://api.crowdstrike.com/oauth2/token');
    expect(parsed.hostname).toBe('api.crowdstrike.com');
  });
});
