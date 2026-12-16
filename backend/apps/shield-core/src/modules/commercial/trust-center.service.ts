import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  IsIn,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

// Also the POST /commercial/trust-center/publish body: the global
// ValidationPipe (whitelist: true) strips any undecorated property.
export class PublishTrustCenterArtifactDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  title!: string;

  @IsIn([
    'SOC2',
    'ISO27001',
    'PCI_DSS',
    'HIPAA',
    'GDPR',
    'SECURITY_WHITEPAPER',
    'PEN_TEST_SUMMARY',
  ])
  category!:
    | 'SOC2'
    | 'ISO27001'
    | 'PCI_DSS'
    | 'HIPAA'
    | 'GDPR'
    | 'SECURITY_WHITEPAPER'
    | 'PEN_TEST_SUMMARY';

  @IsString()
  @MaxLength(4000)
  description!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  version!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  documentRef!: string;

  @IsISO8601()
  effectiveFrom!: string;

  @IsOptional()
  @IsISO8601()
  effectiveTo?: string;

  @IsIn(['PUBLIC', 'CUSTOMER_RESTRICTED', 'NDA_REQUIRED'])
  classification!: 'PUBLIC' | 'CUSTOMER_RESTRICTED' | 'NDA_REQUIRED';
}

@Injectable()
export class TrustCenterService {
  constructor(private readonly prisma: PrismaService) {}

  async publishArtifact(
    tenantId: string,
    dto: PublishTrustCenterArtifactDto,
    actorId: string,
  ) {
    if (!dto.title || !dto.documentRef) {
      throw new BadRequestException(
        'Artifact title and documentRef are required',
      );
    }

    const event = await this.prisma.commercialEvent.create({
      data: {
        event_type: 'trust_center.artifact_published',
        tenant_id: tenantId,
        actor: actorId,
        idempotency_key: `trust-center-pub-${Date.now()}-${Math.random()}`,
        payload: JSON.stringify({
          title: dto.title,
          category: dto.category,
          description: dto.description,
          version: dto.version,
          documentRef: dto.documentRef,
          effectiveFrom: dto.effectiveFrom,
          effectiveTo: dto.effectiveTo,
          classification: dto.classification,
        }),
      },
    });

    return {
      id: event.id,
      tenantId,
      ...dto,
      publishedAt: event.created_at,
      publishedBy: actorId,
    };
  }

  async getTrustCenterOverview(tenantId: string) {
    const claims = await this.prisma.claimRegister.findMany({
      where: { status: 'APPROVED' },
      take: 20,
    });

    const publications = await this.prisma.commercialEvent.findMany({
      where: {
        tenant_id: tenantId,
        event_type: 'trust_center.artifact_published',
      },
      orderBy: { created_at: 'desc' },
      take: 20,
    });

    const auditPackages = await this.prisma.auditPackage.findMany({
      where: { tenant_id: tenantId, status: { in: ['APPROVED', 'FROZEN'] } },
      orderBy: { created_at: 'desc' },
      take: 10,
    });

    return {
      tenantId,
      trustStatus:
        claims.length > 0 && auditPackages.length > 0
          ? 'EVIDENCE_PUBLISHED'
          : 'UNDER_REVIEW',
      securityPosture: 'CONTINUOUS_ASSURANCE_PENDING_ATTESTATION',
      approvedClaimsCount: claims.length,
      claims: claims.map((c) => ({
        claimKey: c.claim_key,
        claimWording: c.approved_wording,
        scope: c.scope,
        evidenceRequirement: c.evidence_refs,
      })),
      publishedArtifacts: publications.map((p) => {
        try {
          return {
            id: p.id,
            publishedAt: p.created_at,
            ...JSON.parse(p.payload),
          };
        } catch {
          return { id: p.id, publishedAt: p.created_at };
        }
      }),
      availableAuditPackages: auditPackages.map((a) => ({
        id: a.id,
        packageName: a.purpose,
        frameworkScope: a.framework_scope,
        frameworkVersion: a.version,
        status: a.status,
        frozenAt: a.frozen_at,
      })),
    };
  }

  async getProcurementWorkspace(tenantId: string) {
    const accounts = await this.prisma.commercialAccount.findMany({
      where: {
        tenantBindings: {
          some: { tenant_id: tenantId, status: 'ACTIVE' },
        },
      },
      take: 5,
    });

    return {
      tenantId,
      vendorDetails: {
        legalName:
          process.env.VENDOR_LEGAL_ENTITY_NAME ||
          'Zoiko Shield (Legal Entity Confirmation Pending)',
        brandName: 'ZoikoShield',
        dunsNumber: process.env.VENDOR_DUNS_NUMBER || 'PENDING_LEGAL_CONFIRMATION',
        taxId: process.env.VENDOR_TAX_ID || 'PENDING_LEGAL_CONFIRMATION',
        hqAddress: process.env.VENDOR_HQ_ADDRESS || 'PENDING_LEGAL_CONFIRMATION',
        remittanceBank:
          process.env.VENDOR_REMITTANCE_BANK || 'PENDING_FINANCE_CONFIRMATION',
      },
      commercialAccounts: accounts.map((a) => ({
        id: a.id,
        name: a.name,
        customerLegalName: a.customer_legal_name,
        currency: a.currency,
        billingSource: a.billing_source,
        contacts:
          typeof a.contacts === 'string' ? JSON.parse(a.contacts) : a.contacts,
        taxFacts:
          typeof a.tax_facts === 'string'
            ? JSON.parse(a.tax_facts)
            : a.tax_facts,
      })),
      securityExhibits: [
        {
          key: 'DPA',
          name: 'Data Processing Addendum',
          status:
            accounts.length > 0 ? 'AVAILABLE_ON_CONTRACT' : 'UNDER_REVIEW',
        },
        {
          key: 'SLA',
          name: 'Service Level Agreement',
          status:
            accounts.length > 0 ? 'SUBJECT_TO_ORDER_SCHEDULE' : 'UNDER_REVIEW',
        },
        {
          key: 'SOC2_TYPE_II',
          name: 'SOC 2 Type II Compliance Report',
          status: 'UNDER_REVIEW_ON_REQUEST',
        },
      ],
    };
  }
}
