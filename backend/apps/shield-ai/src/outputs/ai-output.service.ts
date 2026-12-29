import {
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  KafkaProducerService,
  CANONICAL_TOPICS,
} from '../kafka/kafka-producer.service';

export interface CreateAiOutputInput {
  tenantId: string;
  environmentId: string;
  useCaseId: string;
  modelProfileId: string;
  promptProfileId: string;
  retrievalBundleId?: string;
  outputType: string;
  content: string;
  citations: Array<{ sourceType: string; sourceId: string }>;
  limitations: string[];
  safetyResult: string;
  authorizationDecisionId: string;
  correlationId: string;
}

@Injectable()
export class AiOutputService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly kafkaProducer: KafkaProducerService,
  ) {}

  async create(input: CreateAiOutputInput) {
    const output = await this.prisma.aiOutput.create({
      data: {
        tenant_id: input.tenantId,
        environment_id: input.environmentId,
        use_case_id: input.useCaseId,
        model_profile_id: input.modelProfileId,
        prompt_profile_id: input.promptProfileId,
        retrieval_bundle_id: input.retrievalBundleId,
        output_type: input.outputType,
        content: input.content,
        citations: JSON.stringify(input.citations),
        limitations: JSON.stringify(input.limitations),
        safety_result: input.safetyResult,
        review_status: 'UNREVIEWED',
        authorization_decision_id: input.authorizationDecisionId,
        correlation_id: input.correlationId,
      },
    });

    await this.kafkaProducer.publishEvent(
      CANONICAL_TOPICS.AI_COMPLETED,
      'ai.completed',
      {
        tenantId: input.tenantId,
        aiOutputId: output.id,
        useCaseId: input.useCaseId,
        safetyResult: input.safetyResult,
      },
      { correlationId: input.correlationId },
    );

    return output;
  }

  /** Cross-tenant access is rejected explicitly, not merely filtered — mirrors EvidenceService.assertTenantOwnership. */
  async getById(tenantId: string, outputId: string) {
    const output = await this.prisma.aiOutput.findUnique({
      where: { id: outputId },
    });
    if (!output) {
      throw new NotFoundException(`AiOutput '${outputId}' not found`);
    }
    if (output.tenant_id !== tenantId) {
      throw new ForbiddenException(
        `AiOutput '${outputId}' does not belong to this tenant`,
      );
    }
    return output;
  }

  /**
   * Addendum 01 Scenario A / §03 (G10): When cited underlying evidence or
   * detection assessments change (e.g. partial telemetry replay), flag all
   * dependent AI summaries/outputs for that tenant as REVIEW_REQUIRED without
   * mutating unrelated tenants.
   */
  async flagDependentOutputsForReview(params: {
    tenantId: string;
    citationSourceType: string;
    citationSourceId: string;
    revisionRef: string;
    reason: string;
  }): Promise<{
    tenantId: string;
    flaggedOutputIds: string[];
    revisionRef: string;
  }> {
    const outputs = await this.prisma.aiOutput.findMany({
      where: { tenant_id: params.tenantId },
    });

    const flaggedOutputIds: string[] = [];
    for (const out of outputs) {
      let citations: Array<{ sourceType?: string; sourceId?: string }> = [];
      try {
        const parsed = JSON.parse(out.citations || '[]');
        if (Array.isArray(parsed)) citations = parsed;
      } catch {
        citations = [];
      }

      const citesTarget = citations.some(
        (c) =>
          c.sourceId === params.citationSourceId &&
          (!params.citationSourceType ||
            !c.sourceType ||
            c.sourceType === params.citationSourceType),
      );
      if (!citesTarget) continue;

      let limitations: string[] = [];
      try {
        const parsed = JSON.parse(out.limitations || '[]');
        if (Array.isArray(parsed)) limitations = parsed;
      } catch {
        limitations = [];
      }

      const notice = `STALE_EVIDENCE_REVIEW_REQUIRED (${params.revisionRef}): ${params.reason}`;
      if (!limitations.includes(notice)) {
        limitations.push(notice);
      }

      await this.prisma.aiOutput.update({
        where: { id: out.id },
        data: {
          review_status: 'REVIEW_REQUIRED',
          limitations: JSON.stringify(limitations),
        },
      });
      flaggedOutputIds.push(out.id);
    }

    return {
      tenantId: params.tenantId,
      flaggedOutputIds,
      revisionRef: params.revisionRef,
    };
  }
}
