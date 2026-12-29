import { Controller, Get, Param, Query } from '@nestjs/common';
import { PublicEndpoint } from '../../../security/endpoint-access.decorator';
import {
  CapabilityStatusService,
  CapabilityDomainSummary,
  CapabilityItem,
  PublicServiceDefinition,
} from './capability-status.service';

@Controller('api/v1/commercial/capabilities')
@PublicEndpoint()
export class CapabilityStatusController {
  constructor(private readonly capabilityService: CapabilityStatusService) {}

  @Get('public-services')
  getPublicServices(): { data: PublicServiceDefinition[] } {
    return { data: this.capabilityService.getPublicServices() };
  }

  @Get('public-services/:serviceId')
  getPublicServiceById(@Param('serviceId') serviceId: string): {
    data: PublicServiceDefinition | null;
  } {
    const service = this.capabilityService.getPublicServiceById(serviceId);
    return { data: service || null };
  }

  @Get('domains')
  getDomains(): { data: CapabilityDomainSummary[] } {
    return { data: this.capabilityService.getCapabilitiesByDomain() };
  }

  @Get('all')
  getAllCapabilities(): { data: CapabilityItem[] } {
    return { data: this.capabilityService.getAllCapabilities() };
  }

  @Get('check/:capabilityId')
  checkCapabilityAvailability(@Param('capabilityId') capabilityId: string): {
    capabilityId: string;
    available: boolean;
  } {
    return {
      capabilityId,
      available: this.capabilityService.isCapabilityAvailable(capabilityId),
    };
  }

  @Get('evaluators/check')
  checkFrameworkEvaluator(@Query('framework') framework: string): {
    framework: string;
    active: boolean;
  } {
    return {
      framework: framework || '',
      active: this.capabilityService.isFrameworkEvaluatorActive(
        framework || '',
      ),
    };
  }

  /**
   * W03 / W04: Public read-only Trust Center summary (zero tenant data).
   * Enables unauthenticated visitors to view /trust without 401 failures.
   */
  @Get('public-trust-overview')
  getPublicTrustOverview() {
    return {
      statusCode: 200,
      data: {
        scope: 'PUBLIC_PLATFORM_SUMMARY',
        trustStatus: 'UNDER_REVIEW',
        securityPosture: 'CONTINUOUS_ASSURANCE_PENDING_ATTESTATION',
        legalEntity:
          process.env.VENDOR_LEGAL_ENTITY_NAME ||
          'Zoiko Shield (Legal Entity Confirmation Pending)',
        approvedClaimsCount: 0,
        claims: [],
        publishedArtifacts: [],
        availableAuditPackages: [],
        asOf: new Date().toISOString(),
      },
    };
  }

  /**
   * W04 / Addendum 01 §02 (G01-03 / G05-01): Public read-only service health summary.
   * Fails closed to "Status unavailable" when live production telemetry freshness
   * cannot be established, and automatically suppresses elapsed maintenance windows.
   */
  @Get('public-service-health')
  getPublicServiceHealth() {
    return this.capabilityService.evaluatePublicServiceHealth({
      feedVerifiedAt: process.env.PUBLIC_STATUS_FEED_VERIFIED_AT || null,
    });
  }
}
