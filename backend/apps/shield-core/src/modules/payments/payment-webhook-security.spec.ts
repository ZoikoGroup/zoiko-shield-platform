import { createHmac, createHash } from 'crypto';
import { ConflictException } from '@nestjs/common';
import { ManualPaymentProvider } from './manual-payment.provider';
import { StripePaymentProvider } from './stripe-payment.provider';
import { PaymentService } from './payment.service';

const SECRET = 'unit-test-webhook-secret';
const hmac = (payload: string, secret = SECRET) =>
  createHmac('sha256', secret).update(payload).digest('hex');

describe('payment webhooks cannot be forged', () => {
  const saved = { ...process.env };

  beforeEach(() => {
    delete process.env.PAYMENT_WEBHOOK_SECRET;
    delete process.env.STRIPE_WEBHOOK_SECRET;
    delete process.env.STRIPE_SECRET_KEY;
  });
  afterAll(() => {
    process.env = saved;
  });

  const event = JSON.stringify({
    providerPaymentId: 'manual-pay-1',
    eventType: 'payment.settled',
  });

  describe('manual provider', () => {
    it('rejects a plain SHA-256 of the payload, which anyone can compute', () => {
      process.env.PAYMENT_WEBHOOK_SECRET = SECRET;
      const digest = createHash('sha256').update(event).digest('hex');
      expect(
        new ManualPaymentProvider().verifyWebhookSignature(event, digest),
      ).toBe(false);
    });

    it('rejects everything when no secret is configured', () => {
      const provider = new ManualPaymentProvider();
      const digest = createHash('sha256').update(event).digest('hex');
      expect(provider.verifyWebhookSignature(event, digest)).toBe(false);
      expect(provider.verifyWebhookSignature(event, hmac(event, ''))).toBe(
        false,
      );
    });

    it('accepts an HMAC made with the configured secret', () => {
      process.env.PAYMENT_WEBHOOK_SECRET = SECRET;
      expect(
        new ManualPaymentProvider().verifyWebhookSignature(event, hmac(event)),
      ).toBe(true);
    });
  });

  describe('a signed payload only settles what it names', () => {
    function service() {
      process.env.PAYMENT_WEBHOOK_SECRET = SECRET;
      const prisma = { payment: { findFirst: jest.fn() } };
      const idempotency = { run: jest.fn() };
      const instance = new PaymentService(
        prisma as any,
        idempotency as any,
        new ManualPaymentProvider(),
        {} as any,
      );
      return { instance, idempotency };
    }

    it.each([
      ['another payment', { providerPaymentId: 'manual-pay-2' }],
      ['another event', { eventType: 'payment.reversed' }],
    ])('rejects a genuine signature replayed against %s', async (_, change) => {
      const { instance, idempotency } = service();
      await expect(
        instance.handleProviderWebhook({
          providerPaymentId: 'manual-pay-1',
          eventType: 'payment.settled',
          payload: event,
          signature: hmac(event),
          ...change,
        }),
      ).rejects.toThrow(ConflictException);
      expect(idempotency.run).not.toHaveBeenCalled();
    });
  });

  describe('Stripe provider', () => {
    it.each(['sig_test_anything', 't=12345,v1=test-signature'])(
      'rejects the test signature %s',
      (signature) => {
        process.env.STRIPE_WEBHOOK_SECRET = SECRET;
        expect(
          new StripePaymentProvider().verifyWebhookSignature(event, signature),
        ).toBe(false);
      },
    );

    it('rejects everything when no secret is configured', () => {
      const provider = new StripePaymentProvider();
      expect(
        provider.verifyWebhookSignature(
          event,
          hmac(event, 'whsec_demo_secret_key_testing'),
        ),
      ).toBe(false);
      expect(provider.verifyWebhookSignature(event, 'sig_test_x')).toBe(false);
    });

    it('accepts an HMAC made with the configured secret', () => {
      process.env.STRIPE_WEBHOOK_SECRET = SECRET;
      expect(
        new StripePaymentProvider().verifyWebhookSignature(event, hmac(event)),
      ).toBe(true);
    });
  });
});
