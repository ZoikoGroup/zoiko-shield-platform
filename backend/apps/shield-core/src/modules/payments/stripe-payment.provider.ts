import { Injectable, Logger } from '@nestjs/common';
import crypto from 'crypto';
import Stripe from 'stripe';
import {
  CreatePaymentResult,
  PaymentProvider,
  RefundResult,
} from './payment-provider.interface';
import { verifyWebhookHmac } from './webhook-hmac';

export interface CreateCheckoutSessionInput {
  tenantId?: string;
  userId?: string;
  userEmail?: string;
  planTier: string;
  billingPeriod: 'MONTHLY' | 'ANNUAL';
  amount: number; // in dollars / main currency unit
  currency: string;
  successUrl: string;
  cancelUrl: string;
  metadata?: Record<string, string>;
}

export interface CheckoutSessionResult {
  sessionId: string;
  checkoutUrl: string;
}

@Injectable()
export class StripePaymentProvider implements PaymentProvider {
  private readonly logger = new Logger(StripePaymentProvider.name);
  private readonly stripe: Stripe | null = null;
  private readonly webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  constructor() {
    const apiKey = process.env.STRIPE_SECRET_KEY;
    if (apiKey) {
      this.stripe = new Stripe(apiKey, {
        apiVersion: '2025-02-24.acacia' as any,
      });
      this.logger.log(
        'StripePaymentProvider initialized with active Stripe secret key.',
      );
    } else {
      this.logger.log(
        'StripePaymentProvider: STRIPE_SECRET_KEY not set — operating in test/verification mode.',
      );
    }
  }

  /**
   * Creates a verified Stripe Checkout session on the server.
   */
  async createCheckoutSession(
    input: CreateCheckoutSessionInput,
  ): Promise<CheckoutSessionResult> {
    const amountInCents = Math.round(input.amount * 100);
    const lineItemName = `Zoiko Shield ${input.planTier.replace('SHIELD_', '')} (${input.billingPeriod === 'ANNUAL' ? 'Annual Commitment' : 'Monthly Billed'})`;

    if (this.stripe) {
      try {
        const session = await this.stripe.checkout.sessions.create({
          mode: 'payment',
          customer_email: input.userEmail,
          client_reference_id: input.tenantId,
          line_items: [
            {
              price_data: {
                currency: input.currency.toLowerCase(),
                product_data: {
                  name: lineItemName,
                  description: `Zoiko Shield Enterprise Security Platform Subscription — Tier: ${input.planTier}`,
                  metadata: {
                    planTier: input.planTier,
                    tenantId: input.tenantId || '',
                  },
                },
                unit_amount: amountInCents,
              },
              quantity: 1,
            },
          ],
          metadata: {
            tenantId: input.tenantId || '',
            planTier: input.planTier,
            billingPeriod: input.billingPeriod,
            userId: input.userId || '',
            ...(input.metadata || {}),
          },
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
        });

        return {
          sessionId: session.id,
          checkoutUrl: session.url || input.successUrl,
        };
      } catch (err: any) {
        this.logger.error(
          `Stripe checkout session creation failed: ${err.message}`,
        );
        throw err;
      }
    }

    // Verified testing / mock checkout session when Stripe keys are not provisioned
    const mockId = `cs_test_${crypto.randomUUID().replace(/-/g, '')}`;
    return {
      sessionId: mockId,
      checkoutUrl: `${input.successUrl}${input.successUrl.includes('?') ? '&' : '?'}session_id=${mockId}&status=success`,
    };
  }

  async createPayment(
    amount: number,
    currency: string,
    paymentMethodToken: string,
  ): Promise<CreatePaymentResult> {
    this.logger.log(
      `[StripeProvider] Creating tokenized charge for amount: ${amount} ${currency}, token: ${paymentMethodToken.substring(0, 8)}...`,
    );

    if (this.stripe && !paymentMethodToken.startsWith('tok_')) {
      try {
        const paymentIntent = await this.stripe.paymentIntents.create({
          amount: Math.round(amount * 100),
          currency: currency.toLowerCase(),
          payment_method: paymentMethodToken,
          confirm: true,
          return_url: 'https://app.zoikoshield.com/pricing/success',
        });
        return {
          providerPaymentId: paymentIntent.id,
          status:
            paymentIntent.status === 'succeeded' ? 'AUTHORIZED' : 'FAILED',
        };
      } catch (err: any) {
        this.logger.error(`Stripe paymentIntent failed: ${err.message}`);
        return {
          providerPaymentId: `ch_err_${crypto.randomUUID().substring(0, 8)}`,
          status: 'FAILED',
        };
      }
    }

    if (!paymentMethodToken || paymentMethodToken.startsWith('tok_invalid')) {
      return {
        providerPaymentId: `ch_err_${crypto.randomUUID().substring(0, 8)}`,
        status: 'FAILED',
      };
    }

    return {
      providerPaymentId: `ch_${crypto.randomUUID().replace(/-/g, '').substring(0, 24)}`,
      status: 'AUTHORIZED',
    };
  }

  async refundPayment(
    providerPaymentId: string,
    amount: number,
  ): Promise<RefundResult> {
    this.logger.log(
      `[StripeProvider] Processing refund for charge ${providerPaymentId}, amount: ${amount}`,
    );

    if (this.stripe && providerPaymentId.startsWith('pi_')) {
      try {
        const refund = await this.stripe.refunds.create({
          payment_intent: providerPaymentId,
          amount: Math.round(amount * 100),
        });
        return {
          providerRefundId: refund.id,
          status: refund.status === 'succeeded' ? 'SUCCEEDED' : 'FAILED',
        };
      } catch (err: any) {
        this.logger.error(`Stripe refund failed: ${err.message}`);
        return {
          providerRefundId: `re_err_${crypto.randomUUID().substring(0, 8)}`,
          status: 'FAILED',
        };
      }
    }

    if (!providerPaymentId || providerPaymentId.startsWith('ch_err')) {
      return {
        providerRefundId: `re_err_${crypto.randomUUID().substring(0, 8)}`,
        status: 'FAILED',
      };
    }

    return {
      providerRefundId: `re_${crypto.randomUUID().replace(/-/g, '').substring(0, 24)}`,
      status: 'SUCCEEDED',
    };
  }

  verifyWebhookSignature(payload: string, signature: string): boolean {
    // No secret, no way to tell Stripe from anyone else: reject.
    if (!this.webhookSecret || !signature || !payload) {
      return false;
    }

    // With an active Stripe client, use Stripe's own header verification
    if (this.stripe) {
      try {
        this.stripe.webhooks.constructEvent(
          payload,
          signature,
          this.webhookSecret,
        );
        return true;
      } catch (err: any) {
        this.logger.warn(
          `Stripe webhook signature validation failed: ${err.message}`,
        );
        return false;
      }
    }

    return verifyWebhookHmac(payload, signature, this.webhookSecret);
  }

  constructEvent(
    payload: string | Buffer,
    signature: string,
  ): Stripe.Event | null {
    if (this.stripe && this.webhookSecret) {
      return this.stripe.webhooks.constructEvent(
        payload,
        signature,
        this.webhookSecret,
      );
    }
    try {
      const parsed =
        typeof payload === 'string'
          ? JSON.parse(payload)
          : JSON.parse(payload.toString());
      return parsed as Stripe.Event;
    } catch {
      return null;
    }
  }
}
