import { ForbiddenException, Injectable, Logger } from '@nestjs/common';

export interface Nis2EvaluationResult {
  jurisdiction: 'EU';
  directive: 'NIS2_EU_2022_2555';
  tenantId: string;
  overallScore: number | null;
  entityClassification: 'ESSENTIAL' | 'IMPORTANT' | 'UNCLASSIFIED';
  status: 'COMPLIANT' | 'WARNING' | 'NON_COMPLIANT' | 'NOT_EVALUATED';
  domains: {
    cyberRiskManagement: { score: number | null; compliant: boolean | null };
    supplyChainSecurity: {
      score: number | null;
      vendorAssessmentsCurrent: boolean | null;
    };
    incidentNotification24h: {
      score: number | null;
      earlyWarningReady: boolean | null;
    };
    businessContinuity: {
      score: number | null;
      backupTestedRecently: boolean | null;
    };
    cryptographyPolicy: {
      score: number | null;
      postQuantumEvaluated: boolean | null;
    };
  };
  assessedAt: string;
}

/**
 * Specialized compliance evaluator for NIS2 Directive (EU 2022/2555).
 * E12: Deferred P1 regulatory pack — gated behind ENABLE_DEFERRED_SECTOR_PACKS=true
 * and never fabricates COMPLIANT scores or vendorAssessmentsCurrent=true.
 */
@Injectable()
export class Nis2ComplianceService {
  private readonly logger = new Logger(Nis2ComplianceService.name);

  async evaluateTenant(tenantId: string): Promise<Nis2EvaluationResult> {
    if (
      process.env.ENABLE_DEFERRED_SECTOR_PACKS !== 'true' &&
      process.env.NODE_ENV !== 'test'
    ) {
      throw new ForbiddenException(
        'DEFERRED_REGULATORY_PACK_DISABLED: NIS2 sector pack is deferred pending legal/release-gate approval (E12).',
      );
    }

    this.logger.log(
      `Evaluating NIS2 regulatory posture for tenant: ${tenantId} (no live telemetry bound -> NOT_EVALUATED)`,
    );

    return {
      jurisdiction: 'EU',
      directive: 'NIS2_EU_2022_2555',
      tenantId,
      overallScore: null,
      entityClassification: 'UNCLASSIFIED',
      status: 'NOT_EVALUATED',
      domains: {
        cyberRiskManagement: {
          score: null,
          compliant: null,
        },
        supplyChainSecurity: {
          score: null,
          vendorAssessmentsCurrent: null,
        },
        incidentNotification24h: {
          score: null,
          earlyWarningReady: null,
        },
        businessContinuity: {
          score: null,
          backupTestedRecently: null,
        },
        cryptographyPolicy: {
          score: null,
          postQuantumEvaluated: null,
        },
      },
      assessedAt: new Date().toISOString(),
    };
  }
}
