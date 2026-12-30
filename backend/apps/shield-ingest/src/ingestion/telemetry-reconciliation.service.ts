import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export interface TelemetryWatermarkCounts {
  tenantId: string;
  connectorId: string;
  watermarkIso: string;
  /** Total distinct events accepted (excluding duplicates). */
  acceptedCount: number;
  /** Events normalized and persisted/published downstream. */
  processedCount: number;
  /** Malformed or schema-invalid events isolated to quarantine. */
  quarantinedCount: number;
  /** Events currently buffered/in-flight in outbox or retry queue. */
  pendingCount: number;
  /** Duplicate deliveries dropped by idempotency check (accounted separately). */
  duplicateCount: number;
}

export interface TelemetryReconciliationReport extends TelemetryWatermarkCounts {
  accountedCount: number;
  /** Non-zero indicates silently lost or double-counted events. */
  unaccountedCount: number;
  reconciled: boolean;
}

export type IngestionReconciliationOutcome =
  'PROCESSED' | 'QUARANTINED' | 'PENDING' | 'DUPLICATE';

export interface HalfOpenInterval {
  /** Inclusive UTC ISO-8601 start timestamp: [startIso, endIso) */
  startIso: string;
  /** Exclusive UTC ISO-8601 end timestamp: [startIso, endIso) */
  endIso: string;
  reason?: string;
}

export interface CoverageExportSnapshot {
  exportId: string;
  tenantId: string;
  connectorId: string;
  exportedAtIso: string;
  connectorHealthyAtExport: boolean;
  /** Immutable snapshot of half-open missing intervals excluded from coverage. */
  excludedIntervals: HalfOpenInterval[];
  supersedesExportId: string | null;
}

export interface PartialRecoveryReplayResult {
  tenantId: string;
  connectorId: string;
  replayedInterval: HalfOpenInterval;
  distinctEventsAccepted: number;
  duplicateEventsSuppressed: number;
  remainingMissingIntervals: HalfOpenInterval[];
  externalActionsTriggered: 0;
  replayMode: true;
}

/**
 * E03 & Addendum 01 Scenario A (G06-03 / G07-02 / G09):
 * Durable Telemetry Watermark Reconciliation + Half-Open Coverage Gap Tracking.
 * Enforces `accepted = processed + quarantined + pending` at a defined watermark,
 * tracks missing intervals as half-open `[start, end)` ranges even after a
 * connector recovers, supports idempotent partial-recovery replay subtraction,
 * and preserves prior coverage export snapshots immutably.
 */
@Injectable()
export class TelemetryReconciliationService {
  private readonly counters = new Map<
    string,
    {
      tenantId: string;
      connectorId: string;
      acceptedCount: number;
      processedCount: number;
      quarantinedCount: number;
      pendingCount: number;
      duplicateCount: number;
    }
  >();

  /**
   * Coverage gaps (ingest.TelemetryCoverageGap), replayed event ids
   * (ingest.TelemetryReplayEvent) and export snapshots
   * (ingest.TelemetryCoverageExport) are durable: a restart or another replica
   * sees the same gaps, never counts a replayed event twice, and cannot alter a
   * prior export. The watermark counters above remain per-process runtime
   * metrics (E03).
   */
  constructor(private readonly prisma: PrismaService) {}

  private keyFor(tenantId: string, connectorId: string): string {
    return `${tenantId}:${connectorId}`;
  }

  /** Serialises gap changes for one (tenant, connector) inside a transaction. */
  private async lockCoverage(
    tx: Pick<PrismaService, '$executeRaw'>,
    tenantId: string,
    connectorId: string,
  ): Promise<void> {
    const lockKey = `telemetry-coverage:${this.keyFor(tenantId, connectorId)}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey})::bigint)`;
  }

  private async loadGaps(
    tx: Pick<PrismaService, 'telemetryCoverageGap'>,
    tenantId: string,
    connectorId: string,
  ): Promise<Array<{ startMs: number; endMs: number; reason?: string }>> {
    const rows = await tx.telemetryCoverageGap.findMany({
      where: { tenant_id: tenantId, connector_id: connectorId },
      orderBy: { start_at: 'asc' },
    });
    return rows.map((r) => ({
      startMs: r.start_at.getTime(),
      endMs: r.end_at.getTime(),
      reason: r.reason ?? undefined,
    }));
  }

