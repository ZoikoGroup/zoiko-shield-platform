import { ForbiddenException, Injectable, Logger } from '@nestjs/common';

export interface DoraEvaluationResult {
  jurisdiction: 'EU';
  regulation: 'DORA_EU_2022_2554';
  tenantId: string;
  overallScore: number | null; // 0 - 100, null when unmeasured
  status: 'COMPLIANT' | 'WARNING' | 'NON_COMPLIANT' | 'NOT_EVALUATED';
  pillars: {
    ictRiskManagement: {
      score: number | null;
      controlsPassing: number;
      controlsTotal: number;
    };
    incidentReporting: {
      score: number | null;
      majorIncidentThresholdMinutes: number;
      compliant: boolean | null;
    };
    digitalResilienceTesting: { score: number | null; tlrpCompleted: boolean | null };
    thirdPartyRisk: { score: number | null; highRiskVendorsEvaluated: number };
    informationSharing: { score: number | null; activeFeed: boolean | null };
  };
  assessedAt: string;
}

/**
 * Specialized compliance evaluator for DORA (EU Digital Operational Resilience Act 2022/2554).
 * E12: Deferred P1 regulatory pack — gated behind ENABLE_DEFERRED_SECTOR_PACKS=true
 * and never fabricates COMPLIANT scores without live telemetry.
 */
@Injectable()
export class DoraComplianceService {
  private readonly logger = new Logger(DoraComplianceService.name);

  async evaluateTenant(tenantId: string): Promise<DoraEvaluationResult> {
    if (
      process.env.ENABLE_DEFERRED_SECTOR_PACKS !== 'true' &&
      process.env.NODE_ENV !== 'test'
    ) {
      throw new ForbiddenException(
        'DEFERRED_REGULATORY_PACK_DISABLED: DORA sector pack is deferred pending legal/release-gate approval (E12).',
      );
    }

    this.logger.log(
      `Evaluating DORA regulatory posture for tenant: ${tenantId} (no live telemetry bound -> NOT_EVALUATED)`,
    );

    return {
      jurisdiction: 'EU',
      regulation: 'DORA_EU_2022_2554',
      tenantId,
      overallScore: null,
      status: 'NOT_EVALUATED',
      pillars: {
        ictRiskManagement: {
          score: null,
          controlsPassing: 0,
          controlsTotal: 25,
        },
        incidentReporting: {
          score: null,
          majorIncidentThresholdMinutes: 240,
          compliant: null,
        },
        digitalResilienceTesting: {
          score: null,
          tlrpCompleted: null,
        },
        thirdPartyRisk: {
          score: null,
          highRiskVendorsEvaluated: 0,
        },
        informationSharing: {
          score: null,
          activeFeed: null,
        },
      },
      assessedAt: new Date().toISOString(),
    };
  }
}
