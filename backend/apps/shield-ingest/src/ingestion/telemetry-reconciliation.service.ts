import { Injectable } from '@nestjs/common';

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
  | 'PROCESSED'
  | 'QUARANTINED'
  | 'PENDING'
  | 'DUPLICATE';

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

  private readonly missingGaps = new Map<
    string,
    Array<{ startMs: number; endMs: number; reason?: string }>
  >();

  private readonly seenReplayEventIds = new Map<string, Set<string>>();
  private readonly immutableExports = new Map<string, CoverageExportSnapshot>();

  private keyFor(tenantId: string, connectorId: string): string {
    return `${tenantId}:${connectorId}`;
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
  recordCoverageGap(
    tenantId: string,
    connectorId: string,
    startIso: string,
    endIso: string,
    reason = 'FEED_GAP',
  ): HalfOpenInterval[] {
    const startMs = new Date(startIso).getTime();
    const endMs = new Date(endIso).getTime();
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
      throw new Error(
        `Invalid half-open interval [${startIso}, ${endIso}): end must be strictly greater than start`,
      );
    }
    const key = this.keyFor(tenantId, connectorId);
    const existing = this.missingGaps.get(key) ?? [];
    const merged = this.mergeIntervals([
      ...existing,
      { startMs, endMs, reason },
    ]);
    this.missingGaps.set(key, merged);
    return this.getMissingCoverageIntervals(tenantId, connectorId);
  }

  /**
   * Return current unrecovered half-open `[startIso, endIso)` intervals for `(tenantId, connectorId)`.
   */
  getMissingCoverageIntervals(
    tenantId: string,
    connectorId: string,
  ): HalfOpenInterval[] {
    const key = this.keyFor(tenantId, connectorId);
    return (this.missingGaps.get(key) ?? []).map((g) => ({
      startIso: new Date(g.startMs).toISOString(),
      endIso: new Date(g.endMs).toISOString(),
      reason: g.reason,
    }));
  }

  /**
   * Addendum 01 Scenario A: Apply a partial-recovery replay over half-open `[startIso, endIso)`.
   *  - Subtracts `[startIso, endIso)` from outstanding gaps (e.g. `[10:00, 10:15) \ [10:00, 10:08) = [10:08, 10:15)`).
   *  - Deduplicates every `sourceEventId` so replaying the same interval twice counts each event once.
   *  - Never mutates prior export snapshots and triggers zero external provider actions.
   */
  applyPartialRecoveryReplay(params: {
    tenantId: string;
    connectorId: string;
    startIso: string;
    endIso: string;
    sourceEventIds: string[];
  }): PartialRecoveryReplayResult {
    const startMs = new Date(params.startIso).getTime();
    const endMs = new Date(params.endIso).getTime();
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
      throw new Error(
        `Invalid replay half-open interval [${params.startIso}, ${params.endIso})`,
      );
    }

    const key = this.keyFor(params.tenantId, params.connectorId);
    let seen = this.seenReplayEventIds.get(key);
    if (!seen) {
      seen = new Set<string>();
      this.seenReplayEventIds.set(key, seen);
    }

    let distinctEventsAccepted = 0;
    let duplicateEventsSuppressed = 0;
    for (const eventId of params.sourceEventIds) {
      if (seen.has(eventId)) {
        duplicateEventsSuppressed += 1;
        this.recordOutcome(params.tenantId, params.connectorId, 'DUPLICATE');
      } else {
        seen.add(eventId);
        distinctEventsAccepted += 1;
        this.recordOutcome(params.tenantId, params.connectorId, 'PROCESSED');
      }
    }

    const currentGaps = this.missingGaps.get(key) ?? [];
    const remaining: Array<{
      startMs: number;
      endMs: number;
      reason?: string;
    }> = [];
    for (const gap of currentGaps) {
      if (endMs <= gap.startMs || startMs >= gap.endMs) {
        // No overlap
        remaining.push(gap);
      } else {
        // Left remainder: [gap.startMs, startMs)
        if (startMs > gap.startMs) {
          remaining.push({
            startMs: gap.startMs,
            endMs: startMs,
            reason: gap.reason,
          });
        }
        // Right remainder: [endMs, gap.endMs)
        if (endMs < gap.endMs) {
          remaining.push({
            startMs: endMs,
            endMs: gap.endMs,
            reason: gap.reason,
          });
        }
      }
    }
    this.missingGaps.set(key, this.mergeIntervals(remaining));

    return {
      tenantId: params.tenantId,
      connectorId: params.connectorId,
      replayedInterval: {
        startIso: new Date(startMs).toISOString(),
        endIso: new Date(endMs).toISOString(),
      },
      distinctEventsAccepted,
      duplicateEventsSuppressed,
      remainingMissingIntervals: this.getMissingCoverageIntervals(
        params.tenantId,
        params.connectorId,
      ),
      externalActionsTriggered: 0,
      replayMode: true,
    };
  }

  /**
   * Create an immutable coverage export snapshot (Addendum 01 Scenario A).
   * Subsequent replays create new superseding snapshots and never alter prior exports.
   */
  createCoverageExportSnapshot(params: {
    exportId: string;
    tenantId: string;
    connectorId: string;
    connectorHealthyAtExport: boolean;
    exportedAtIso?: string;
    supersedesExportId?: string | null;
  }): CoverageExportSnapshot {
    if (this.immutableExports.has(params.exportId)) {
      throw new Error(
        `Coverage export '${params.exportId}' already exists and is immutable`,
      );
    }
    const excluded = this.getMissingCoverageIntervals(
      params.tenantId,
      params.connectorId,
    ).map((i) => Object.freeze({ ...i }));
    const snapshot: CoverageExportSnapshot = Object.freeze({
      exportId: params.exportId,
      tenantId: params.tenantId,
      connectorId: params.connectorId,
      exportedAtIso: params.exportedAtIso ?? new Date().toISOString(),
      connectorHealthyAtExport: params.connectorHealthyAtExport,
      excludedIntervals: Object.freeze(excluded) as unknown as HalfOpenInterval[],
      supersedesExportId: params.supersedesExportId ?? null,
    });
    this.immutableExports.set(params.exportId, snapshot);
    return snapshot;
  }

  getCoverageExportSnapshot(
    exportId: string,
  ): CoverageExportSnapshot | undefined {
    return this.immutableExports.get(exportId);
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
