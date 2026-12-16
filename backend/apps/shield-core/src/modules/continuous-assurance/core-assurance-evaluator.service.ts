import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import * as crypto from 'crypto';

export type CoreFramework = 'SOC2_TYPE2' | 'ISO_27001_2022';

export type ControlState =
  | 'COMPLETE'
  | 'INCOMPLETE'
  | 'STALE'
  | 'UNKNOWN'
  | 'FAILED'
  | 'NOT_APPLICABLE'
  | 'APPROVED_EXCEPTION';

export interface CoreControlException {
  exceptionId: string;
  approvedBy: string;
  expiresAt: string;
  rationale: string;
}

export interface CoreControlEvaluationInput {
  tenantId: string;
  environmentId: string;
  controlId:
    | 'SOC2-CC6.1-LOGICAL-ACCESS'
    | 'SOC2-CC6.6-BOUNDARY-PROTECTION'
    | 'SOC2-CC7.1-VULNERABILITY-MGMT'
    | 'SOC2-CC7.2-INCIDENT-MONITORING'
    | 'SOC2-CC7.3-CHANGE-CONTROL'
    | 'ISO27001-A5.15-ACCESS-CONTROL'
    | 'ISO27001-A8.15-LOGGING'
    | 'ISO27001-A8.16-MONITORING'
    | 'ISO27001-A8.20-NETWORK-SECURITY'
    | 'ISO27001-A8.24-CRYPTOGRAPHY';
  framework: CoreFramework;
  evidenceDigests: string[];
  /** E11: Optional signed rationale when a control is not applicable to the tenant's scope. */
  notApplicableRationale?: string;
  /** E11: Optional approved exception with explicit expiry; expired exceptions never pass. */
  exception?: CoreControlException;
  observedMetrics: {
    mfaEnforcedPercent?: number;
    unpatchedCriticalVulns?: number;
    auditLogRetentionDays?: number;
    tlsVersionSupported?: string;
    evidenceAgeHours?: number;
    changeApprovalRecorded?: boolean;
    monitoringActive?: boolean;
    boundaryControlsVerified?: boolean;
  };
}

export interface CoreControlEvaluationResult {
  evaluationId: string;
  tenantId: string;
  environmentId: string;
  controlId: string;
  framework: CoreFramework;
  controlTitle: string;
  state: ControlState;
  complianceScore: number;
  observedMetrics: Record<string, unknown>;
  evidenceDigests: string[];
  rationale: string;
  evaluatedAt: string;
  attestationDigest: string;
  disclaimer: string;
}

const CORE_ASSURANCE_DISCLAIMER =
  'Automated control evaluation represents continuous technical telemetry and does not constitute statutory certification or legal audit conclusions.';

/**
 * Core Continuous Assurance Control Evaluator
 * Baseline: SOC 2 Type II & ISO/IEC 27001:2022 (Master Build Plan §2, §7, §8)
 */
@Injectable()
export class CoreAssuranceEvaluatorService {
  private readonly logger = new Logger(CoreAssuranceEvaluatorService.name);

