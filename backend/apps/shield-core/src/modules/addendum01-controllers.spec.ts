import { FindingsController } from './findings/findings.controller';
import { FindingService } from './findings/finding.service';
import { OffboardingController } from './offboarding/offboarding.controller';
import { RestoreReconciliationService } from './offboarding/restore-reconciliation/restore-reconciliation.service';
import { NotificationController } from './notification/notification.controller';
import { IncidentBreachNotificationService } from './notification/breach-clock/incident-breach-notification.service';
import { ServiceCreditController } from './sla/sla.controller';
import { AutomatedSlaCreditSettlementService } from './sla/automated-sla-credit-settlement.service';
import { MeteringController } from './metering/metering.controller';
import { MeteringService } from './metering/metering.service';
import { createInMemoryPrisma } from '../../../../libs/database/src/testing/in-memory-prisma';
import type { PrismaService } from '../prisma/prisma.service';

describe('Addendum 01 HTTP Controller Wiring (Scenarios B, C, D, E, F)', () => {
  it('FindingsController.applyProviderObservation wires Scenario B reversal + stale-T1 protection', async () => {
    const store: Record<string, any> = {
      'f-1': {
        id: 'f-1',
        tenant_id: 'tenant-a',
        status: 'RESOLVED',
        last_confirmed_at: new Date('2026-12-28T11:01:00Z'),
      },
    };
    const prismaMock = {
      finding: {
        findFirst: jest.fn(({ where }) =>
          Promise.resolve(
            store[where.id]?.tenant_id === where.tenant_id
              ? store[where.id]
              : null,
          ),
        ),
        update: jest.fn(({ where, data }) => {
          Object.assign(store[where.id], data);
          return Promise.resolve(store[where.id]);
        }),
      },
    } as any;
    const ctrl = new FindingsController(new FindingService(prismaMock));

    const reopened = await ctrl.applyProviderObservation('tenant-a', 'f-1', {
      actionCommandId: 'cmd-1',
      actionReceiptId: 'rcpt-t0',
      reconciliationResult: 'REVERSED',
      observedAt: '2026-12-28T11:05:00Z',
      reason: 'Provider reverted target state',
    });
    expect(reopened.data.reopened).toBe(true);
    expect(reopened.data.currentStatus).toBe('TRIAGED');

    const stale = await ctrl.applyProviderObservation('tenant-a', 'f-1', {
      actionCommandId: 'cmd-1',
      actionReceiptId: 'rcpt-t0',
      reconciliationResult: 'STALE_OBSERVATION_IGNORED',
      observedAt: '2026-12-28T11:01:00Z',
      reason: 'Late T1 delivery',
    });
    expect(stale.data.reclosed).toBe(false);
    expect(stale.data.currentStatus).toBe('TRIAGED');
  });

  it('OffboardingController.reconcileRestore & retrieveHoldRecord enforce Scenario C tenant scoping and hold-only retrieval', async () => {
    const restoreSvc = new RestoreReconciliationService(
      createInMemoryPrisma() as unknown as PrismaService,
    );
    const ctrl = new OffboardingController(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      restoreSvc,
    );
    const user = { id: 'counsel-1', tenantId: 'tenant-a' } as any;

    const result = await ctrl.reconcileRestore('tenant-a', user, {
      snapshotId: 'snap-1',
      region: 'eu-west-1',
      restoredRecords: [
        { recordId: 'rec-X', tenantId: 'tenant-a', category: 'CASE' },
        { recordId: 'rec-Y', tenantId: 'tenant-a', category: 'LOG' },
        // Attempted cross-tenant record injection filtered out by controller tenant scope
        { recordId: 'rec-B', tenantId: 'tenant-b', category: 'CASE' },
      ],
      externalAuthorities: {
        holds: {
          sourceName: 'HOLDS',
          available: true,
          fresh: true,
          verifiedAtIso: '2026-12-29T10:00:00Z',
          records: [
            {
              holdId: 'h-1',
              tenantId: 'tenant-a',
              recordIds: ['rec-X'],
              authorizedReviewers: ['counsel-1'],
              authority: 'GC',
            },
          ],
        },
        erasures: {
          sourceName: 'ERASURES',
          available: true,
          fresh: true,
          verifiedAtIso: '2026-12-29T10:00:00Z',
          records: [
            {
              erasureId: 'e-1',
              tenantId: 'tenant-a',
              recordIds: ['rec-Y'],
              erasedAtIso: '2026-12-29T09:00:00Z',
            },
          ],
        },
        delegations: {
          sourceName: 'DELEGATIONS',
          available: true,
          fresh: true,
          verifiedAtIso: '2026-12-29T10:00:00Z',
          records: [],
        },
        entitlements: {
          sourceName: 'ENTITLEMENTS',
          available: true,
          fresh: true,
          verifiedAtIso: '2026-12-29T10:00:00Z',
          records: [{ tenantId: 'tenant-a', status: 'TERMINATED' }],
        },
      },
    });

    expect(result.status).toBe('RECONCILED_READY');
    expect(result.restrictedHoldCount).toBe(1);
    expect(result.disposalQueueCount).toBe(1);
    expect(result.servingActiveCount).toBe(0);

    const holdX = await ctrl.retrieveHoldRecord(
      'tenant-a',
      result.restoreId,
      user,
      { recordId: 'rec-X' },
    );
    expect(holdX.allowed).toBe(true);

    const erasedY = await ctrl.retrieveHoldRecord(
      'tenant-a',
      result.restoreId,
      user,
      { recordId: 'rec-Y' },
    );
    expect(erasedY.allowed).toBe(false);
    expect(erasedY.reason).toBe('RECORD_ERASED_SUPPRESSED');
  });

  it('NotificationController breach-incident endpoints preserve independent tenant clocks', async () => {
    const breachSvc = new IncidentBreachNotificationService(
      createInMemoryPrisma() as unknown as PrismaService,
    );
    const ctrl = new NotificationController(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      breachSvc,
    );

    const opened = await ctrl.openBreachIncident('tenant-a', {
      incidentId: 'inc-api-1',
      rehearsalMode: true,
      jurisdiction: 'EU_GDPR_ART33',
      detectedAtIso: '2026-12-25T23:50:00Z',
      clockStartReasoning: 'Alert received',
    });
    expect(opened.incidentId).toBe('inc-api-1');

    const aware = await ctrl.recordBreachAwareness('tenant-a', 'inc-api-1', {
      awarenessAtIso: '2026-12-26T00:10:00Z',
      reasoning: 'Confirmed disclosure',
    });
    expect(aware.processorAwarenessAtIso).toBe('2026-12-26T00:10:00.000Z');

    const clockView = await ctrl.getBreachClock('tenant-a', 'inc-api-1');
    expect(clockView.clock.jurisdiction).toBe('EU_GDPR_ART33');

    // Cross-tenant read rejected with NotFoundException
    await expect(
      ctrl.getBreachClock('tenant-b', 'inc-api-1'),
    ).rejects.toThrow();
  });

  it('ServiceCreditController.assessCrossMonth & MeteringController separate-unit/parity endpoints work end-to-end', async () => {
    const slaCtrl = new ServiceCreditController(
      {} as any,
      new AutomatedSlaCreditSettlementService(
        createInMemoryPrisma() as unknown as PrismaService,
      ),
    );
    const slaRes = await slaCtrl.assessCrossMonth('tenant-a', {
      contractId: 'ctr-1',
      sourceRevision: 'rev-1',
      monthlyFeeUsd: 10000,
      availabilityThresholdPercent: 99.9,
      creditBands: [{ belowPercent: 99.9, creditPercent: 5 }],
      outages: [
        {
          serviceId: 'svc-core',
          startIso: '2026-04-30T23:10:00Z',
          endIso: '2026-05-01T00:20:00Z',
        },
      ],
      originalInvoiceId: 'inv-apr',
    });
    expect(slaRes.data.totalDeltaAdjustmentUsd).toBe(500);

    const meterCtrl = new MeteringController(
      new MeteringService({} as any, {} as any, {} as any),
    );
    const rated = meterCtrl.evaluateSeparateUnits('tenant-a', {
      orderId: 'ord-1',
      acceptedCatalogVersionId: 'cat-v1',
      availableCatalogVersions: {
        'cat-v1': {
          unitRule: 'SEPARATE_UNIQUE_SENSOR_AND_USER',
          sensorUnitPriceUsd: 100,
          userUnitPriceUsd: 50,
        },
      },
      periodStartIso: '2026-04-01T00:00:00Z',
      periodEndIso: '2026-05-01T00:00:00Z',
      sensorObservations: [
        { sensorId: 'S1', eligible: true, occurredAtIso: '2026-04-02T00:00:00Z' },
        { sensorId: 'S1', eligible: true, occurredAtIso: '2026-04-03T00:00:00Z' },
        { sensorId: 'S2', eligible: true, occurredAtIso: '2026-04-04T00:00:00Z' },
      ],
      userObservations: [
        { userId: 'U1', eligible: true, occurredAtIso: '2026-04-05T00:00:00Z' },
      ],
      assetUserLinks: [
        { userId: 'U1', sensorId: 'S1', linkedAtIso: '2026-04-10T00:00:00Z' },
      ],
    });
    expect(rated.data.uniqueEligibleSensorCount).toBe(2);
    expect(rated.data.uniqueEligibleUserCount).toBe(1);
    expect(rated.data.ratedAmountUsd).toBe(250);

    const parity = meterCtrl.verifyParity({
      estimate: { catalogVersionId: 'cat-v1', sensors: 2, users: 1, totalUsd: 250 },
      invoicePreview: { catalogVersionId: 'cat-v1', sensors: 2, users: 1, totalUsd: 250 },
      entitlementDecision: { catalogVersionId: 'cat-v1', sensors: 2, users: 1 },
    });
    expect(parity.data.parityVerified).toBe(true);
  });
});
