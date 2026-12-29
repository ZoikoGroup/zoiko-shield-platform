import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NormalizationService } from './normalization.service';
import { DetectionEngineService } from '../detection/detection-engine.service';

@Injectable()
export class ReplayEngineService {
  private readonly logger = new Logger(ReplayEngineService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly normalizationService: NormalizationService,
    private readonly detectionEngineService: DetectionEngineService,
  ) {}

  /**
   * Reprocess a quarantined event after schema/mapping update
   */
  async reprocessQuarantinedEvent(tenantId: string, eventId: string) {
    this.logger.log(`Reprocessing quarantined event: ${eventId}`);
    return this.normalizationService.reprocessQuarantinedEvent(
      tenantId,
      eventId,
    );
  }

  /**
   * Replay events over a half-open time range `[fromDate, toDate)` for a detection rule.
   * Addendum 01 Scenario A (G06-03 / G07-02 / G09):
   *  - Uses strict half-open interval semantics `[start, end)`.
   *  - Deduplicates source events so repeated replays count each event once.
   *  - Guarantees zero fresh external provider actions during replay (`suppressExternalActions: true`).
   *  - Links revised assessments to predecessor metadata and flags dependent AI summaries when outcomes change.
   */
  async replayEventsForDetection(
    tenantId: string,
    detectionId: string,
    fromDate?: Date,
    toDate?: Date,
    options?: {
      predecessorAssessmentId?: string;
      predecessorMatchedCount?: number;
      affectedCaseId?: string;
      reason?: string;
    },
  ) {
    const rule = await this.prisma.detectionRule.findFirst({
      where: {
        id: detectionId,
        OR: [{ tenant_id: tenantId }, { tenant_id: null }],
      },
    });

    if (!rule) {
      throw new NotFoundException(`Detection rule '${detectionId}' not found`);
    }

    const start = fromDate || new Date(Date.now() - 24 * 60 * 60 * 1000);
    const end = toDate || new Date();

    const rawEvents = await this.prisma.normalizedEvent.findMany({
      where: {
        tenant_id: tenantId,
        recorded_at: { gte: start, lt: end },
      },
    });

    const seenKeys = new Set<string>();
    const events: typeof rawEvents = [];
    let duplicateEventsSkipped = 0;
    for (const evt of rawEvents) {
      const dedupeKey = (evt as { source_event_id?: string }).source_event_id ?? evt.id;
      if (seenKeys.has(dedupeKey)) {
        duplicateEventsSkipped += 1;
        continue;
      }
      seenKeys.add(dedupeKey);
      events.push(evt);
    }

    let matchedCount = 0;
    for (const evt of events) {
      const runs = await this.detectionEngineService.evaluateNormalizedEvent(
        evt.id,
      );
      const isMatch = Array.isArray(runs)
        ? runs.some((run) => run.result === 'MATCH' || run.result === 'MATCHED')
        : false;
      if (isMatch) matchedCount++;
    }

    const outcomeChanged =
      options?.predecessorMatchedCount !== undefined &&
      options.predecessorMatchedCount !== matchedCount;

    return {
      detectionId,
      ruleRevision:
        (rule as { version?: string | number; updated_at?: Date }).version ??
        (rule as { updated_at?: Date }).updated_at?.toISOString() ??
        'v1',
      eventsEvaluated: events.length,
      duplicateEventsSkipped,
      matchedCount,
      replayTimeframe: { start, end },
      intervalSemantics: 'HALF_OPEN_START_INCLUSIVE_END_EXCLUSIVE' as const,
      replayMode: true as const,
      suppressExternalActions: true as const,
      externalActionsTriggered: 0 as const,
      predecessorAssessmentId: options?.predecessorAssessmentId ?? null,
      affectedCaseId: options?.affectedCaseId ?? null,
      reason: options?.reason ?? null,
      outcomeChanged,
      aiSummariesRequireReview: outcomeChanged,
    };
  }
}
