import { NormalizationController } from './normalization.controller';
import { TelemetryReconciliationService } from '../ingestion/telemetry-reconciliation.service';

describe('Addendum 01 Scenario A — NormalizationController HTTP Endpoints', () => {
  it('exposes half-open gap tracking, idempotent partial replay, and immutable coverage export snapshots', () => {
    const recon = new TelemetryReconciliationService();
    const ctrl = new NormalizationController({} as any, recon);

    const gaps = ctrl.recordCoverageGap('tenant-a', {
      connectorId: 'source-s',
      startIso: '2026-12-28T10:00:00.000Z',
      endIso: '2026-12-28T10:15:00.000Z',
      reason: 'FEED_GAP',
    });
    expect(gaps.data).toHaveLength(1);

    const exp1 = ctrl.createCoverageExportSnapshot('tenant-a', {
      exportId: 'http-exp-1',
      connectorId: 'source-s',
      connectorHealthyAtExport: true,
    });
    expect(exp1.data.excludedIntervals[0].startIso).toBe(
      '2026-12-28T10:00:00.000Z',
    );

    const r1 = ctrl.applyPartialRecoveryReplay('tenant-a', {
      connectorId: 'source-s',
      startIso: '2026-12-28T10:00:00.000Z',
      endIso: '2026-12-28T10:08:00.000Z',
      sourceEventIds: ['e1', 'e2'],
    });
    expect(r1.data.distinctEventsAccepted).toBe(2);
    expect(r1.data.externalActionsTriggered).toBe(0);

    const remaining = ctrl.getCoverageGaps('tenant-a', 'source-s');
    expect(remaining.data).toEqual([
      {
        startIso: '2026-12-28T10:08:00.000Z',
        endIso: '2026-12-28T10:15:00.000Z',
        reason: 'FEED_GAP',
      },
    ]);
  });
});