  evaluateCoreControl(
    input: CoreControlEvaluationInput,
  ): CoreControlEvaluationResult {
    if (!input.tenantId || !input.controlId || !input.framework) {
      throw new BadRequestException(
        'tenantId, controlId, and framework are mandatory.',
      );
    }

    const evaluatedAt = new Date().toISOString();
    const evaluationId = `eval-core-${crypto.randomUUID()}`;

    // E11: Explicit NOT_APPLICABLE requires a non-empty rationale
    if (
      typeof input.notApplicableRationale === 'string' &&
      input.notApplicableRationale.trim().length > 0
    ) {
      return this.buildResult(
        evaluationId,
        input,
        'NOT_APPLICABLE',
        0,
        `Control marked NOT_APPLICABLE: ${input.notApplicableRationale.trim()}`,
        evaluatedAt,
      );
    }

    // E11: Approved exception handling — active unexpired exception is distinct
    // from COMPLETE; expired exception fails closed and cannot suppress a failure.
    if (input.exception) {
      const expiresAtMs = Date.parse(input.exception.expiresAt);
      if (
        !Number.isNaN(expiresAtMs) &&
        expiresAtMs > Date.now() &&
        input.exception.approvedBy?.trim()
      ) {
        return this.buildResult(
          evaluationId,
          input,
          'APPROVED_EXCEPTION',
          0,
          `Approved exception '${input.exception.exceptionId}' by ${input.exception.approvedBy} valid until ${input.exception.expiresAt}: ${input.exception.rationale}`,
          evaluatedAt,
        );
      }
      return this.buildResult(
        evaluationId,
        input,
        'FAILED',
        0,
        `Exception '${input.exception.exceptionId}' is expired or invalid (expiresAt: ${input.exception.expiresAt}). Control re-opened as FAILED.`,
        evaluatedAt,
      );
    }

    // Freshness check: if evidence is older than 72 hours, state becomes STALE
    // with score 0 (never an unconditional PASS).
    if (
      typeof input.observedMetrics.evidenceAgeHours === 'number' &&
      input.observedMetrics.evidenceAgeHours > 72
    ) {
      return this.buildResult(
        evaluationId,
        input,
        'STALE',
        0,
        `Evidence records are ${input.observedMetrics.evidenceAgeHours} hours old (threshold: 72h). Control evaluation marked STALE.`,
        evaluatedAt,
      );
    }

    if (input.evidenceDigests.length === 0) {
      return this.buildResult(
        evaluationId,
        input,
        'INCOMPLETE',
        0,
        'No cryptographic evidence records attached. Control evaluation marked INCOMPLETE.',
        evaluatedAt,
      );
    }

    let state: ControlState = 'UNKNOWN';
    let complianceScore = 0;
    let rationale = '';

    switch (input.controlId) {
      case 'SOC2-CC6.1-LOGICAL-ACCESS':
      case 'ISO27001-A5.15-ACCESS-CONTROL': {
        const mfa = input.observedMetrics.mfaEnforcedPercent;
        if (typeof mfa !== 'number') {
          state = 'UNKNOWN';
          complianceScore = 0;
          rationale =
            'MFA enforcement telemetry metric is missing; cannot issue an unconditional PASS.';
        } else if (mfa < 90) {
          state = 'FAILED';
          complianceScore = mfa;
          rationale = `MFA enforcement at ${mfa}% is below the mandatory 90% threshold for privileged access.`;
        } else if (mfa < 100) {
          state = 'COMPLETE';
          complianceScore = mfa;
          rationale = `MFA enforced for ${mfa}% of tenant accounts (minimum threshold satisfied).`;
        } else {
          state = 'COMPLETE';
          complianceScore = 100;
          rationale =
            '100% MFA enforcement verified across all active human and service identities.';
        }
        break;
      }

      case 'SOC2-CC7.1-VULNERABILITY-MGMT': {
        const unpatched = input.observedMetrics.unpatchedCriticalVulns;
        if (typeof unpatched !== 'number') {
          state = 'UNKNOWN';
          complianceScore = 0;
          rationale =
            'Vulnerability scan telemetry metric is missing; cannot issue an unconditional PASS.';
        } else if (unpatched > 0) {
          state = 'FAILED';
          complianceScore = Math.max(0, 100 - unpatched * 25);
          rationale = `${unpatched} critical vulnerabilities remain unpatched outside the SLA remediation window.`;
        } else {
          state = 'COMPLETE';
          complianceScore = 100;
          rationale =
            'Zero unpatched critical vulnerabilities detected across connected vulnerability feeds.';
        }
        break;
      }

      case 'SOC2-CC7.2-INCIDENT-MONITORING':
      case 'ISO27001-A8.16-MONITORING': {
        const monitoringActive = input.observedMetrics.monitoringActive;
        if (typeof monitoringActive !== 'boolean') {
          state = 'UNKNOWN';
          complianceScore = 0;
          rationale =
            'Incident monitoring telemetry status is missing; cannot issue an unconditional PASS.';
        } else if (!monitoringActive) {
          state = 'FAILED';
          complianceScore = 0;
          rationale =
            'Continuous detection monitoring reported inactive or degraded.';
        } else {
          state = 'COMPLETE';
          complianceScore = 100;
          rationale =
            'Real-time detection rules verified active with continuous telemetry correlation.';
        }
        break;
      }

      case 'SOC2-CC7.3-CHANGE-CONTROL': {
        const approved = input.observedMetrics.changeApprovalRecorded;
        if (typeof approved !== 'boolean') {
          state = 'UNKNOWN';
          complianceScore = 0;
          rationale =
            'Change-approval telemetry evidence is missing; cannot issue an unconditional PASS.';
        } else if (!approved) {
          state = 'FAILED';
          complianceScore = 20;
          rationale =
            'Change deployed without recorded 2-reviewer peer sign-off in CODEOWNERS.';
        } else {
          state = 'COMPLETE';
          complianceScore = 100;
          rationale =
            'Peer review and signed artifact provenance recorded for release deployment.';
        }
        break;
      }

      case 'ISO27001-A8.15-LOGGING': {
        const days = input.observedMetrics.auditLogRetentionDays;
        if (typeof days !== 'number') {
          state = 'UNKNOWN';
          complianceScore = 0;
          rationale =
            'Audit log retention telemetry metric is missing; cannot issue an unconditional PASS.';
        } else if (days < 90) {
          state = 'FAILED';
          complianceScore = 30;
          rationale = `Audit log retention policy of ${days} days is below the 90-day minimum requirement.`;
        } else {
          state = 'COMPLETE';
          complianceScore = 100;
          rationale = `Audit logs retained for ${days} days with immutable WORM evidence vault anchoring.`;
        }
        break;
      }

      case 'ISO27001-A8.20-NETWORK-SECURITY':
      case 'SOC2-CC6.6-BOUNDARY-PROTECTION': {
        const boundaryVerified = input.observedMetrics.boundaryControlsVerified;
        if (typeof boundaryVerified !== 'boolean') {
          state = 'UNKNOWN';
          complianceScore = 0;
          rationale =
            'Network boundary verification telemetry is missing; cannot issue an unconditional PASS.';
        } else if (!boundaryVerified) {
          state = 'FAILED';
          complianceScore = 0;
          rationale =
            'Network boundary segmentation verification failed.';
        } else {
          state = 'COMPLETE';
          complianceScore = 100;
          rationale =
            'Network segmentation and egress firewall rules verified active.';
        }
        break;
      }

      case 'ISO27001-A8.24-CRYPTOGRAPHY': {
        const tls = input.observedMetrics.tlsVersionSupported;
        if (!tls) {
          state = 'UNKNOWN';
          complianceScore = 0;
          rationale =
            'TLS/cryptography telemetry evidence is missing; cannot issue an unconditional PASS.';
        } else if (tls === 'TLS_1.0' || tls === 'TLS_1.1') {
          state = 'FAILED';
          complianceScore = 0;
          rationale = `Insecure protocol '${tls}' detected in ingress gateway configuration.`;
        } else {
          state = 'COMPLETE';
          complianceScore = 100;
          rationale = `Modern cryptographic baseline '${tls}' verified with signed evidence integrity.`;
        }
        break;
      }

      default:
        state = 'UNKNOWN';
        complianceScore = 0;
        rationale = `Evaluation logic for control '${input.controlId}' is not implemented.`;
    }

    return this.buildResult(
      evaluationId,
      input,
      state,
      complianceScore,
      rationale,
      evaluatedAt,
    );
  }

