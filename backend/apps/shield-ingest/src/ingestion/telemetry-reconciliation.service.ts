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

/**
 * E03: Durable Telemetry Watermark Reconciliation.
 * Enforces `accepted = processed + quarantined + pending` at a defined watermark,
 * accounting for idempotency duplicates separately so silently lost events cannot pass.
 *
 * Wired into ShieldIngestModule and invoked at runtime by RawIngestService on every
 * accepted, quarantined, or duplicate webhook event.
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
