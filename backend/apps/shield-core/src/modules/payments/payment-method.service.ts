import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

// These are also the request bodies of PaymentMethodController: the global
// ValidationPipe (whitelist: true) strips any undecorated property.
export class AddPaymentMethodDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  commercialAccountId!: string;

  @IsIn(['CARD', 'ACH_DEBIT', 'SEPA_DEBIT', 'BANK_TRANSFER'])
  type!: 'CARD' | 'ACH_DEBIT' | 'SEPA_DEBIT' | 'BANK_TRANSFER';

  @IsIn(['STRIPE', 'ADYEN', 'MANUAL'])
  provider!: 'STRIPE' | 'ADYEN' | 'MANUAL';

  // A processor token (e.g. Stripe pm_...), never a raw card number.
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  providerPaymentMethodRef!: string;

  @IsOptional()
  @Matches(/^\d{4}$/)
  lastFour?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  cardBrand?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(12)
  expiryMonth?: number;

  @IsOptional()
  @IsInt()
  @Min(2000)
  @Max(2100)
  expiryYear?: number;

  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;

  // Address / name block whose fields vary by provider and country.
  @IsOptional()
  @IsObject()
  billingDetails?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  idempotencyKey?: string;
}

export class AccountingHandoffExportDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  periodKey!: string;

  @IsIn(['CSV', 'JSON', 'QUICKBOOKS_IIF', 'NETSUITE_CSV'])
  exportFormat!: 'CSV' | 'JSON' | 'QUICKBOOKS_IIF' | 'NETSUITE_CSV';

  @IsOptional()
  @IsString()
  @MaxLength(128)
  idempotencyKey?: string;
}

@Injectable()
export class PaymentMethodService {
  constructor(private readonly prisma: PrismaService) {}

  async addPaymentMethod(
    tenantId: string,
    dto: AddPaymentMethodDto,
    actorId: string,
  ) {
    if (!dto.commercialAccountId || !dto.providerPaymentMethodRef) {
      throw new BadRequestException(
        'commercialAccountId and providerPaymentMethodRef are required',
      );
    }

    const idempotencyKey =
      dto.idempotencyKey?.trim() ||
      `pm-add-${tenantId}-${dto.commercialAccountId}-${dto.providerPaymentMethodRef}`;

    const existingEvent = await this.prisma.commercialEvent.findFirst({
      where: {
        tenant_id: tenantId,
        idempotency_key: idempotencyKey,
      },
    });
    if (existingEvent) {
      return {
        paymentMethodId: existingEvent.id,
        tenantId,
        commercialAccountId: dto.commercialAccountId,
        type: dto.type,
        provider: dto.provider,
        lastFour: dto.lastFour,
        isPrimary: dto.isPrimary ?? true,
        status: 'ACTIVE',
        addedAt: existingEvent.created_at,
        idempotentReplay: true,
      };
    }

    const event = await this.prisma.commercialEvent.create({
      data: {
        event_type: 'payment_method.added',
        tenant_id: tenantId,
        actor: actorId,
        idempotency_key: idempotencyKey,
        payload: JSON.stringify({
          commercialAccountId: dto.commercialAccountId,
          type: dto.type,
          provider: dto.provider,
          providerPaymentMethodRef: dto.providerPaymentMethodRef,
          lastFour: dto.lastFour,
          cardBrand: dto.cardBrand,
          expiryMonth: dto.expiryMonth,
          expiryYear: dto.expiryYear,
          isPrimary: dto.isPrimary ?? true,
          billingDetails: dto.billingDetails,
        }),
      },
    });

    return {
      paymentMethodId: event.id,
      tenantId,
      commercialAccountId: dto.commercialAccountId,
      type: dto.type,
      provider: dto.provider,
      lastFour: dto.lastFour,
      isPrimary: dto.isPrimary ?? true,
      status: 'ACTIVE',
      addedAt: event.created_at,
    };
  }

