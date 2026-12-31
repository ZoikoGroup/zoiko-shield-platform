import { FindingService } from './finding.service';
import { ExportManifestService } from '../export/manifests/export-manifest.service';
import { ContentHashService } from '../evidence/hashing/content-hash.service';

describe('Addendum 01 Scenarios A & B — Shield-Core Finding Reversal & Export Coverage Exclusions', () => {
  it('Scenario B: reopens RESOLVED finding once on REVERSED, blocks re-closure on STALE_OBSERVATION_IGNORED, and marks UNRESOLVED for fresh observation', async () => {
    const findings: Record<string, any> = {
      'f-a-1': {
        id: 'f-a-1',
        tenant_id: 'tenant-a',
        status: 'RESOLVED',
        last_confirmed_at: new Date('2026-12-28T11:01:00Z'),
      },
      'f-b-1': {
        id: 'f-b-1',
        tenant_id: 'tenant-b',
        status: 'RESOLVED',
        last_confirmed_at: new Date('2026-12-28T11:01:00Z'),
      },
    };
    const prismaMock = {
      finding: {
        findFirst: jest.fn(({ where }) => {
          const f = findings[where.id];
          return Promise.resolve(f && f.tenant_id === where.tenant_id ? f : null);
        }),
        update: jest.fn(({ where, data }) => {
          Object.assign(findings[where.id], data);
          return Promise.resolve(findings[where.id]);
        }),
      },
    } as any;

    const svc = new FindingService(prismaMock);

    // T2 reversal reopens RESOLVED finding once -> TRIAGED
    const r1 = await svc.applyProviderReconciliationObservation({
      tenantId: 'tenant-a',
      findingId: 'f-a-1',
      actionCommandId: 'cmd-1',
      actionReceiptId: 'rcpt-t0',
      reconciliationResult: 'REVERSED',
      observedAt: '2026-12-28T11:05:00Z',
      reason: 'Provider state reverted outside Shield',
    });
    expect(r1.reopened).toBe(true);
    expect(r1.currentStatus).toBe('TRIAGED');

    // Second REVERSED notification is idempotent (no duplicate reopen)
    const r2 = await svc.applyProviderReconciliationObservation({
      tenantId: 'tenant-a',
      findingId: 'f-a-1',
      actionCommandId: 'cmd-1',
      actionReceiptId: 'rcpt-t0',
      reconciliationResult: 'REVERSED',
      observedAt: '2026-12-28T11:05:00Z',
      reason: 'Duplicate reversal event',
    });
    expect(r2.reopened).toBe(false);
    expect(r2.currentStatus).toBe('TRIAGED');

    // Late T1 observation cannot re-close the finding
    const late = await svc.applyProviderReconciliationObservation({
      tenantId: 'tenant-a',
      findingId: 'f-a-1',
      actionCommandId: 'cmd-1',
      actionReceiptId: 'rcpt-t0',
      reconciliationResult: 'STALE_OBSERVATION_IGNORED',
      observedAt: '2026-12-28T11:01:00Z',
      reason: 'Late T1 readback',
    });
    expect(late.reclosed).toBe(false);
    expect(late.currentStatus).toBe('TRIAGED');

    // Ambiguous ordering -> IN_REVIEW & requiresFreshObservation
    const unres = await svc.applyProviderReconciliationObservation({
      tenantId: 'tenant-a',
      findingId: 'f-a-1',
      actionCommandId: 'cmd-1',
      actionReceiptId: 'rcpt-t0',
      reconciliationResult: 'UNRESOLVED',
      observedAt: '2026-12-28T11:06:00Z',
      reason: 'Ambiguous source ordering',
    });
    expect(unres.currentStatus).toBe('IN_REVIEW');
    expect(unres.requiresFreshObservation).toBe(true);

    // Negative control: Tenant B finding remains unchanged
    expect(findings['f-b-1'].status).toBe('RESOLVED');
  });

  it('Scenario B: defense-in-depth blocks direct out-of-order VERIFIED observation older than last_confirmed_at from re-closing TRIAGED finding', async () => {
    const update = jest.fn();
    const prismaMock = {
      finding: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'f-a-2',
          tenant_id: 'tenant-a',
          status: 'TRIAGED',
          last_confirmed_at: new Date('2026-12-28T11:05:00Z'),
        }),
        update,
      },
    } as any;

    const svc = new FindingService(prismaMock);
    const outOfOrder = await svc.applyProviderReconciliationObservation({
      tenantId: 'tenant-a',
      findingId: 'f-a-2',
      actionCommandId: 'cmd-2',
      actionReceiptId: 'rcpt-t0',
      reconciliationResult: 'VERIFIED',
      observedAt: '2026-12-28T11:01:00Z',
      reason: 'Stale T1 delivered after T2 reversal',
    });

    expect(outOfOrder.reclosed).toBe(false);
    expect(outOfOrder.reopened).toBe(false);
    expect(outOfOrder.currentStatus).toBe('TRIAGED');
    expect(outOfOrder.requiresFreshObservation).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it('Scenario A: ExportManifestService marks export PARTIAL and records half-open coverage exclusions immutably', async () => {
    const created: any[] = [];
    const prismaMock = {
      legalHold: { findFirst: jest.fn().mockResolvedValue(null) },
      exportManifest: {
        create: jest.fn(({ data }) => {
          created.push(data);
          return Promise.resolve(data);
        }),
      },
    } as any;

    const manifestSvc = new ExportManifestService(
      prismaMock,
      new ContentHashService(),
    );

    const { completenessState } = await manifestSvc.build({
      tenantId: 'tenant-a',
      exportJobId: 'job-1',
      purpose: 'SOC_CASE_EXPORT',
      artifacts: [
        {
          id: 'art-1',
          artifact_type: 'CASE_TIMELINE',
          object_count: 10,
          content_hash: 'sha256:abc',
          schema_id: 'case.v1',
          schema_version: '1.0',
        },
      ],
      unavailableScopes: [],
      coverageExclusions: [
        {
          connectorId: 'source-s',
          startIso: '2026-12-28T10:00:00.000Z',
          endIso: '2026-12-28T10:15:00.000Z',
          reason: 'FEED_GAP',
        },
      ],
    });

    expect(completenessState).toBe('PARTIAL');
    expect(created).toHaveLength(1);
    expect(created[0].known_limitations).toContain(
      '[2026-12-28T10:00:00.000Z, 2026-12-28T10:15:00.000Z)',
    );
  });
});