  /** Replace the stored gaps for (tenant, connector) with `gaps`. */
  private async storeGaps(
    tx: Pick<PrismaService, 'telemetryCoverageGap'>,
    tenantId: string,
    connectorId: string,
    gaps: Array<{ startMs: number; endMs: number; reason?: string }>,
  ): Promise<void> {
    await tx.telemetryCoverageGap.deleteMany({
      where: { tenant_id: tenantId, connector_id: connectorId },
    });
    if (gaps.length > 0) {
      await tx.telemetryCoverageGap.createMany({
        data: gaps.map((g) => ({
          tenant_id: tenantId,
          connector_id: connectorId,
          start_at: new Date(g.startMs),
          end_at: new Date(g.endMs),
          reason: g.reason ?? null,
        })),
      });
    }
  }

  private toHalfOpen(
    gaps: Array<{ startMs: number; endMs: number; reason?: string }>,
  ): HalfOpenInterval[] {
    return gaps.map((g) => ({
      startIso: new Date(g.startMs).toISOString(),
      endIso: new Date(g.endMs).toISOString(),
      reason: g.reason,
    }));
  }

  private mergeIntervals(
    intervals: Array<{ startMs: number; endMs: number; reason?: string }>,
  ): Array<{ startMs: number; endMs: number; reason?: string }> {
    const valid = intervals
      .filter((i) => i.endMs > i.startMs)
      .sort((a, b) => a.startMs - b.startMs);
    if (valid.length === 0) return [];
    const merged: Array<{ startMs: number; endMs: number; reason?: string }> = [
      { ...valid[0] },
    ];
    for (let idx = 1; idx < valid.length; idx++) {
      const cur = valid[idx];
      const prev = merged[merged.length - 1];
      if (cur.startMs <= prev.endMs) {
        prev.endMs = Math.max(prev.endMs, cur.endMs);
        prev.reason = prev.reason ?? cur.reason;
      } else {
        merged.push({ ...cur });
      }
    }
    return merged;
  }

