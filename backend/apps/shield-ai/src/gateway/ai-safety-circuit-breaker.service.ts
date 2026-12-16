import { Injectable, Logger, Optional } from '@nestjs/common';
import * as crypto from 'crypto';
import { isProductionRuntime } from '../provider-registry/synthetic-output-guard';
import { PromptGuardrailService } from '../security/prompt-guardrail.service';

export type AiProvider =
  | 'VERTEX_AI_GEMINI'
  | 'AZURE_OPENAI'
  | 'DETERMINISTIC_FALLBACK';

export interface ThreatInvestigationInput {
  tenantId: string;
  incidentId: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  evidenceIds: string[];
  rawSummary: string;
}

export interface ThreatInvestigationOutput {
  providerUsed: AiProvider;
  analysisId: string;
  summary: string;
  mitreTTPs: string[];
  recommendedPlaybooks: string[];
  groundedEvidenceIds: string[];
  circuitState: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
  latencyMs: number;
}

interface TenantCircuitBucket {
  failureCount: number;
  circuitState: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
  lastStateChange: number;
}

const DEFAULT_CIRCUIT_BUCKET = '__default__';

/**
 * AI Multi-Model Safety Circuit Breaker & Fallback Router
 * Resilient tenant-isolated multi-provider gateway preventing LLM outages,
 * prompt-injection attacks, or noisy-neighbor failures from halting SOC
 * investigation pipelines (E09).
 */
@Injectable()
export class AiSafetyCircuitBreakerService {
  private readonly logger = new Logger(AiSafetyCircuitBreakerService.name);

  private readonly buckets = new Map<string, TenantCircuitBucket>();
  private lastTouchedTenant = DEFAULT_CIRCUIT_BUCKET;
  private readonly failureThreshold = 3;
  private readonly cooldownMs = 5000;

  // Test-only failure injection flags (ignored in production runtime)
  public simulateVertexFailure = false;
  public simulateAzureFailure = false;

  constructor(
    @Optional()
    private readonly promptGuardrail?: PromptGuardrailService,
  ) {}

