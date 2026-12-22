import * as crypto from 'crypto';

/**
 * Hex HMAC-SHA256 check for payment webhooks. The caller is authenticated by
 * holding the secret, so a missing secret means nothing can be verified.
 */
export function verifyWebhookHmac(
  payload: string,
  signature: string,
  secret: string | undefined,
): boolean {
  if (!secret || !payload || !signature) return false;
  const expected = Buffer.from(
    crypto.createHmac('sha256', secret).update(payload).digest('hex'),
  );
  const received = Buffer.from(signature);
  return (
    expected.length === received.length &&
    crypto.timingSafeEqual(expected, received)
  );
}
