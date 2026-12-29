import { RestoreReconciliationService } from './restore-reconciliation.service';

describe('Addendum 01 Scenario C — Restore snapshot predating legal hold & erasure (G05-02 / G08-02 / G02)', () => {
  const baseRecords = [
    { recordId: 'rec-X', tenantId: 'tenant-a', category: 'CASE_EVIDENCE' },
    { recordId: 'rec-Y', tenantId: 'tenant-a', category: 'TELEMETRY' },
    { recordId: 'rec-B1', tenantId: 'tenant-b', category: 'CASE_EVIDENCE' },
  ];

  it('keeps target isolated when any external authority is stale or unavailable', () => {
    const svc = new RestoreReconciliationService();
    const res = svc.reconcileRestoredSnapshot({
      snapshotId: 'snap-pre-hold',
      region: 'eu-west-1',
      restoredRecords: baseRecords,
      externalAuthorities: {
        holds: {
          sourceName: 'LEGAL_HOLD_LEDGER',
          available: true,
          fresh: false, // stale!
          verifiedAtIso: '2026-12-27T00:00:00Z',
          records: [],
        },
        erasures: {
          sourceName: 'ERASURE_TOMBSTONE_LEDGER',
          available: true,
          fresh: true,
          verifiedAtIso: '2026-12-28T12:00:00Z',
          records: [],
        },
        delegations: {
          sourceName: 'DELEGATION_REVOCATION_LEDGER',
          available: true,
          fresh: true,
          verifiedAtIso: '2026-12-28T12:00:00Z',
          records: [],
        },
        entitlements: {
          sourceName: 'ENTITLEMENT_STATE_LEDGER',
          available: true,
          fresh: true,
          verifiedAtIso: '2026-12-28T12:00:00Z',
          records: [],
        },
      },
    });

    expect(res.status).toBe('ISOLATED_STALE_OR_UNAVAILABLE_AUTHORITY');
    expect(res.customerAccessEnabled).toBe(false);
    expect(res.outboundJobsEnabled).toBe(false);
    expect(res.blockingAuthorities).toEqual(['LEGAL_HOLD_LEDGER:STALE']);

    // Nothing is exposed while isolated
    expect(
      svc.queryOrdinarySurface({
        restoreId: res.restoreId,
        tenantId: 'tenant-b',
        actorId: 'user-b',
        surface: 'SEARCH',
      }).allowed,
    ).toBe(false);
  });

  it('restricts X to legal hold reviewer only, suppresses erased Y, blocks revoked operator & terminated tenant A, rebuilds indexes/caches, and leaves tenant B intact', () => {
    const svc = new RestoreReconciliationService();
    const res = svc.reconcileRestoredSnapshot({
      snapshotId: 'snap-pre-hold',
      region: 'eu-west-1',
      restoredRecords: baseRecords,
      externalAuthorities: {
        holds: {
          sourceName: 'LEGAL_HOLD_LEDGER',
          available: true,
          fresh: true,
          verifiedAtIso: '2026-12-28T12:00:00Z',
          records: [
            {
              holdId: 'hold-x',
              tenantId: 'tenant-a',
              recordIds: ['rec-X'],
              authorizedReviewers: ['counsel-1'],
              authority: 'GENERAL_COUNSEL',
            },
          ],
        },
        erasures: {
          sourceName: 'ERASURE_TOMBSTONE_LEDGER',
          available: true,
          fresh: true,
          verifiedAtIso: '2026-12-28T12:00:00Z',
          records: [
            {
              erasureId: 'erase-y',
              tenantId: 'tenant-a',
              recordIds: ['rec-Y'],
              erasedAtIso: '2026-12-28T11:30:00Z',
            },
          ],
        },
        delegations: {
          sourceName: 'DELEGATION_REVOCATION_LEDGER',
          available: true,
          fresh: true,
          verifiedAtIso: '2026-12-28T12:00:00Z',
          records: [
            {
              tenantId: 'tenant-a',
              operatorId: 'revoked-op-1',
              revokedAtIso: '2026-12-28T11:45:00Z',
            },
          ],
        },
        entitlements: {
          sourceName: 'ENTITLEMENT_STATE_LEDGER',
          available: true,
          fresh: true,
          verifiedAtIso: '2026-12-28T12:00:00Z',
          records: [
            { tenantId: 'tenant-a', status: 'TERMINATED' },
            { tenantId: 'tenant-b', status: 'ACTIVE' },
          ],
        },
      },
      signedOffBy: 'sre-lead-1',
    });

    expect(res.status).toBe('RECONCILED_READY');
    expect(res.derivedIndexesRebuilt).toBe(true);
    expect(res.staleCachesPurged).toBe(true);
    expect(res.aiVectorsPurged).toBe(true);
    expect(res.restrictedHoldCount).toBe(1);
    expect(res.disposalQueueCount).toBe(1);
    expect(res.servingActiveCount).toBe(1);

    // Search, export, scheduled reports, and AI retrieval return NEITHER X NOR Y for former tenant A
    for (const surface of [
      'SEARCH',
      'EXPORT',
      'SCHEDULED_REPORT',
      'AI_RETRIEVAL',
    ] as const) {
      const q = svc.queryOrdinarySurface({
        restoreId: res.restoreId,
        tenantId: 'tenant-a',
        actorId: 'former-user-a',
        surface,
      });
      expect(q.allowed).toBe(false);
      expect(q.reason).toBe('TENANT_TERMINATED');
      expect(q.visibleRecordIds).toEqual([]);
    }

    // Revoked delegated operator has zero access even on legal-hold path
    expect(
      svc.retrieveUnderLegalHold({
        restoreId: res.restoreId,
        tenantId: 'tenant-a',
        recordId: 'rec-X',
        reviewerId: 'revoked-op-1',
      }),
    ).toEqual({ allowed: false, reason: 'OPERATOR_REVOKED' });

    // Authorized hold reviewer retrieves X ONLY — never erased Y
    expect(
      svc.retrieveUnderLegalHold({
        restoreId: res.restoreId,
        tenantId: 'tenant-a',
        recordId: 'rec-X',
        reviewerId: 'counsel-1',
      }),
    ).toEqual({
      allowed: true,
      reason: 'AUTHORIZED_HOLD_REVIEW',
      holdId: 'hold-x',
    });
    expect(
      svc.retrieveUnderLegalHold({
        restoreId: res.restoreId,
        tenantId: 'tenant-a',
        recordId: 'rec-Y',
        reviewerId: 'counsel-1',
      }),
    ).toEqual({ allowed: false, reason: 'RECORD_ERASED_SUPPRESSED' });

    // Negative control: unrelated tenant B is unchanged and fully serving
    const qB = svc.queryOrdinarySurface({
      restoreId: res.restoreId,
      tenantId: 'tenant-b',
      actorId: 'analyst-b',
      surface: 'SEARCH',
    });
    expect(qB.allowed).toBe(true);
    expect(qB.visibleRecordIds).toEqual(['rec-B1']);
    expect(res.redactedProofSummary.unaffectedTenantsVerified).toEqual([
      'tenant-b',
    ]);
  });
});
