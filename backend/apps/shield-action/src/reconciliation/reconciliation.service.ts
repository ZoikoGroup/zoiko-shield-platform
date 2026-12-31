import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export type ProviderObservationResult =
  | 'VERIFIED'
  | 'REVERSED'
  | 'STALE_OBSERVATION_IGNORED'
  | 'UNRESOLVED'
  | 'UNKNOWN';

export type ExposureReconciliationDirective =
  | 'CONFIRMED_CLOSED'
  | 'REOPEN_EXPOSURE_ONCE'
  | 'ALREADY_REOPENED_NOOP'
  | 'NONE_CANNOT_RECLOSE'
  | 'REQUEST_FRESH_OBSERVATION';

export interface ProviderObservationInput {
  tenantId: string;
  actionCommandId: string;
  actionReceiptId: string;
  exposureId: string;
  caseId?: string;
  expectedState: Record<string, unknown>;
  observedState: Record<string, unknown>;
  /** Monotonic provider revision number when supplied by the source. */
  observationRevision?: number | null;
  observedAt: string | Date;
  /** Number of provider mutation writes executed for this command (must remain 1). */
  providerWriteCallCount?: number;
}

export interface ProviderObservationOutcome {
  tenantId: string;
  actionCommandId: string;
  actionReceiptId: string;
  exposureId: string;
  result: ProviderObservationResult;
  exposureDirective: ExposureReconciliationDirective;
  originalReceiptPreserved: true;
  providerWriteCallCount: number;
  automaticRetryTriggered: false;
  reusedApprovalForbidden: true;
  requiresNewPolicyAndApproval: boolean;
  highestObservationRevision: number | null;
  latestObservedAtIso: string;
  observationHistoryCount: number;
}

interface CommandObservationTracker {
  tenantId: string;
  highestRevision: number | null;
  latestObservedAtMs: number;
  latestStateMatchesExpected: boolean;
  latestObservedStateCanonical: string;
  reopenedOnce: boolean;
  providerWriteCallCount: number;
  history: Array<{
    observationRevision: number | null;
    observedAtIso: string;
    matchesExpected: boolean;
    result: ProviderObservationResult;
  }>;
}

function canonicalizeJson(a: Record<string, unknown>): string {
  const norm = (v: unknown): unknown => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(norm);
    const obj = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(obj).sort()) {
      out[k] = norm(obj[k]);
    }
    return out;
  };
  return JSON.stringify(norm(a));
}

function canonicalEquals(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): boolean {
  return canonicalizeJson(a) === canonicalizeJson(b);
}

/**
 * Meaningful depth arrives once real execution exists later; for this pass
 * the mandatory invariant is enforced: an UNKNOWN outcome can never become
 * SUCCESS/VERIFIED by omission. A SIMULATED receipt's expected/observed
 * state always compares equal by construction (no live provider was
 * called), so this records VERIFIED for SIMULATED receipts and UNKNOWN for
 * anything else rather than assuming success.
 *
 * Addendum 01 Scenario B (G04-03 / G07-03 / G06-03):
 *  - Preserves original successful T0 action receipt immutably.
 *  - Tracks monotonic observation revisions (T1 confirm -> T2 reversal).
 *  - Reopens exposure ONCE upon reversal; late out-of-order T1 cannot re-close it.
 *  - Ambiguous source ordering transitions to UNRESOLVED and requests a fresh read.
 *  - Never triggers automatic retries or reuses prior approvals.
 */
@Injectable()
export class ReconciliationService {
  private readonly trackers = new Map<string, CommandObservationTracker>();

  constructor(private readonly prisma: PrismaService) {}

  async reconcile(
    actionCommandId: string,
    actionReceiptId: string,
  ): Promise<{ result: 'VERIFIED' | 'UNKNOWN' }> {
    const receipt = await this.prisma.actionReceipt.findUnique({
      where: { id: actionReceiptId },
    });
    const result = receipt?.status === 'SIMULATED' ? 'VERIFIED' : 'UNKNOWN';

    await this.prisma.actionReconciliation.create({
      data: {
        tenant_id: receipt?.tenant_id ?? '',
        action_command_id: actionCommandId,
        action_receipt_id: actionReceiptId,
        expected_state: receipt?.observed_state ?? '{}',
        observed_state: receipt?.observed_state ?? '{}',
        result,
      },
    });

    return { result };
  }