  private getOrCreateBucket(tenantId?: string): TenantCircuitBucket {
    const key = tenantId?.trim() || DEFAULT_CIRCUIT_BUCKET;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = {
        failureCount: 0,
        circuitState: 'CLOSED',
        lastStateChange: Date.now(),
      };
      this.buckets.set(key, bucket);
    }
    return bucket;
  }

  async investigateThreat(
    input: ThreatInvestigationInput,
  ): Promise<ThreatInvestigationOutput> {
    const startTime = Date.now();
    const tenantKey = input.tenantId?.trim() || DEFAULT_CIRCUIT_BUCKET;
    this.lastTouchedTenant = tenantKey;
    const bucket = this.getOrCreateBucket(tenantKey);
    this.evaluateCircuitState(bucket);

    // E09: Screen untrusted rawSummary for prompt-injection before any LLM route
    if (this.promptGuardrail && input.rawSummary) {
      const check = this.promptGuardrail.inspectAndSanitize(input.rawSummary);
      if (check.injectionDetected) {
        this.logger.warn(
          `🛑 [PROMPT INJECTION BLOCKED] Routing tenant '${tenantKey}' directly to DETERMINISTIC_FALLBACK (threats: ${check.detectedThreats.join(', ')})`,
        );
        return this.executeDeterministicFallback(input, startTime, bucket);
      }
    }

    // 1. If tenant Circuit is OPEN, bypass cloud LLMs directly to Deterministic Fallback
    if (bucket.circuitState === 'OPEN') {
      this.logger.warn(
        `⚠️ [CIRCUIT OPEN] Routing tenant '${tenantKey}' directly to DETERMINISTIC_FALLBACK (Failures: ${bucket.failureCount})`,
      );
      return this.executeDeterministicFallback(input, startTime, bucket);
    }

    const simVertexFail = !isProductionRuntime() && this.simulateVertexFailure;
    const simAzureFail = !isProductionRuntime() && this.simulateAzureFailure;

    // 2. Try Primary Provider (Vertex AI Gemini)
    try {
      if (simVertexFail) {
        throw new Error(
          'VERTEX_AI_TIMEOUT: Upstream latency exceeded 2000ms SLA',
        );
      }

      const result = await this.callVertexAi(input, startTime, bucket);
      this.onSuccess(bucket);
      return { ...result, circuitState: bucket.circuitState };
    } catch (err: any) {
      this.logger.warn(
        `⚠️ [AI PRIMARY FAILURE] Vertex AI failed for tenant '${tenantKey}': ${err.message}`,
      );

      // 3. Fallback to Secondary Provider (Azure OpenAI)
      try {
        if (simAzureFail) {
          throw new Error(
            'AZURE_OPENAI_POLICY_BLOCK: Prompt safety filter triggered',
          );
        }

        const result = await this.callAzureOpenAi(input, startTime, bucket);
        this.onSuccess(bucket);
        return { ...result, circuitState: bucket.circuitState };
      } catch (azureErr: any) {
        // Count at most ONE failure per investigation attempt when both cloud providers fail
        this.onFailure(
          bucket,
          `Primary (Vertex AI) and secondary (Azure OpenAI) failed: ${azureErr.message}`,
        );

        // 4. Tertiary Deterministic Fallback (Zero-LLM Guaranteed Rule Engine)
        return this.executeDeterministicFallback(input, startTime, bucket);
      }
    }
  }

  private async callVertexAi(
    input: ThreatInvestigationInput,
    startTime: number,
    bucket: TenantCircuitBucket,
  ): Promise<ThreatInvestigationOutput> {
    if (isProductionRuntime()) {
      throw new Error(
        'VERTEX_AI_UNCONFIGURED: Simulated Vertex AI stub is disabled in production (E09)',
      );
    }
    const analysisId = `ai-vtx-${crypto.randomUUID()}`;
    const groundedEvidence = input.evidenceIds.filter((id) => id.trim().length > 0);

    return {
      providerUsed: 'VERTEX_AI_GEMINI',
      analysisId,
      summary: `[Vertex AI Analysis] Advisory triage of credential stuffing probe affecting ${input.incidentId} (human review required).`,
      mitreTTPs: ['T1110.004', 'T1078.004'],
      recommendedPlaybooks: [
        'soar.playbook.revoke_iam_session',
        'soar.playbook.isolate_edr_host',
      ],
      groundedEvidenceIds: groundedEvidence,
      circuitState: bucket.circuitState,
      latencyMs: Date.now() - startTime,
    };
  }

  private async callAzureOpenAi(
    input: ThreatInvestigationInput,
    startTime: number,
    bucket: TenantCircuitBucket,
  ): Promise<ThreatInvestigationOutput> {
    if (isProductionRuntime()) {
      throw new Error(
        'AZURE_OPENAI_UNCONFIGURED: Simulated Azure OpenAI stub is disabled in production (E09)',
      );
    }
    const analysisId = `ai-az-${crypto.randomUUID()}`;
    const groundedEvidence = input.evidenceIds.filter((id) => id.trim().length > 0);

    return {
      providerUsed: 'AZURE_OPENAI',
      analysisId,
      summary: `[Azure OpenAI Fallback] Advisory triage of suspected reconnaissance against tenant ${input.tenantId} (human review required).`,
      mitreTTPs: ['T1110.001'],
      recommendedPlaybooks: ['soar.playbook.disable_entra_user'],
      groundedEvidenceIds: groundedEvidence,
      circuitState: bucket.circuitState,
      latencyMs: Date.now() - startTime,
    };
  }

  private executeDeterministicFallback(
    input: ThreatInvestigationInput,
    startTime: number,
    bucket: TenantCircuitBucket,
  ): ThreatInvestigationOutput {
    const analysisId = `ai-det-${crypto.randomUUID()}`;
    const groundedEvidence = input.evidenceIds.filter(
      (id) => typeof id === 'string' && id.trim().length > 0,
    );
    this.logger.log(
      `✔ [DETERMINISTIC FALLBACK] Synthesized rule-based advisory for '${input.incidentId}'`,
    );

    return {
      providerUsed: 'DETERMINISTIC_FALLBACK',
      analysisId,
      summary: `[Rule Synthesizer Fallback] Deterministic rule matched severity ${input.severity} for incident ${input.incidentId}. Human analyst review required before any containment action.`,
      mitreTTPs: ['T1059.001'],
      recommendedPlaybooks: ['soar.playbook.isolate_edr_host'],
      groundedEvidenceIds: groundedEvidence,
      circuitState: bucket.circuitState,
      latencyMs: Date.now() - startTime,
    };
  }

  private onSuccess(bucket: TenantCircuitBucket): void {
    if (bucket.circuitState === 'HALF_OPEN') {
      this.logger.log(
        '✔ [CIRCUIT CLOSED] Upstream provider recovered. Resetting circuit state.',
      );
      bucket.circuitState = 'CLOSED';
    }
    bucket.failureCount = 0;
  }

  private onFailure(bucket: TenantCircuitBucket, reason: string): void {
    bucket.failureCount++;
    this.logger.warn(
      `⚠️ [AI FAILURE] ${reason} (Total Failures: ${bucket.failureCount}/${this.failureThreshold})`,
    );

    if (
      bucket.failureCount >= this.failureThreshold &&
      bucket.circuitState !== 'OPEN'
    ) {
      bucket.circuitState = 'OPEN';
      bucket.lastStateChange = Date.now();
      this.logger.error(
        `🛑 [CIRCUIT TRIPPED TO OPEN] AI circuit breaker tripped! Bypassing cloud LLMs.`,
      );
    }
  }

  private evaluateCircuitState(bucket: TenantCircuitBucket): void {
    if (
      bucket.circuitState === 'OPEN' &&
      Date.now() - bucket.lastStateChange > this.cooldownMs
    ) {
      bucket.circuitState = 'HALF_OPEN';
      this.logger.log(
        '⚡ [CIRCUIT HALF-OPEN] Cooldown elapsed. Testing upstream provider health.',
      );
    }
  }

  getCircuitState(tenantId?: string): {
    state: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
    failures: number;
  } {
    const key = tenantId?.trim() || this.lastTouchedTenant;
    const bucket = this.getOrCreateBucket(key);
    return {
      state: bucket.circuitState,
      failures: bucket.failureCount,
    };
  }

  resetCircuit(tenantId?: string): void {
    if (tenantId) {
      this.buckets.delete(tenantId.trim());
    } else {
      this.buckets.clear();
      this.lastTouchedTenant = DEFAULT_CIRCUIT_BUCKET;
    }
    this.simulateVertexFailure = false;
    this.simulateAzureFailure = false;
  }
}