  async listPaymentMethods(tenantId: string, commercialAccountId: string) {
    const events = await this.prisma.commercialEvent.findMany({
      where: {
        tenant_id: tenantId,
        event_type: 'payment_method.added',
      },
      orderBy: { created_at: 'desc' },
    });

    const methods: any[] = [];
    for (const e of events) {
      try {
        const payload = JSON.parse(e.payload);
        if (payload.commercialAccountId === commercialAccountId) {
          methods.push({ id: e.id, addedAt: e.created_at, ...payload });
        }
      } catch {
        // ignore invalid JSON payload
      }
    }

    return methods;
  }

  async exportAccountingHandoff(
    tenantId: string,
    dto: AccountingHandoffExportDto,
    actorId: string,
  ) {
    // E01 / E15: Strictly scope exported invoices to commercial accounts
    // belonging to the authenticated tenant (never leak cross-tenant invoices).
    const tenantAccounts = await this.prisma.commercialAccount.findMany({
      where: {
        tenantBindings: {
          some: { tenant_id: tenantId, status: 'ACTIVE' },
        },
      },
      select: { id: true },
    });
    const accountIds = tenantAccounts.map((a) => a.id);

    const invoices =
      accountIds.length === 0
        ? []
        : await this.prisma.commercialInvoice.findMany({
            where: {
              commercial_account_id: { in: accountIds },
              status: { in: ['ISSUED', 'PAID'] },
            },
            include: { lines: true },
            take: 100,
          });

    const handoffLines = invoices.map((inv) => ({
      invoiceId: inv.id,
      issueDate: inv.issued_at,
      totalAmount: inv.total_amount,
      currency: inv.currency,
      status: inv.status,
      revenueAccountCode: '4000-SAAS-SUBSCRIPTION',
      taxAccountCode: '2200-SALES-TAX-PAYABLE',
      arAccountCode: '1200-ACCOUNTS-RECEIVABLE',
    }));

    const idempotencyKey =
      dto.idempotencyKey?.trim() ||
      `acct-handoff-${tenantId}-${dto.periodKey}-${dto.exportFormat}`;

    const existingExport = await this.prisma.commercialEvent.findFirst({
      where: {
        tenant_id: tenantId,
        idempotency_key: idempotencyKey,
      },
    });

    const event =
      existingExport ??
      (await this.prisma.commercialEvent.create({
        data: {
          event_type: 'accounting.handoff_exported',
          tenant_id: tenantId,
          actor: actorId,
          idempotency_key: idempotencyKey,
          payload: JSON.stringify({
            periodKey: dto.periodKey,
            format: dto.exportFormat,
            totalInvoicesExported: invoices.length,
            exportedAt: new Date().toISOString(),
          }),
        },
      }));

    return {
      exportBatchId: event.id,
      periodKey: dto.periodKey,
      format: dto.exportFormat,
      invoiceCount: invoices.length,
      handoffData: handoffLines,
      exportedAt: event.created_at,
      exportedBy: actorId,
      idempotentReplay: Boolean(existingExport),
    };
  }

  getSellerMerchantConfig() {
    // W06: Neutral env-driven entity identity pending Legal confirmation.
    const sellerLegalEntity =
      process.env.VENDOR_LEGAL_ENTITY_NAME?.trim() ||
      'Zoiko Shield (Legal Entity Confirmation Pending)';
    const taxId = process.env.VENDOR_TAX_ID?.trim() || 'ON_REQUEST';
    const stripeAccountId =
      process.env.STRIPE_MERCHANT_ACCOUNT_ID?.trim() || 'UNCONFIGURED';
    const adyenMerchantAccount =
      process.env.ADYEN_MERCHANT_ACCOUNT?.trim() || 'UNCONFIGURED';

    return {
      sellerLegalEntity,
      taxId,
      merchantAccounts: [
        {
          provider: 'STRIPE',
          accountId: stripeAccountId,
          region: 'US/GLOBAL',
        },
        {
          provider: 'ADYEN',
          merchantAccount: adyenMerchantAccount,
          region: 'EU/UK',
        },
      ],
      defaultCurrency: 'USD',
      supportedCurrencies: ['USD', 'EUR', 'GBP', 'CAD', 'AUD'],
    };
  }
}
