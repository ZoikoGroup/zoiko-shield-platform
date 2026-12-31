import { Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import {
  computeCanonicalPayloadHash,
  ConflictingRevisionPayloadError,
} from '../../../../../libs/contracts/src/revision-envelope';
import { PrismaService } from '../../prisma/prisma.service';

export interface SlaWindowMetric {
  tenantId: string;
  billingPeriodMonth: string; // e.g. "2026-08"
  measuredUptimePercent: number; // e.g. 99.85
  p1IncidentCount: number;
  averageP1MttrMinutes: number; // e.g. 24
  monthlyContractValueUsd: number; // e.g. 50000
  sensorTimestamp?: string | Date;
  isSensorStale?: boolean;
}

export interface SlaCreditSettlementResult {
  settlementId: string;
  tenantId: string;
  billingPeriodMonth: string;
  isBreached: boolean;
  breachReasons: string[];
  creditPercentage: number; // 0 to 50%
  creditAmountUsd: number;
  invoiceAdjustmentStatus:
    | 'NO_CREDIT_DUE'
    | 'CANDIDATE_CREDIT_EVENT_LOGGED'
    | 'STALE_SENSOR_HELD_FOR_REVIEW';
  requiresPolicyAuthorityApproval: boolean;
  autoNettingForbidden: boolean;
  settlementDigest: string;
  settledAt: string;
}

export interface OutageIntervalInput {
  serviceId: string;
  startIso: string;
  endIso: string;
  excluded?: boolean;
}

export interface SlaCreditBandRule {
  /** Strictly-less-than unrounded availability threshold (e.g. 99.9). */
  belowPercent: number;
  creditPercent: number;
}

export interface CrossMonthOutageAssessmentInput {
  tenantId: string;
  contractId: string;
  sourceRevision: string;
  monthlyFeeUsd: number;
  availabilityThresholdPercent: number;
  creditBands: SlaCreditBandRule[];
  outages: OutageIntervalInput[];
  /** When true (default), multiple failed services on the same monthly fee do not stack credits. */
  nonStackingOnSameFee?: boolean;
  /** Number of breached months already recorded in the rolling 6-month window prior to this revision. */
  priorRollingSixMonthMisses?: number;
  originalInvoiceId?: string;
}

export interface MonthlyOutageAssessmentRow {
  periodMonth: string; // YYYY-MM (UTC)
  totalMonthMinutes: number;
  outageMinutes: number;
  /** Exact unrounded availability percentage ((total - outage) / total * 100). */
  unroundedAvailabilityPercent: number;
  breached: boolean;
  approvedCreditPercent: number;
  approvedCreditUsd: number;
  priorPostedCreditUsd: number;
  deltaAdjustmentUsd: number;
  idempotentReplayNoop: boolean;
  creditNoteLinkedToInvoiceId: string | null;
  originalInvoiceMutated: false;
  nonStackingApplied: boolean;
  failedServicesCount: number;
}

export interface CrossMonthOutageSettlementReport {
  tenantId: string;
  contractId: string;
  sourceRevision: string;
  months: MonthlyOutageAssessmentRow[];
  rollingSixMonthFailureCount: number;
  contractReviewTriggered: boolean;
  autoSubscriptionCancelForbidden: true;
  totalDeltaAdjustmentUsd: number;
}

@Injectable()
export class AutomatedSlaCreditSettlementService {
  private readonly logger = new Logger(
    AutomatedSlaCreditSettlementService.name,
  );
  /**
   * Tracks canonical monthly outcome hashes per revision key within this process
   * so conflicting payloads that share the same credit band dollar amount under
   * an already-applied sourceRevision are also rejected. Durable credit amounts
   * are additionally checked against sla.SlaCreditRevision in PostgreSQL.
   */
  private readonly appliedRevisionHashes = new Map<string, string>();

  /**
   * Posted credit per contract month lives in sla.SlaCreditPosting and each
   * applied revision in sla.SlaCreditRevision, so delta settlement and replay
   * idempotency survive restarts and hold across replicas.
   */
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Evaluates SLA commitments and emits a candidate credit event.
   *
   * Per Master Commercial Estate v2.0 Section 11 and P0-20:
   * - Credits are a contract remedy, not an admission of guaranteed security outcomes.
   * - An SLA breach generates a candidate credit event; issuance requires independent
   *   service validation and policy authority.
   * - Stale SLA sensors CANNOT issue automatic credits (P0-20).
   * - Auto-netting against open invoices without approved credit note and tax treatment is forbidden.
   */
  evaluateAndSettleSlaCredits(
    metric: SlaWindowMetric,
  ): SlaCreditSettlementResult {
    const breachReasons: string[] = [];
    let creditPercentage = 0;

    // Check P0-20: Stale SLA sensor protection
    const isStale =
      metric.isSensorStale ||
      (metric.sensorTimestamp &&
        Date.now() - new Date(metric.sensorTimestamp).getTime() >
          24 * 60 * 60 * 1000);

    // 1. Availability SLA Evaluation (Target: 99.99%)
    if (metric.measuredUptimePercent < 95.0) {
      creditPercentage = Math.max(creditPercentage, 50);
      breachReasons.push(
        `Major Availability Outage: Measured uptime ${metric.measuredUptimePercent}% (< 95.0%) -> 50% Credit Candidate`,
      );
    } else if (metric.measuredUptimePercent < 99.0) {
      creditPercentage = Math.max(creditPercentage, 25);
      breachReasons.push(
        `Availability Degradation: Measured uptime ${metric.measuredUptimePercent}% (< 99.0%) -> 25% Credit Candidate`,
      );
    } else if (metric.measuredUptimePercent < 99.99) {
      creditPercentage = Math.max(creditPercentage, 10);
      breachReasons.push(
        `Availability Target Missed: Measured uptime ${metric.measuredUptimePercent}% (< 99.99%) -> 10% Credit Candidate`,
      );
    }

    // 2. Incident MTTR SLA Evaluation (Target: 15 minutes for P1 incidents)
    if (metric.p1IncidentCount > 0 && metric.averageP1MttrMinutes > 60) {
      creditPercentage = Math.max(creditPercentage, 30);
      breachReasons.push(
        `P1 MTTR Severe Breach: Avg response time was ${metric.averageP1MttrMinutes}m (Target: 15m) -> 30% Credit Candidate`,
      );
    } else if (metric.p1IncidentCount > 0 && metric.averageP1MttrMinutes > 15) {
      creditPercentage = Math.max(creditPercentage, 15);
      breachReasons.push(
        `P1 MTTR Target Missed: Avg response time was ${metric.averageP1MttrMinutes}m (Target: 15m) -> 15% Credit Candidate`,
      );
    }

    const isBreached = creditPercentage > 0;
    const creditAmountUsd =
      (metric.monthlyContractValueUsd * creditPercentage) / 100;
    const settlementId = `sla-cand-${crypto.randomUUID()}`;

    let invoiceAdjustmentStatus:
      | 'NO_CREDIT_DUE'
      | 'CANDIDATE_CREDIT_EVENT_LOGGED'
      | 'STALE_SENSOR_HELD_FOR_REVIEW';

    if (!isBreached) {
      invoiceAdjustmentStatus = 'NO_CREDIT_DUE';
    } else if (isStale) {
      invoiceAdjustmentStatus = 'STALE_SENSOR_HELD_FOR_REVIEW';
      breachReasons.push(
        'P0-20 ENFORCED: Stale SLA sensor cannot issue automatic credits. Held for manual SRE/Finance review.',
      );
    } else {
      invoiceAdjustmentStatus = 'CANDIDATE_CREDIT_EVENT_LOGGED';
    }

    const settlementDigest = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          settlementId,
          metric,
          creditPercentage,
          creditAmountUsd,
          invoiceAdjustmentStatus,
        }),
      )
      .digest('hex');

    if (isBreached) {
      this.logger.warn(
        `🚨 [SLA CANDIDATE CREDIT LOGGED] Tenant ${metric.tenantId} candidate credit: $${creditAmountUsd} (${creditPercentage}% of $${metric.monthlyContractValueUsd}) - Status: ${invoiceAdjustmentStatus}`,
      );
    } else {
      this.logger.log(
        `✔ [SLA COMPLIANT] Tenant ${metric.tenantId} met all 99.99% availability and MTTR commitments`,
      );
    }

    return {
      settlementId,
      tenantId: metric.tenantId,
      billingPeriodMonth: metric.billingPeriodMonth,
      isBreached,
      breachReasons,
      creditPercentage,
      creditAmountUsd,
      invoiceAdjustmentStatus,
      requiresPolicyAuthorityApproval: isBreached,
      autoNettingForbidden: true,
      settlementDigest,
      settledAt: new Date().toISOString(),
    };
  }

  private unionIntervals(
    intervals: Array<{ startMs: number; endMs: number }>,
  ): Array<{ startMs: number; endMs: number }> {
    const valid = intervals
      .filter((i) => i.endMs > i.startMs)
      .sort((a, b) => a.startMs - b.startMs);
    if (valid.length === 0) return [];
    const merged = [{ ...valid[0] }];
    for (let idx = 1; idx < valid.length; idx++) {
      const cur = valid[idx];
      const prev = merged[merged.length - 1];
      if (cur.startMs <= prev.endMs) {
        prev.endMs = Math.max(prev.endMs, cur.endMs);
      } else {
        merged.push({ ...cur });
      }
    }
    return merged;
  }

  private splitByUtcMonth(
    intervals: Array<{ startMs: number; endMs: number }>,
  ): Map<string, number> {
    const minutesByMonth = new Map<string, number>();
    for (const iv of intervals) {
      let cursor = iv.startMs;
      while (cursor < iv.endMs) {
        const d = new Date(cursor);
        const year = d.getUTCFullYear();
        const month = d.getUTCMonth();
        const nextMonthStart = Date.UTC(year, month + 1, 1, 0, 0, 0, 0);
        const sliceEnd = Math.min(iv.endMs, nextMonthStart);
        const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`;
        const sliceMinutes = (sliceEnd - cursor) / 60_000;
        minutesByMonth.set(
          monthKey,
          (minutesByMonth.get(monthKey) ?? 0) + sliceMinutes,
        );
        cursor = sliceEnd;
      }
    }
    return minutesByMonth;
  }

  private utcMonthTotalMinutes(periodMonth: string): number {
    const [yearStr, monthStr] = periodMonth.split('-');
    const year = Number(yearStr);
    const monthIndex = Number(monthStr) - 1;
    const start = Date.UTC(year, monthIndex, 1, 0, 0, 0, 0);
    const end = Date.UTC(year, monthIndex + 1, 1, 0, 0, 0, 0);
    return (end - start) / 60_000;
  }

  private evaluateBandCreditPercent(
    unroundedAvailability: number,
    threshold: number,
    bands: SlaCreditBandRule[],
  ): number {
    if (unroundedAvailability >= threshold) return 0;
    let best = 0;
    for (const band of bands) {
      if (unroundedAvailability < band.belowPercent) {
        best = Math.max(best, band.creditPercent);
      }
    }
    return best;
  }

  /**
   * Addendum 01 Scenario E (G12-02 / G05-03 / G08-03):
   *  1. Unions overlapping outage intervals BEFORE splitting at UTC month boundaries.
   *  2. Compares UNROUNDED availability against contract thresholds.
   *  3. Enforces non-stacking across multiple failed services on the same monthly fee.
   *  4. Recalculates rolling 6-month failure count -> triggers contract review on 3rd miss,
   *     never auto-cancelling a subscription.
   *  5. Applies only the approved delta against prior posting; replaying the same
   *     sourceRevision twice yields ONE adjustment (idempotent), preserving the
   *     original invoice immutably and linking the credit note.
   */
  async assessCrossMonthOutagesAndSettleDelta(
    input: CrossMonthOutageAssessmentInput,
  ): Promise<CrossMonthOutageSettlementReport> {
    const nonStacking = input.nonStackingOnSameFee ?? true;
    const activeOutages = input.outages.filter((o) => !o.excluded);

    // Group intervals by serviceId, union per service first, then split by UTC month
    const byService = new Map<
      string,
      Array<{ startMs: number; endMs: number }>
    >();
    for (const o of activeOutages) {
      const startMs = new Date(o.startIso).getTime();
      const endMs = new Date(o.endIso).getTime();
      if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
        continue;
      }
      const list = byService.get(o.serviceId) ?? [];
      list.push({ startMs, endMs });
      byService.set(o.serviceId, list);
    }

    const perServiceByMonth = new Map<string, Map<string, number>>();
    const allMonths = new Set<string>();
    for (const [serviceId, rawIntervals] of byService.entries()) {
      const merged = this.unionIntervals(rawIntervals);
      const monthMap = this.splitByUtcMonth(merged);
      perServiceByMonth.set(serviceId, monthMap);
      for (const m of monthMap.keys()) allMonths.add(m);
    }

    const sortedMonths = [...allMonths].sort();
    const assessed = sortedMonths.map((periodMonth) => {
      const totalMonthMinutes = this.utcMonthTotalMinutes(periodMonth);
      let maxOutageMinutes = 0;
      let highestBandPercent = 0;
      let stackedBandPercent = 0;
      let failedServicesCount = 0;

      for (const monthMap of perServiceByMonth.values()) {
        const svcOutageMinutes = monthMap.get(periodMonth) ?? 0;
        if (svcOutageMinutes > maxOutageMinutes) {
          maxOutageMinutes = svcOutageMinutes;
        }
        const svcAvail =
          ((totalMonthMinutes - svcOutageMinutes) / totalMonthMinutes) * 100;
        const svcCreditPct = this.evaluateBandCreditPercent(
          svcAvail,
          input.availabilityThresholdPercent,
          input.creditBands,
        );
        if (svcCreditPct > 0) {
          failedServicesCount += 1;
          highestBandPercent = Math.max(highestBandPercent, svcCreditPct);
          stackedBandPercent += svcCreditPct;
        }
      }

      const approvedCreditPercent = nonStacking
        ? highestBandPercent
        : Math.min(100, stackedBandPercent);
      const approvedCreditUsd = Number(
        ((input.monthlyFeeUsd * approvedCreditPercent) / 100).toFixed(2),
      );
      const revisionOutcomeHash = computeCanonicalPayloadHash({
        outageMinutes: maxOutageMinutes,
        approvedCreditPercent,
        approvedCreditUsd,
        failedServicesCount,
      });
      return {
        periodMonth,
        totalMonthMinutes,
        maxOutageMinutes,
        unroundedAvailabilityPercent:
          ((totalMonthMinutes - maxOutageMinutes) / totalMonthMinutes) * 100,
        approvedCreditPercent,
        approvedCreditUsd,
        failedServicesCount,
        revisionOutcomeHash,
      };
    });

    // Settle every month in one transaction. Each contract month is locked
    // (in sorted order, so two settlements cannot deadlock) before its prior
    // posting is read, so concurrent replays of one revision settle once.
    const settlements = await this.prisma.$transaction(async (tx) => {
      const out: Array<{
        priorPostedCreditUsd: number;
        deltaAdjustmentUsd: number;
        idempotentReplayNoop: boolean;
      }> = [];
      for (const month of assessed) {
        const lockKey = `sla-credit:${input.tenantId}:${input.contractId}:${month.periodMonth}`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey})::bigint)`;

        const monthWhere = {
          tenant_id: input.tenantId,
          contract_id: input.contractId,
          period_month: month.periodMonth,
        };
        const posting = await tx.slaCreditPosting.findUnique({
          where: { tenant_id_contract_id_period_month: monthWhere },
        });
        const priorPostedCreditUsd = posting
          ? Number(posting.posted_credit_usd)
          : 0;

        const monthKey = `${input.tenantId}::${input.contractId}::${month.periodMonth}`;
        const revKey = `${monthKey}::${input.sourceRevision}`;
        const applied = await tx.slaCreditRevision.findUnique({
          where: {
            tenant_id_contract_id_period_month_source_revision: {
              ...monthWhere,
              source_revision: input.sourceRevision,
            },
          },
        });
        if (applied) {
          const priorHash = this.appliedRevisionHashes.get(revKey);
          if (
            Number(applied.approved_credit_usd) !== month.approvedCreditUsd ||
            (priorHash !== undefined && priorHash !== month.revisionOutcomeHash)
          ) {
            throw new ConflictingRevisionPayloadError(
              monthKey,
              input.sourceRevision,
            );
          }
          out.push({
            priorPostedCreditUsd,
            deltaAdjustmentUsd: 0,
            idempotentReplayNoop: true,
          });
          continue;
        }

        const deltaAdjustmentUsd = Number(
          (month.approvedCreditUsd - priorPostedCreditUsd).toFixed(2),
        );
        await tx.slaCreditRevision.create({
          data: {
            ...monthWhere,
            source_revision: input.sourceRevision,
            approved_credit_usd: month.approvedCreditUsd,
            prior_posted_credit_usd: priorPostedCreditUsd,
            delta_adjustment_usd: deltaAdjustmentUsd,
            original_invoice_id: input.originalInvoiceId ?? null,
          },
        });
        if (deltaAdjustmentUsd !== 0) {
          await tx.slaCreditPosting.upsert({
            where: { tenant_id_contract_id_period_month: monthWhere },
            create: {
              ...monthWhere,
              posted_credit_usd: month.approvedCreditUsd,
              last_source_revision: input.sourceRevision,
              credit_note_invoice_id: input.originalInvoiceId ?? null,
            },
            update: {
              posted_credit_usd: month.approvedCreditUsd,
              last_source_revision: input.sourceRevision,
              credit_note_invoice_id: input.originalInvoiceId ?? null,
            },
          });
        }
        out.push({
          priorPostedCreditUsd,
          deltaAdjustmentUsd,
          idempotentReplayNoop: false,
        });
      }
      return out;
    });

    for (let idx = 0; idx < assessed.length; idx++) {
      if (!settlements[idx].idempotentReplayNoop) {
        const revKey = `${input.tenantId}::${input.contractId}::${assessed[idx].periodMonth}::${input.sourceRevision}`;
        this.appliedRevisionHashes.set(
          revKey,
          assessed[idx].revisionOutcomeHash,
        );
      }
    }

    const months: MonthlyOutageAssessmentRow[] = [];
    let breachedMonthsInRevision = 0;
    let totalDeltaAdjustmentUsd = 0;
    assessed.forEach((month, idx) => {
      const settled = settlements[idx];
      const breached = month.approvedCreditPercent > 0;
      if (breached) breachedMonthsInRevision += 1;
      totalDeltaAdjustmentUsd = Number(
        (totalDeltaAdjustmentUsd + settled.deltaAdjustmentUsd).toFixed(2),
      );
      months.push({
        periodMonth: month.periodMonth,
        totalMonthMinutes: month.totalMonthMinutes,
        outageMinutes: month.maxOutageMinutes,
        unroundedAvailabilityPercent: month.unroundedAvailabilityPercent,
        breached,
        approvedCreditPercent: month.approvedCreditPercent,
        approvedCreditUsd: month.approvedCreditUsd,
        priorPostedCreditUsd: settled.priorPostedCreditUsd,
        deltaAdjustmentUsd: settled.deltaAdjustmentUsd,
        idempotentReplayNoop: settled.idempotentReplayNoop,
        creditNoteLinkedToInvoiceId:
          settled.deltaAdjustmentUsd !== 0
            ? (input.originalInvoiceId ?? null)
            : null,
        originalInvoiceMutated: false,
        nonStackingApplied: nonStacking && month.failedServicesCount > 1,
        failedServicesCount: month.failedServicesCount,
      });
    });

    const rollingSixMonthFailureCount =
      (input.priorRollingSixMonthMisses ?? 0) + breachedMonthsInRevision;

    return {
      tenantId: input.tenantId,
      contractId: input.contractId,
      sourceRevision: input.sourceRevision,
      months,
      rollingSixMonthFailureCount,
      contractReviewTriggered: rollingSixMonthFailureCount >= 3,
      autoSubscriptionCancelForbidden: true,
      totalDeltaAdjustmentUsd,
    };
  }
}
