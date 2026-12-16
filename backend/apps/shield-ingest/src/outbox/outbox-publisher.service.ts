import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { KafkaProducerService } from '../kafka/kafka.producer.service';
import { PlatformScope } from '../../../../libs/database/src';

/**
 * Polls unpublished OutboxEvent rows and publishes them to Kafka, then
 * stamps published_at — the actual publish-after-commit half of the
 * outbox pattern (spec §38). Pattern copied from EntraSchedulerService's
 * cron-poller shape.
 *
 * OutboxEvent is a table shared with shield-core (one Prisma schema, two
 * apps) — this poller only claims topics shield-ingest authors. Narrow,
 * explicit prefixes (no catch-all `event.*`) so there is zero overlap with
 * shield-core's owned list (identity.user., detection., alert., case.,
 * evidence., incident.).
 */
const SHIELD_INGEST_OWNED_TOPIC_PREFIXES = [
  'event.normalized.',
  'identity.directory-sync.',
  'identity.signin.',
  'connector.',
  'ingestion.',
  'normalization.',
  'telemetry.',
];

@Injectable()
export class OutboxPublisherService {
  private readonly logger = new Logger(OutboxPublisherService.name);
  private running = false;
  // Track per-event failure backoff in-process so poison-pill rows do not
  // starve newer events across consecutive 10s poll ticks (E03).
  private readonly failedBackoffUntil = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly kafkaProducer: KafkaProducerService,
  ) {}

  @PlatformScope('scheduled job OutboxPublisherService.publishPending')
  @Cron(CronExpression.EVERY_10_SECONDS)
  async publishPending(): Promise<void> {
    if (this.running) return;
    this.running = true;

    try {
      const now = Date.now();
      const pending = await this.prisma.outboxEvent.findMany({
        where: {
          published_at: null,
          OR: SHIELD_INGEST_OWNED_TOPIC_PREFIXES.map((prefix) => ({
            topic: { startsWith: prefix },
          })),
        },
        orderBy: { created_at: 'asc' },
        take: 100,
      });

      // Publish one at a time (keeps per-tenant ordering; skip events currently
      // in failure backoff so one poison pill cannot starve the queue), then
      // atomically mark only still-unpublished rows.
      const publishedIds: string[] = [];
      for (const event of pending) {
        const retryAfter = this.failedBackoffUntil.get(event.id) ?? 0;
        if (retryAfter > now) {
          continue;
        }
        try {
          await this.kafkaProducer.publishEvent(
            event.topic,
            event.event_type,
            { tenantId: event.tenant_id, ...JSON.parse(event.payload) },
            { correlationId: event.correlation_id ?? undefined },
          );
          publishedIds.push(event.id);
          this.failedBackoffUntil.delete(event.id);
        } catch (err) {
          this.failedBackoffUntil.set(event.id, now + 60_000);
          this.logger.error(
            `Failed to publish outbox event ${event.id} (backing off 60s): ${(err as Error).message}`,
          );
        }
      }
      if (publishedIds.length > 0) {
        await this.prisma.outboxEvent.updateMany({
          where: { id: { in: publishedIds }, published_at: null },
          data: { published_at: new Date() },
        });
      }
    } finally {
      this.running = false;
    }
  }
}
