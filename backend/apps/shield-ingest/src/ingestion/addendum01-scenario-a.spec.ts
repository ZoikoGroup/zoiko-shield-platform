import { TelemetryReconciliationService } from './telemetry-reconciliation.service';
import { createInMemoryPrisma } from '../../../../libs/database/src/testing/in-memory-prisma';
import type { PrismaService } from '../prisma/prisma.service';
import { ReplayEngineService } from '../normalization/replay-engine.service';

describe('Addendum 01 Scenario A — Repaired feed leaves a historical gap (G06-03 / G07-02 / G09)', () => {
  it('excludes [10:00, 10:15) even after connector recovery, subtracts [10:00, 10:08) idempotently on double replay, preserves prior export, and leaves tenant B unaffected', async () => {
    const svc = new TelemetryReconciliationService(
      createInMemoryPrisma() as unknown as PrismaService,
    );

    // Source S loses 10:00–10:15 UTC; intake resumes at 10:15 UTC
    await svc.recordCoverageGap(
      'tenant-a',
      'source-s',
      '2026-12-28T10:00:00.000Z',
      '2026-12-28T10:15:00.000Z',
      'CONNECTOR_OUTAGE',
    );

    // Negative control: unrelated tenant B has no gap
    expect(
      await svc.getMissingCoverageIntervals('tenant-b', 'source-s'),
    ).toEqual([]);

    // Export at 10:20 UTC after connector is healthy again -> must STILL exclude [10:00, 10:15)
    const export1 = await svc.createCoverageExportSnapshot({
      exportId: 'exp-1020',
      tenantId: 'tenant-a',
      connectorId: 'source-s',
      connectorHealthyAtExport: true,
      exportedAtIso: '2026-12-28T10:20:00.000Z',
    });
    expect(export1.connectorHealthyAtExport).toBe(true);
    expect(export1.excludedIntervals).toEqual([
      {
        startIso: '2026-12-28T10:00:00.000Z',
        endIso: '2026-12-28T10:15:00.000Z',
        reason: 'CONNECTOR_OUTAGE',
      },
    ]);

    // Partial recovery: replay [10:00, 10:08) FIRST time
    const replay1 = await svc.applyPartialRecoveryReplay({
      tenantId: 'tenant-a',
      connectorId: 'source-s',
      startIso: '2026-12-28T10:00:00.000Z',
      endIso: '2026-12-28T10:08:00.000Z',
      sourceEventIds: ['evt-1', 'evt-2', 'evt-3'],
    });
    expect(replay1.distinctEventsAccepted).toBe(3);
    expect(replay1.duplicateEventsSuppressed).toBe(0);
    expect(replay1.externalActionsTriggered).toBe(0);
    expect(replay1.remainingMissingIntervals).toEqual([
      {
        startIso: '2026-12-28T10:08:00.000Z',
        endIso: '2026-12-28T10:15:00.000Z',
        reason: 'CONNECTOR_OUTAGE',
      },
    ]);

    // Replay [10:00, 10:08) SECOND time -> idempotent: zero new events counted, zero external actions
    const replay2 = await svc.applyPartialRecoveryReplay({
      tenantId: 'tenant-a',
      connectorId: 'source-s',
      startIso: '2026-12-28T10:00:00.000Z',
      endIso: '2026-12-28T10:08:00.000Z',
      sourceEventIds: ['evt-1', 'evt-2', 'evt-3'],
    });
    expect(replay2.distinctEventsAccepted).toBe(0);
    expect(replay2.duplicateEventsSuppressed).toBe(3);
    expect(replay2.externalActionsTriggered).toBe(0);
    expect(replay2.remainingMissingIntervals).toEqual([
      {
        startIso: '2026-12-28T10:08:00.000Z',
        endIso: '2026-12-28T10:15:00.000Z',
        reason: 'CONNECTOR_OUTAGE',
      },
    ]);

    // New superseding export reflects only [10:08, 10:15), while prior export remains UNCHANGED
    const export2 = await svc.createCoverageExportSnapshot({
      exportId: 'exp-1030',
      tenantId: 'tenant-a',
      connectorId: 'source-s',
      connectorHealthyAtExport: true,
      exportedAtIso: '2026-12-28T10:30:00.000Z',
      supersedesExportId: 'exp-1020',
    });
    expect(export2.excludedIntervals).toHaveLength(1);
    expect(export2.excludedIntervals[0].startIso).toBe(
      '2026-12-28T10:08:00.000Z',
    );
    expect(export2.excludedIntervals[0].endIso).toBe(
      '2026-12-28T10:15:00.000Z',
    );
    expect(export2.supersedesExportId).toBe('exp-1020');

    const retainedExport1 = await svc.getCoverageExportSnapshot(
      'tenant-a',
      'exp-1020',
    );
    expect(retainedExport1?.excludedIntervals[0].startIso).toBe(
      '2026-12-28T10:00:00.000Z',
    );
    expect(retainedExport1?.excludedIntervals[0].endIso).toBe(
      '2026-12-28T10:15:00.000Z',
    );

    // Tenant A counters reflect exact distinct accepted = 3, duplicates = 3
    const reportA = svc.getRuntimeReport('tenant-a', 'source-s');
    expect(reportA.acceptedCount).toBe(3);
    expect(reportA.duplicateCount).toBe(3);
    expect(reportA.reconciled).toBe(true);

    // Negative control: Tenant B counters remain 0
    const reportB = svc.getRuntimeReport('tenant-b', 'source-s');
    expect(reportB.acceptedCount).toBe(0);
  });

  it('ReplayEngineService enforces half-open [start, end), deduplicates source events, blocks external actions, and flags AI summaries when outcome changes', async () => {
    const findMany = jest.fn().mockResolvedValue([
      { id: 'n-1', source_event_id: 'src-1' },
      { id: 'n-1-dup', source_event_id: 'src-1' }, // duplicate delivery
      { id: 'n-2', source_event_id: 'src-2' },
    ]);
    const prismaMock = {
      detectionRule: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'rule-1', version: '2.1.0' }),
      },
      normalizedEvent: { findMany },
    } as any;
    const detectionEngineMock = {
      evaluateNormalizedEvent: jest
        .fn()
        .mockResolvedValueOnce([{ result: 'MATCH' }])
        .mockResolvedValueOnce([{ result: 'NO_MATCH' }]),
    } as any;

    const replayEngine = new ReplayEngineService(
      prismaMock,
      {} as any,
      detectionEngineMock,
    );

    const start = new Date('2026-12-28T10:00:00.000Z');
    const end = new Date('2026-12-28T10:08:00.000Z');
    const result = await replayEngine.replayEventsForDetection(
      'tenant-a',
      'rule-1',
      start,
      end,
      {
        predecessorAssessmentId: 'assess-initial',
        predecessorMatchedCount: 0,
        affectedCaseId: 'case-101',
        reason: 'Partial replay recovered missing privilege-escalation event',
      },
    );

    // Verify strict half-open [start, end) query (`lt`, not `lte`)
    expect(findMany).toHaveBeenCalledWith({
      where: {
        tenant_id: 'tenant-a',
        recorded_at: { gte: start, lt: end },
      },
    });
    expect(result.intervalSemantics).toBe(
      'HALF_OPEN_START_INCLUSIVE_END_EXCLUSIVE',
    );
    expect(result.eventsEvaluated).toBe(2);
    expect(result.duplicateEventsSkipped).toBe(1);
    expect(result.matchedCount).toBe(1);
    expect(result.suppressExternalActions).toBe(true);
    expect(result.externalActionsTriggered).toBe(0);
    expect(result.predecessorAssessmentId).toBe('assess-initial');
    expect(result.affectedCaseId).toBe('case-101');
    expect(result.ruleRevision).toBe('2.1.0');
    expect(result.outcomeChanged).toBe(true);
    expect(result.aiSummariesRequireReview).toBe(true);
  });

  it('keeps gaps, replayed event ids and exports across a restart', async () => {
    const prisma = createInMemoryPrisma();
    const before = new TelemetryReconciliationService(
      prisma as unknown as PrismaService,
    );
    await before.recordCoverageGap(
      'tenant-a',
      'source-s',
      '2026-12-28T10:00:00.000Z',
      '2026-12-28T10:15:00.000Z',
    );
    await before.applyPartialRecoveryReplay({
      tenantId: 'tenant-a',
      connectorId: 'source-s',
      startIso: '2026-12-28T10:00:00.000Z',
      endIso: '2026-12-28T10:08:00.000Z',
      sourceEventIds: ['e1', 'e2', 'e2'],
    });
    await before.createCoverageExportSnapshot({
      exportId: 'exp-restart',
      tenantId: 'tenant-a',
      connectorId: 'source-s',
      connectorHealthyAtExport: true,
    });

    // Process restart: only the database carries over.
    const after = new TelemetryReconciliationService(
      prisma as unknown as PrismaService,
    );
    expect(
      await after.getMissingCoverageIntervals('tenant-a', 'source-s'),
    ).toEqual([
      {
        startIso: '2026-12-28T10:08:00.000Z',
        endIso: '2026-12-28T10:15:00.000Z',
        reason: 'FEED_GAP',
      },
    ]);
    const replayAgain = await after.applyPartialRecoveryReplay({
      tenantId: 'tenant-a',
      connectorId: 'source-s',
      startIso: '2026-12-28T10:00:00.000Z',
      endIso: '2026-12-28T10:08:00.000Z',
      sourceEventIds: ['e1', 'e2', 'e3'],
    });
    expect(replayAgain.distinctEventsAccepted).toBe(1);
    expect(replayAgain.duplicateEventsSuppressed).toBe(2);

    await expect(
      after.createCoverageExportSnapshot({
        exportId: 'exp-restart',
        tenantId: 'tenant-a',
        connectorId: 'source-s',
        connectorHealthyAtExport: true,
      }),
    ).rejects.toThrow('already exists and is immutable');
    const kept = await after.getCoverageExportSnapshot(
      'tenant-a',
      'exp-restart',
    );
    expect(kept?.excludedIntervals).toEqual([
      {
        startIso: '2026-12-28T10:08:00.000Z',
        endIso: '2026-12-28T10:15:00.000Z',
        reason: 'FEED_GAP',
      },
    ]);
    // Export ids are per tenant: another tenant's lookup finds nothing.
    expect(
      await after.getCoverageExportSnapshot('tenant-b', 'exp-restart'),
    ).toBeUndefined();
  });
});
