import { Injectable, NotFoundException } from '@nestjs/common';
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
}

export interface ProviderObservationOutcome {
  tenantId: string;
  actionCommandId: string;
  actionReceiptId: string;
  exposureId: string;
  result: ProviderObservationResult;
  exposureDirective: ExposureReconciliationDirective;
  originalReceiptPreserved: true;
  /**
   * Provider writes recorded for this command, counted from its persisted
   * ActionReceipt rows when the observation is judged. Never taken from the
   * caller.
   */
  providerWriteCallCount: number;
  /** True when exactly one provider write is on record for the command. */
  singleProviderWriteHeld: boolean;
  automaticRetryTriggered: false;
  reusedApprovalForbidden: true;
  requiresNewPolicyAndApproval: boolean;
  highestObservationRevision: number | null;
  latestObservedAtIso: string;
  observationHistoryCount: number;
}

export interface ProviderObservationHistoryEntry {
  observationRevision: number | null;
  observedAtIso: string;
  matchesExpected: boolean;
  result: ProviderObservationResult;
}

/** The ordering state held in action.ActionObservationTracker. */
interface CommandObservationTracker {
  highestRevision: number | null;
  latestObservedAtMs: number;
  latestStateMatchesExpected: boolean;
  latestObservedStateCanonical: string | null;
  reopenedOnce: boolean;
  providerWriteCallCount: number;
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
 *  - Measures provider writes instead of accepting a caller's count: every
 *    provider dispatch persists exactly one ActionReceipt in the same
 *    transaction as its command (SimulationService), so the command's receipt
 *    count is its write count. A live execution path must keep that rule for
 *    the count to stay meaningful.
 */
@Injectable()
export class ReconciliationService {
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
   *
   * The ordering state is read and written under a per-command advisory lock
   * in one transaction, together with the observation's audit row, so a late
   * observation is judged against every earlier one even after a restart or
   * when another replica recorded them.
   */
  async recordProviderObservation(
    input: ProviderObservationInput,
  ): Promise<ProviderObservationOutcome> {
    const observedAtMs = new Date(input.observedAt).getTime();
    if (Number.isNaN(observedAtMs)) {
      throw new Error(
        `Invalid observedAt timestamp: ${String(input.observedAt)}`,
      );
    }
    const observedStateCanonical = canonicalizeJson(input.observedState);
    const matchesExpected =
      canonicalizeJson(input.expectedState) === observedStateCanonical;
    const rev =
      input.observationRevision !== undefined
        ? input.observationRevision
        : null;

    return this.prisma.$transaction(async (tx) => {
      const lockKey = `action-observation:${input.tenantId}:${input.actionCommandId}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey})::bigint)`;

      const trackerWhere = {
        tenant_id_action_command_id: {
          tenant_id: input.tenantId,
          action_command_id: input.actionCommandId,
        },
      };
      // The observation must refer to a receipt this tenant's command owns;
      // otherwise its audit row would attach to someone else's action.
      const receipt = await tx.actionReceipt.findFirst({
        where: {
          id: input.actionReceiptId,
          tenant_id: input.tenantId,
          action_command_id: input.actionCommandId,
        },
        select: { id: true },
      });
      if (!receipt) {
        throw new NotFoundException(
          `Action receipt ${input.actionReceiptId} is not a receipt of command ${input.actionCommandId} for this tenant`,
        );
      }
      const providerWriteCallCount = await tx.actionReceipt.count({
        where: {
          tenant_id: input.tenantId,
          action_command_id: input.actionCommandId,
        },
      });

      const row = await tx.actionObservationTracker.findUnique({
        where: trackerWhere,
      });
      let latestObservedStateCanonical: string | null = null;
      if (row && typeof tx.actionReconciliation?.findFirst === 'function') {
        const latestRow = await tx.actionReconciliation.findFirst({
          where: {
            tenant_id: input.tenantId,
            action_command_id: input.actionCommandId,
            ...(row.highest_revision !== null
              ? { observation_revision: row.highest_revision }
              : { observed_at: row.latest_observed_at }),
            result: { in: ['VERIFIED', 'REVERSED'] },
          },
          orderBy: { observation_seq: 'desc' },
        });
        if (latestRow?.observed_state) {
          try {
            const parsed = JSON.parse(latestRow.observed_state) as Record<
              string,
              unknown
            >;
            latestObservedStateCanonical = canonicalizeJson(parsed);
          } catch {
            latestObservedStateCanonical = null;
          }
        }
      }
      const prior: CommandObservationTracker | null = row
        ? {
            highestRevision: row.highest_revision,
            latestObservedAtMs: row.latest_observed_at.getTime(),
            latestStateMatchesExpected: row.latest_state_matches_expected,
            latestObservedStateCanonical,
            reopenedOnce: row.reopened_once,
            providerWriteCallCount: row.provider_write_call_count,
          }
        : null;

      const { result, exposureDirective, tracker } = this.judgeObservation(
        prior,
        rev,
        observedAtMs,
        matchesExpected,
        observedStateCanonical,
        providerWriteCallCount,
      );
      const observationSeq = (row?.observation_count ?? 0) + 1;

      const trackerData = {
        highest_revision: tracker.highestRevision,
        latest_observed_at: new Date(tracker.latestObservedAtMs),
        latest_state_matches_expected: tracker.latestStateMatchesExpected,
        reopened_once: tracker.reopenedOnce,
        provider_write_call_count: tracker.providerWriteCallCount,
        observation_count: observationSeq,
      };
      if (row) {
        await tx.actionObservationTracker.update({
          where: trackerWhere,
          data: trackerData,
        });
      } else {
        await tx.actionObservationTracker.create({
          data: {
            tenant_id: input.tenantId,
            action_command_id: input.actionCommandId,
            ...trackerData,
          },
        });
      }

      // Append immutable reconciliation audit row (never mutates original ActionReceipt)
      await tx.actionReconciliation.create({
        data: {
          tenant_id: input.tenantId,
          action_command_id: input.actionCommandId,
          action_receipt_id: input.actionReceiptId,
          expected_state: JSON.stringify(input.expectedState),
          observed_state: JSON.stringify(input.observedState),
          result,
          observation_seq: observationSeq,
          observation_revision: rev,
          observed_at: new Date(observedAtMs),
          matches_expected: matchesExpected,
        },
      });

      return {
        tenantId: input.tenantId,
        actionCommandId: input.actionCommandId,
        actionReceiptId: input.actionReceiptId,
        exposureId: input.exposureId,
        result,
        exposureDirective,
        originalReceiptPreserved: true as const,
        providerWriteCallCount: tracker.providerWriteCallCount,
        singleProviderWriteHeld: tracker.providerWriteCallCount === 1,
        automaticRetryTriggered: false as const,
        reusedApprovalForbidden: true as const,
        requiresNewPolicyAndApproval:
          result === 'REVERSED' ||
          result === 'UNRESOLVED' ||
          tracker.reopenedOnce,
        highestObservationRevision: tracker.highestRevision,
        latestObservedAtIso: new Date(tracker.latestObservedAtMs).toISOString(),
        observationHistoryCount: observationSeq,
      };
    });
  }

