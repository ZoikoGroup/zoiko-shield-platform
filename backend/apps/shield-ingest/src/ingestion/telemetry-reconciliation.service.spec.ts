import { TelemetryReconciliationService } from './telemetry-reconciliation.service';
import type { PrismaService } from '../prisma/prisma.service';

describe('Reconciliation E03: Telemetry Watermark Accounting', () => {
  // The watermark counters are per-process metrics; no database is involved.
  const svc = new TelemetryReconciliationService({} as PrismaService);

  it('reconciles when accepted = processed + quarantined + pending (duplicates accounted separately)', () => {
    const report = svc.reconcile({
      tenantId: 'tenant-a',
      connectorId: 'conn-crowdstrike-01',
      watermarkIso: '2026-12-14T00:00:00.000Z',
      acceptedCount: 100,
      processedCount: 92,
      quarantinedCount: 5,
      pendingCount: 3,
      duplicateCount: 14,
    });

    expect(report.reconciled).toBe(true);
    expect(report.unaccountedCount).toBe(0);
    expect(report.duplicateCount).toBe(14);
  });

  it('flags silent event loss when accepted exceeds processed + quarantined + pending', () => {
    const report = svc.reconcile({
      tenantId: 'tenant-a',
      connectorId: 'conn-crowdstrike-01',
      watermarkIso: '2026-12-14T00:00:00.000Z',
      acceptedCount: 100,
      processedCount: 90,
      quarantinedCount: 5,
      pendingCount: 3,
      duplicateCount: 0,
    });

    expect(report.reconciled).toBe(false);
    expect(report.unaccountedCount).toBe(2);
  });
});