  /**
   * Record a telemetry outage/gap using strict half-open interval semantics `[startIso, endIso)`.
   */
  async recordCoverageGap(
    tenantId: string,
    connectorId: string,
    startIso: string,
    endIso: string,
    reason = 'FEED_GAP',
  ): Promise<HalfOpenInterval[]> {
    const startMs = new Date(startIso).getTime();
    const endMs = new Date(endIso).getTime();
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
      throw new Error(
        `Invalid half-open interval [${startIso}, ${endIso}): end must be strictly greater than start`,
      );
    }
    return this.prisma.$transaction(async (tx) => {
      await this.lockCoverage(tx, tenantId, connectorId);
      const existing = await this.loadGaps(tx, tenantId, connectorId);
      const merged = this.mergeIntervals([
        ...existing,
        { startMs, endMs, reason },
      ]);
      await this.storeGaps(tx, tenantId, connectorId, merged);
      return this.toHalfOpen(merged);
    });
  }

  /**
   * Return current unrecovered half-open `[startIso, endIso)` intervals for `(tenantId, connectorId)`.
   */
  async getMissingCoverageIntervals(
    tenantId: string,
    connectorId: string,
  ): Promise<HalfOpenInterval[]> {
    return this.toHalfOpen(
      await this.loadGaps(this.prisma, tenantId, connectorId),
    );
  }

  /**
   * Addendum 01 Scenario A: Apply a partial-recovery replay over half-open `[startIso, endIso)`.
   *  - Subtracts `[startIso, endIso)` from outstanding gaps (e.g. `[10:00, 10:15) \ [10:00, 10:08) = [10:08, 10:15)`).
   *  - Deduplicates every `sourceEventId` so replaying the same interval twice counts each event once.
   *  - Never mutates prior export snapshots and triggers zero external provider actions.
   */
  async applyPartialRecoveryReplay(params: {
    tenantId: string;
    connectorId: string;
    startIso: string;
    endIso: string;
    sourceEventIds: string[];
  }): Promise<PartialRecoveryReplayResult> {
    const startMs = new Date(params.startIso).getTime();
    const endMs = new Date(params.endIso).getTime();
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
      throw new Error(
        `Invalid replay half-open interval [${params.startIso}, ${params.endIso})`,
      );
    }

    const { inserted, remaining } = await this.prisma.$transaction(
      async (tx) => {
        await this.lockCoverage(tx, params.tenantId, params.connectorId);

        // A unique (tenant, connector, source event) row per counted event:
        // ON CONFLICT DO NOTHING skips ids already counted by any earlier
        // replay, and repeats within this batch.
        const created =
          params.sourceEventIds.length > 0
            ? await tx.telemetryReplayEvent.createMany({
                data: params.sourceEventIds.map((sourceEventId) => ({
                  tenant_id: params.tenantId,
                  connector_id: params.connectorId,
                  source_event_id: sourceEventId,
                })),
                skipDuplicates: true,
              })
            : { count: 0 };

        const currentGaps = await this.loadGaps(
          tx,
          params.tenantId,
          params.connectorId,
        );
        const left: Array<{ startMs: number; endMs: number; reason?: string }> =
          [];
        for (const gap of currentGaps) {
          if (endMs <= gap.startMs || startMs >= gap.endMs) {
            // No overlap
            left.push(gap);
          } else {
            // Left remainder: [gap.startMs, startMs)
            if (startMs > gap.startMs) {
              left.push({
                startMs: gap.startMs,
                endMs: startMs,
                reason: gap.reason,
              });
            }
            // Right remainder: [endMs, gap.endMs)
            if (endMs < gap.endMs) {
              left.push({
                startMs: endMs,
                endMs: gap.endMs,
                reason: gap.reason,
              });
            }
          }
        }
        const merged = this.mergeIntervals(left);
        await this.storeGaps(tx, params.tenantId, params.connectorId, merged);
        return { inserted: created.count, remaining: merged };
      },
    );

    const distinctEventsAccepted = inserted;
    const duplicateEventsSuppressed =
      params.sourceEventIds.length - distinctEventsAccepted;
    for (let i = 0; i < distinctEventsAccepted; i++) {
      this.recordOutcome(params.tenantId, params.connectorId, 'PROCESSED');
    }
    for (let i = 0; i < duplicateEventsSuppressed; i++) {
      this.recordOutcome(params.tenantId, params.connectorId, 'DUPLICATE');
    }

    return {
      tenantId: params.tenantId,
      connectorId: params.connectorId,
      replayedInterval: {
        startIso: new Date(startMs).toISOString(),
        endIso: new Date(endMs).toISOString(),
      },
      distinctEventsAccepted,
      duplicateEventsSuppressed,
      remainingMissingIntervals: this.toHalfOpen(remaining),
      externalActionsTriggered: 0,
      replayMode: true,
    };
  }

  /**
   * Create an immutable coverage export snapshot (Addendum 01 Scenario A).
   * Subsequent replays create new superseding snapshots and never alter prior exports.
   */
  async createCoverageExportSnapshot(params: {
    exportId: string;
    tenantId: string;
    connectorId: string;
    connectorHealthyAtExport: boolean;
    exportedAtIso?: string;
    supersedesExportId?: string | null;
  }): Promise<CoverageExportSnapshot> {
    const row = await this.prisma.$transaction(async (tx) => {
      // The gap lock makes the snapshot a consistent cut: no gap change or
      // replay for this connector interleaves with reading it.
      await this.lockCoverage(tx, params.tenantId, params.connectorId);
      const existing = await tx.telemetryCoverageExport.findUnique({
        where: {
          tenant_id_export_id: {
            tenant_id: params.tenantId,
            export_id: params.exportId,
          },
        },
      });
      if (existing) {
        throw new Error(
          `Coverage export '${params.exportId}' already exists and is immutable`,
        );
      }
      const excluded = this.toHalfOpen(
        await this.loadGaps(tx, params.tenantId, params.connectorId),
      ).map((i) => ({
        startIso: i.startIso,
        endIso: i.endIso,
        ...(i.reason !== undefined ? { reason: i.reason } : {}),
      }));
      return tx.telemetryCoverageExport.create({
        data: {
          tenant_id: params.tenantId,
          export_id: params.exportId,
          connector_id: params.connectorId,
          exported_at: params.exportedAtIso
            ? new Date(params.exportedAtIso)
            : new Date(),
          connector_healthy_at_export: params.connectorHealthyAtExport,
          excluded_intervals: excluded,
          supersedes_export_id: params.supersedesExportId ?? null,
        },
      });
    });
    return this.toSnapshot(row);
  }

  async getCoverageExportSnapshot(
    tenantId: string,
    exportId: string,
  ): Promise<CoverageExportSnapshot | undefined> {
    const row = await this.prisma.telemetryCoverageExport.findUnique({
      where: {
        tenant_id_export_id: { tenant_id: tenantId, export_id: exportId },
      },
    });
    return row ? this.toSnapshot(row) : undefined;
  }

  private toSnapshot(row: {
    export_id: string;
    tenant_id: string;
    connector_id: string;
    exported_at: Date;
    connector_healthy_at_export: boolean;
    excluded_intervals: unknown;
    supersedes_export_id: string | null;
  }): CoverageExportSnapshot {
    const excluded = (
      Array.isArray(row.excluded_intervals) ? row.excluded_intervals : []
    ) as HalfOpenInterval[];
    return Object.freeze({
      exportId: row.export_id,
      tenantId: row.tenant_id,
      connectorId: row.connector_id,
      exportedAtIso: row.exported_at.toISOString(),
      connectorHealthyAtExport: row.connector_healthy_at_export,
      excludedIntervals: Object.freeze(
        excluded.map((i) => Object.freeze({ ...i })),
      ) as unknown as HalfOpenInterval[],
      supersedesExportId: row.supersedes_export_id,
    });
  }

  recordOutcome(
    tenantId: string,
    connectorId: string,
    outcome: IngestionReconciliationOutcome,
  ): TelemetryReconciliationReport {
    const key = `${tenantId}:${connectorId}`;
    let entry = this.counters.get(key);
    if (!entry) {
      entry = {
        tenantId,
        connectorId,
        acceptedCount: 0,
        processedCount: 0,
        quarantinedCount: 0,
        pendingCount: 0,
        duplicateCount: 0,
      };
      this.counters.set(key, entry);
    }

    if (outcome === 'DUPLICATE') {
      entry.duplicateCount += 1;
    } else if (outcome === 'PROCESSED') {
      entry.acceptedCount += 1;
      entry.processedCount += 1;
    } else if (outcome === 'QUARANTINED') {
      entry.acceptedCount += 1;
      entry.quarantinedCount += 1;
    } else if (outcome === 'PENDING') {
      entry.acceptedCount += 1;
      entry.pendingCount += 1;
    }

    return this.reconcile({
      ...entry,
      watermarkIso: new Date().toISOString(),
    });
  }

  getRuntimeReport(
    tenantId: string,
    connectorId: string,
  ): TelemetryReconciliationReport {
    const key = `${tenantId}:${connectorId}`;
    const entry = this.counters.get(key) ?? {
      tenantId,
      connectorId,
      acceptedCount: 0,
      processedCount: 0,
      quarantinedCount: 0,
      pendingCount: 0,
      duplicateCount: 0,
    };
    return this.reconcile({
      ...entry,
      watermarkIso: new Date().toISOString(),
    });
  }

  getAggregateCounts(): {
    acceptedCount: number;
    processedCount: number;
    quarantinedCount: number;
    pendingCount: number;
    duplicateCount: number;
  } {
    let acceptedCount = 0;
    let processedCount = 0;
    let quarantinedCount = 0;
    let pendingCount = 0;
    let duplicateCount = 0;
    for (const c of this.counters.values()) {
      acceptedCount += c.acceptedCount;
      processedCount += c.processedCount;
      quarantinedCount += c.quarantinedCount;
      pendingCount += c.pendingCount;
      duplicateCount += c.duplicateCount;
    }
    return {
      acceptedCount,
      processedCount,
      quarantinedCount,
      pendingCount,
      duplicateCount,
    };
  }

  reconcile(input: TelemetryWatermarkCounts): TelemetryReconciliationReport {
    const accountedCount =
      input.processedCount + input.quarantinedCount + input.pendingCount;
    const unaccountedCount = input.acceptedCount - accountedCount;

    return {
      ...input,
      accountedCount,
      unaccountedCount,
      reconciled: unaccountedCount === 0,
    };
  }
}