  /**
   * Decide what one observation means given the command's prior ordering
   * state, and return the next state. Pure: the caller persists it.
   */
  private judgeObservation(
    prior: CommandObservationTracker | null,
    rev: number | null,
    observedAtMs: number,
    matchesExpected: boolean,
    observedStateCanonical: string,
    providerWriteCallCount: number,
  ): {
    result: ProviderObservationResult;
    exposureDirective: ExposureReconciliationDirective;
    tracker: CommandObservationTracker;
  } {
    if (!prior) {
      return {
        result: matchesExpected ? 'VERIFIED' : 'REVERSED',
        exposureDirective: matchesExpected
          ? 'CONFIRMED_CLOSED'
          : 'REOPEN_EXPOSURE_ONCE',
        tracker: {
          highestRevision: rev,
          latestObservedAtMs: observedAtMs,
          latestStateMatchesExpected: matchesExpected,
          latestObservedStateCanonical: observedStateCanonical,
          reopenedOnce: !matchesExpected,
          providerWriteCallCount,
        },
      };
    }

    // The write count is re-measured on every observation, so a retry that
    // wrote again after an earlier observation is visible here.
    const tracker = { ...prior, providerWriteCallCount };
    const accept = (): {
      result: ProviderObservationResult;
      exposureDirective: ExposureReconciliationDirective;
    } => {
      tracker.latestStateMatchesExpected = matchesExpected;
      tracker.latestObservedStateCanonical = observedStateCanonical;
      if (matchesExpected) {
        return { result: 'VERIFIED', exposureDirective: 'CONFIRMED_CLOSED' };
      }
      if (tracker.reopenedOnce) {
        return {
          result: 'REVERSED',
          exposureDirective: 'ALREADY_REOPENED_NOOP',
        };
      }
      tracker.reopenedOnce = true;
      return { result: 'REVERSED', exposureDirective: 'REOPEN_EXPOSURE_ONCE' };
    };

    const hasBothRevisions = rev !== null && tracker.highestRevision !== null;
    const missingOneRevision =
      (rev === null) !== (tracker.highestRevision === null);

    if (hasBothRevisions) {
      if ((rev as number) < (tracker.highestRevision as number)) {
        // Out-of-order stale observation (e.g. late T1 after T2)
        return {
          result: 'STALE_OBSERVATION_IGNORED',
          exposureDirective: 'NONE_CANNOT_RECLOSE',
          tracker,
        };
      }
      if (
        rev === tracker.highestRevision &&
        (matchesExpected !== tracker.latestStateMatchesExpected ||
          (tracker.latestObservedStateCanonical !== null &&
            observedStateCanonical !== tracker.latestObservedStateCanonical))
      ) {
        // Same revision reporting contradictory states -> ambiguous ordering
        return {
          result: 'UNRESOLVED',
          exposureDirective: 'REQUEST_FRESH_OBSERVATION',
          tracker,
        };
      }
      // Strictly newer or idempotent same-state revision
      tracker.highestRevision = rev;
      tracker.latestObservedAtMs = Math.max(
        tracker.latestObservedAtMs,
        observedAtMs,
      );
      return { ...accept(), tracker };
    }

    if (
      missingOneRevision ||
      (observedAtMs === tracker.latestObservedAtMs &&
        (matchesExpected !== tracker.latestStateMatchesExpected ||
          (tracker.latestObservedStateCanonical !== null &&
            observedStateCanonical !== tracker.latestObservedStateCanonical)))
    ) {
      // Ambiguous source ordering -> never close or silently pick a winner
      return {
        result: 'UNRESOLVED',
        exposureDirective: 'REQUEST_FRESH_OBSERVATION',
        tracker,
      };
    }
    if (observedAtMs < tracker.latestObservedAtMs) {
      // Earlier timestamp than latest confirmed observation -> stale late read
      return {
        result: 'STALE_OBSERVATION_IGNORED',
        exposureDirective: 'NONE_CANNOT_RECLOSE',
        tracker,
      };
    }
    tracker.latestObservedAtMs = observedAtMs;
    return { ...accept(), tracker };
  }

  async getObservationHistory(
    tenantId: string,
    actionCommandId: string,
  ): Promise<ProviderObservationHistoryEntry[]> {
    const rows = await this.prisma.actionReconciliation.findMany({
      where: {
        tenant_id: tenantId,
        action_command_id: actionCommandId,
        observation_seq: { not: null },
      },
      orderBy: { observation_seq: 'asc' },
    });
    return rows.map((r) => ({
      observationRevision: r.observation_revision,
      observedAtIso: (r.observed_at as Date).toISOString(),
      matchesExpected: r.matches_expected === true,
      result: r.result as ProviderObservationResult,
    }));
  }
}