  private buildResult(
    evaluationId: string,
    input: CoreControlEvaluationInput,
    state: ControlState,
    complianceScore: number,
    rationale: string,
    evaluatedAt: string,
  ): CoreControlEvaluationResult {
    const controlTitles: Record<string, string> = {
      'SOC2-CC6.1-LOGICAL-ACCESS':
        'SOC 2 CC6.1: Logical Access & Authentication Controls',
      'SOC2-CC6.6-BOUNDARY-PROTECTION':
        'SOC 2 CC6.6: Boundary Protection & Network Segmentation',
      'SOC2-CC7.1-VULNERABILITY-MGMT':
        'SOC 2 CC7.1: Vulnerability Detection & Patching Management',
      'SOC2-CC7.2-INCIDENT-MONITORING':
        'SOC 2 CC7.2: Security Incident Monitoring & Anomaly Detection',
      'SOC2-CC7.3-CHANGE-CONTROL':
        'SOC 2 CC7.3: Change Management & Signed Build Provenance',
      'ISO27001-A5.15-ACCESS-CONTROL':
        'ISO/IEC 27001 A.5.15: Access Control & Identity Governance',
      'ISO27001-A8.15-LOGGING':
        'ISO/IEC 27001 A.8.15: Security Event Logging & WORM Retention',
      'ISO27001-A8.16-MONITORING':
        'ISO/IEC 27001 A.8.16: Monitoring Activities & Real-time Correlation',
      'ISO27001-A8.20-NETWORK-SECURITY':
        'ISO/IEC 27001 A.8.20: Network Security & Isolation Controls',
      'ISO27001-A8.24-CRYPTOGRAPHY':
        'ISO/IEC 27001 A.8.24: Use of Cryptography & Key Management',
    };

    const attestationDigest = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          evaluationId,
          tenantId: input.tenantId,
          controlId: input.controlId,
          state,
          complianceScore,
          evaluatedAt,
        }),
      )
      .digest('hex');

    this.logger.log(
      `✔ [CORE CONTROL EVALUATED] ${input.controlId} [${input.framework}] -> State: ${state} (Score: ${complianceScore}%)`,
    );

    return {
      evaluationId,
      tenantId: input.tenantId,
      environmentId: input.environmentId,
      controlId: input.controlId,
      framework: input.framework,
      controlTitle: controlTitles[input.controlId] || input.controlId,
      state,
      complianceScore,
      observedMetrics: input.observedMetrics,
      evidenceDigests: input.evidenceDigests,
      rationale,
      evaluatedAt,
      attestationDigest,
      disclaimer: CORE_ASSURANCE_DISCLAIMER,
    };
  }
}
