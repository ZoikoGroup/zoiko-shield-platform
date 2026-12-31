import { AutomatedSlaCreditSettlementService } from './automated-sla-credit-settlement.service';
import { ConflictingRevisionPayloadError } from '../../../../../libs/contracts/src/revision-envelope';

describe('Addendum 01 Scenario E — Cross-month UTC outage correction & idempotent SLA delta (G12-02 / G05-03 / G08-03)', () => {
  const baseBands = [{ belowPercent: 99.9, creditPercent: 5 }];

  it('reproduces April 30 23:30 -> May 1 00:20 ($0/$0), late extension to 23:10 ($500 April delta, $0 May), idempotent replay, 3rd miss contract review (no auto-cancel), and non-stacking on 2nd service', () => {
    const svc = new AutomatedSlaCreditSettlementService();

    // First assessment: April 30 23:30 UTC -> May 1 00:20 UTC (30m April, 20m May)
    const rev1 = svc.assessCrossMonthOutagesAndSettleDelta({
      tenantId: 'tenant-a',
      contractId: 'ctr-1',
      sourceRevision: 'outage-rev-1',
      monthlyFeeUsd: 10000,
      availabilityThresholdPercent: 99.9,
      creditBands: baseBands,
      outages: [
        {
          serviceId: 'svc-core',
          startIso: '2026-04-30T23:30:00.000Z',
          endIso: '2026-05-01T00:20:00.000Z',
        },
      ],
      priorRollingSixMonthMisses: 2,
      originalInvoiceId: 'inv-2026-04',
    });

    const april1 = rev1.months.find((m) => m.periodMonth === '2026-04')!;
    const may1 = rev1.months.find((m) => m.periodMonth === '2026-05')!;
    expect(april1.totalMonthMinutes).toBe(43200);
    expect(april1.outageMinutes).toBe(30);
    expect(april1.unroundedAvailabilityPercent).toBeCloseTo(99.9305556, 5);
    expect(april1.breached).toBe(false);
    expect(april1.approvedCreditUsd).toBe(0);
    expect(april1.deltaAdjustmentUsd).toBe(0);

    expect(may1.totalMonthMinutes).toBe(44640);
    expect(may1.outageMinutes).toBe(20);
    expect(may1.unroundedAvailabilityPercent).toBeCloseTo(99.9551971, 5);
    expect(may1.breached).toBe(false);
    expect(may1.approvedCreditUsd).toBe(0);
    expect(rev1.contractReviewTriggered).toBe(false);

    // Late report extends start to 23:10 UTC (overlapping interval unioned BEFORE UTC month split -> 50m April, 20m May)
    const rev2 = svc.assessCrossMonthOutagesAndSettleDelta({
      tenantId: 'tenant-a',
      contractId: 'ctr-1',
      sourceRevision: 'outage-rev-2',
      monthlyFeeUsd: 10000,
      availabilityThresholdPercent: 99.9,
      creditBands: baseBands,
      outages: [
        {
          serviceId: 'svc-core',
          startIso: '2026-04-30T23:10:00.000Z',
          endIso: '2026-04-30T23:45:00.000Z',
        },
        {
          serviceId: 'svc-core',
          startIso: '2026-04-30T23:30:00.000Z',
          endIso: '2026-05-01T00:20:00.000Z',
        },
      ],
      priorRollingSixMonthMisses: 2,
      originalInvoiceId: 'inv-2026-04',
    });

    const april2 = rev2.months.find((m) => m.periodMonth === '2026-04')!;
    const may2 = rev2.months.find((m) => m.periodMonth === '2026-05')!;
    expect(april2.outageMinutes).toBe(50);
    // Unrounded 43150 / 43200 = 99.884259... < 99.9 -> USD 500 delta credit
    expect(april2.unroundedAvailabilityPercent).toBeCloseTo(99.8842593, 5);
    expect(april2.breached).toBe(true);
    expect(april2.approvedCreditUsd).toBe(500);
    expect(april2.deltaAdjustmentUsd).toBe(500);
    expect(april2.creditNoteLinkedToInvoiceId).toBe('inv-2026-04');
    expect(april2.originalInvoiceMutated).toBe(false);

    expect(may2.outageMinutes).toBe(20);
    expect(may2.deltaAdjustmentUsd).toBe(0);

    // 3rd rolling 6-month miss triggers contract review, NEVER auto-cancels
    expect(rev2.rollingSixMonthFailureCount).toBe(3);
    expect(rev2.contractReviewTriggered).toBe(true);
    expect(rev2.autoSubscriptionCancelForbidden).toBe(true);

    // Replaying rev2 twice yields ONE adjustment (idempotent no-op)
    const rev2Replay = svc.assessCrossMonthOutagesAndSettleDelta({
      tenantId: 'tenant-a',
      contractId: 'ctr-1',
      sourceRevision: 'outage-rev-2',
      monthlyFeeUsd: 10000,
      availabilityThresholdPercent: 99.9,
      creditBands: baseBands,
      outages: [
        {
          serviceId: 'svc-core',
          startIso: '2026-04-30T23:10:00.000Z',
          endIso: '2026-05-01T00:20:00.000Z',
        },
      ],
      priorRollingSixMonthMisses: 2,
      originalInvoiceId: 'inv-2026-04',
    });
    expect(rev2Replay.totalDeltaAdjustmentUsd).toBe(0);
    expect(
      rev2Replay.months.every((m) => m.idempotentReplayNoop === true),
    ).toBe(true);

    // Second failed service on the same monthly fee obeys non-stacking rule ($500 cap, not $1,000)
    const rev3NonStack = svc.assessCrossMonthOutagesAndSettleDelta({
      tenantId: 'tenant-a',
      contractId: 'ctr-1',
      sourceRevision: 'outage-rev-3-two-services',
      monthlyFeeUsd: 10000,
      availabilityThresholdPercent: 99.9,
      creditBands: baseBands,
      nonStackingOnSameFee: true,
      outages: [
        {
          serviceId: 'svc-core',
          startIso: '2026-04-30T23:10:00.000Z',
          endIso: '2026-05-01T00:20:00.000Z',
        },
        {
          serviceId: 'svc-ingest',
          startIso: '2026-04-15T10:00:00.000Z',
          endIso: '2026-04-15T11:00:00.000Z',
        },
      ],
      priorRollingSixMonthMisses: 2,
      originalInvoiceId: 'inv-2026-04',
    });
    const april3 = rev3NonStack.months.find((m) => m.periodMonth === '2026-04')!;
    expect(april3.failedServicesCount).toBe(2);
    expect(april3.nonStackingApplied).toBe(true);
    expect(april3.approvedCreditUsd).toBe(500);
    expect(april3.deltaAdjustmentUsd).toBe(0);

    // Negative control: unrelated Tenant B remains unaffected by Tenant A outage corrections
    const tenantB = svc.assessCrossMonthOutagesAndSettleDelta({
      tenantId: 'tenant-b',
      contractId: 'ctr-b',
      sourceRevision: 'outage-rev-b-1',
      monthlyFeeUsd: 10000,
      availabilityThresholdPercent: 99.9,
      creditBands: baseBands,
      outages: [],
      priorRollingSixMonthMisses: 0,
      originalInvoiceId: 'inv-b-2026-04',
    });
    expect(tenantB.totalDeltaAdjustmentUsd).toBe(0);
    expect(tenantB.contractReviewTriggered).toBe(false);
    expect(tenantB.autoSubscriptionCancelForbidden).toBe(true);
  });

  it('rejects conflicting outage payload submitted under an already-applied sourceRevision while permitting identical replay', () => {
    const svc = new AutomatedSlaCreditSettlementService();

    const first = svc.assessCrossMonthOutagesAndSettleDelta({
      tenantId: 'tenant-a',
      contractId: 'ctr-1',
      sourceRevision: 'outage-rev-2',
      monthlyFeeUsd: 10000,
      availabilityThresholdPercent: 99.9,
      creditBands: baseBands,
      outages: [
        {
          serviceId: 'svc-core',
          startIso: '2026-04-30T23:10:00.000Z',
          endIso: '2026-04-30T23:45:00.000Z',
        },
        {
          serviceId: 'svc-core',
          startIso: '2026-04-30T23:30:00.000Z',
          endIso: '2026-05-01T00:20:00.000Z',
        },
      ],
      originalInvoiceId: 'inv-2026-04',
    });
    expect(first.totalDeltaAdjustmentUsd).toBe(500);

    // Equivalent unioned replay under same sourceRevision succeeds as idempotent no-op
    const replay = svc.assessCrossMonthOutagesAndSettleDelta({
      tenantId: 'tenant-a',
      contractId: 'ctr-1',
      sourceRevision: 'outage-rev-2',
      monthlyFeeUsd: 10000,
      availabilityThresholdPercent: 99.9,
      creditBands: baseBands,
      outages: [
        {
          serviceId: 'svc-core',
          startIso: '2026-04-30T23:10:00.000Z',
          endIso: '2026-05-01T00:20:00.000Z',
        },
      ],
      originalInvoiceId: 'inv-2026-04',
    });
    expect(replay.totalDeltaAdjustmentUsd).toBe(0);
    expect(replay.months.every((m) => m.idempotentReplayNoop)).toBe(true);

    // Conflicting outage duration (120m in April instead of 50m) under same sourceRevision throws
    expect(() =>
      svc.assessCrossMonthOutagesAndSettleDelta({
        tenantId: 'tenant-a',
        contractId: 'ctr-1',
        sourceRevision: 'outage-rev-2',
        monthlyFeeUsd: 10000,
        availabilityThresholdPercent: 99.9,
        creditBands: baseBands,
        outages: [
          {
            serviceId: 'svc-core',
            startIso: '2026-04-30T22:00:00.000Z',
            endIso: '2026-05-01T00:20:00.000Z',
          },
        ],
        originalInvoiceId: 'inv-2026-04',
      }),
    ).toThrow(ConflictingRevisionPayloadError);
  });
});