  /**
   * Record an independent provider state observation (T1, T2, late T1, or ambiguous read)
   * against an existing action receipt while keeping the original T0 receipt immutable.
   */
  async recordProviderObservation(
    input: ProviderObservationInput,
  ): Promise<ProviderObservationOutcome> {
    const key = `${input.tenantId}:${input.actionCommandId}`;
    const observedAtMs = new Date(input.observedAt).getTime();
    if (Number.isNaN(observedAtMs)) {
      throw new Error(`Invalid observedAt timestamp: ${String(input.observedAt)}`);
    }
    const observedAtIso = new Date(observedAtMs).toISOString();
    const observedStateCanonical = canonicalizeJson(input.observedState);
    const matchesExpected =
      canonicalizeJson(input.expectedState) === observedStateCanonical;
    const rev =
      input.observationRevision !== undefined ? input.observationRevision : null;

    let tracker = this.trackers.get(key);
    let result: ProviderObservationResult;
    let exposureDirective: ExposureReconciliationDirective;

    if (!tracker) {
      result = matchesExpected ? 'VERIFIED' : 'REVERSED';
      exposureDirective = matchesExpected
        ? 'CONFIRMED_CLOSED'
        : 'REOPEN_EXPOSURE_ONCE';
      tracker = {
        tenantId: input.tenantId,
        highestRevision: rev,
        latestObservedAtMs: observedAtMs,
        latestStateMatchesExpected: matchesExpected,
        latestObservedStateCanonical: observedStateCanonical,
        reopenedOnce: !matchesExpected,
        providerWriteCallCount: input.providerWriteCallCount ?? 1,
        history: [],
      };
      this.trackers.set(key, tracker);
    } else {
      const hasBothRevisions = rev !== null && tracker.highestRevision !== null;
      const missingOneRevision =
        (rev === null) !== (tracker.highestRevision === null);

      if (hasBothRevisions) {
        if ((rev as number) < (tracker.highestRevision as number)) {
          // Out-of-order stale observation (e.g. late T1 after T2)
          result = 'STALE_OBSERVATION_IGNORED';
          exposureDirective = 'NONE_CANNOT_RECLOSE';
        } else if (
          (rev as number) === (tracker.highestRevision as number) &&
          observedStateCanonical !== tracker.latestObservedStateCanonical
        ) {
          // Same revision reporting contradictory states -> ambiguous ordering
          result = 'UNRESOLVED';
          exposureDirective = 'REQUEST_FRESH_OBSERVATION';
        } else {
          // Strictly newer or idempotent same-state revision
          tracker.highestRevision = rev;
          tracker.latestObservedAtMs = Math.max(
            tracker.latestObservedAtMs,
            observedAtMs,
          );
          tracker.latestStateMatchesExpected = matchesExpected;
          tracker.latestObservedStateCanonical = observedStateCanonical;
          if (!matchesExpected) {
            result = 'REVERSED';
            if (tracker.reopenedOnce) {
              exposureDirective = 'ALREADY_REOPENED_NOOP';
            } else {
              tracker.reopenedOnce = true;
              exposureDirective = 'REOPEN_EXPOSURE_ONCE';
            }
          } else {
            result = 'VERIFIED';
            exposureDirective = 'CONFIRMED_CLOSED';
          }
        }
      } else if (
        missingOneRevision ||
        (observedAtMs === tracker.latestObservedAtMs &&
          observedStateCanonical !== tracker.latestObservedStateCanonical)
      ) {
        // Ambiguous source ordering -> never close or silently pick a winner
        result = 'UNRESOLVED';
        exposureDirective = 'REQUEST_FRESH_OBSERVATION';
      } else if (observedAtMs < tracker.latestObservedAtMs) {
        // Earlier timestamp than latest confirmed observation -> stale late read
        result = 'STALE_OBSERVATION_IGNORED';
        exposureDirective = 'NONE_CANNOT_RECLOSE';
      } else {
        tracker.latestObservedAtMs = observedAtMs;
        tracker.latestStateMatchesExpected = matchesExpected;
        tracker.latestObservedStateCanonical = observedStateCanonical;
        if (!matchesExpected) {
          result = 'REVERSED';
          if (tracker.reopenedOnce) {
            exposureDirective = 'ALREADY_REOPENED_NOOP';
          } else {
            tracker.reopenedOnce = true;
            exposureDirective = 'REOPEN_EXPOSURE_ONCE';
          }
        } else {
          result = 'VERIFIED';
          exposureDirective = 'CONFIRMED_CLOSED';
        }
      }
    }

    tracker.history.push({
      observationRevision: rev,
      observedAtIso,
      matchesExpected,
      result,
    });

    // Append immutable reconciliation audit row (never mutates original ActionReceipt)
    if (this.prisma?.actionReconciliation?.create) {
      await this.prisma.actionReconciliation.create({
        data: {
          tenant_id: input.tenantId,
          action_command_id: input.actionCommandId,
          action_receipt_id: input.actionReceiptId,
          expected_state: JSON.stringify(input.expectedState),
          observed_state: JSON.stringify(input.observedState),
          result,
        },
      });
    }

    return {
      tenantId: input.tenantId,
      actionCommandId: input.actionCommandId,
      actionReceiptId: input.actionReceiptId,
      exposureId: input.exposureId,
      result,
      exposureDirective,
      originalReceiptPreserved: true,
      providerWriteCallCount: tracker.providerWriteCallCount,
      automaticRetryTriggered: false,
      reusedApprovalForbidden: true,
      requiresNewPolicyAndApproval:
        result === 'REVERSED' ||
        result === 'UNRESOLVED' ||
        tracker.reopenedOnce,
      highestObservationRevision: tracker.highestRevision,
      latestObservedAtIso: new Date(tracker.latestObservedAtMs).toISOString(),
      observationHistoryCount: tracker.history.length,
    };
  }

  getObservationHistory(tenantId: string, actionCommandId: string) {
    const tracker = this.trackers.get(`${tenantId}:${actionCommandId}`);
    return tracker ? [...tracker.history] : [];
  }
}
