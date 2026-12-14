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

/**
 * E03: Durable Telemetry Watermark Reconciliation.
 * Enforces `accepted = processed + quarantined + pending` at a defined watermark,
 * accounting for idempotency duplicates separately so silently lost events cannot pass.
 */
@Injectable()
export class TelemetryReconciliationService {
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
