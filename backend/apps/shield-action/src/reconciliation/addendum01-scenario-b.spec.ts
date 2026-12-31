import { ReconciliationService } from './reconciliation.service';

describe('Addendum 01 Scenario B — Provider reverses confirmed change & late T1 readback (G04-03 / G07-03 / G06-03)', () => {
  it('preserves T0 receipt, reopens exposure once on T2 reversal, rejects late T1 re-closure, flags ambiguous ordering UNRESOLVED, and triggers zero retries or reused approvals', async () => {
    const auditRows: any[] = [];
    const prismaMock = {
      actionReconciliation: {
        create: jest.fn(({ data }) => {
          auditRows.push(data);
          return Promise.resolve(data);
        }),
      },
    } as any;

    const svc = new ReconciliationService(prismaMock);
    const expectedState = { userAccountEnabled: false };

    // T1: independent read confirms target state after T0 simulated write
    const t1 = await svc.recordProviderObservation({
      tenantId: 'tenant-a',
      actionCommandId: 'cmd-1',
      actionReceiptId: 'rcpt-t0',
      exposureId: 'exp-1',
      expectedState,
      observedState: { userAccountEnabled: false },
      observationRevision: 1,
      observedAt: '2026-12-28T11:01:00.000Z',
      providerWriteCallCount: 1,
    });
    expect(t1.result).toBe('VERIFIED');
    expect(t1.exposureDirective).toBe('CONFIRMED_CLOSED');
    expect(t1.originalReceiptPreserved).toBe(true);
    expect(t1.providerWriteCallCount).toBe(1);
    expect(t1.automaticRetryTriggered).toBe(false);
    expect(t1.reusedApprovalForbidden).toBe(true);

    // T2: newer provider observation reports reversal -> reopen exposure ONCE
    const t2 = await svc.recordProviderObservation({
      tenantId: 'tenant-a',
      actionCommandId: 'cmd-1',
      actionReceiptId: 'rcpt-t0',
      exposureId: 'exp-1',
      expectedState,
      observedState: { userAccountEnabled: true },
      observationRevision: 2,
      observedAt: '2026-12-28T11:05:00.000Z',
      providerWriteCallCount: 1,
    });
    expect(t2.result).toBe('REVERSED');
    expect(t2.exposureDirective).toBe('REOPEN_EXPOSURE_ONCE');
    expect(t2.providerWriteCallCount).toBe(1);
    expect(t2.automaticRetryTriggered).toBe(false);
    expect(t2.requiresNewPolicyAndApproval).toBe(true);

    // Duplicate delivery of T2 does NOT reopen a second time
    const t2Dup = await svc.recordProviderObservation({
      tenantId: 'tenant-a',
      actionCommandId: 'cmd-1',
      actionReceiptId: 'rcpt-t0',
      exposureId: 'exp-1',
      expectedState,
      observedState: { userAccountEnabled: true },
      observationRevision: 2,
      observedAt: '2026-12-28T11:05:00.000Z',
      providerWriteCallCount: 1,
    });
    expect(t2Dup.result).toBe('REVERSED');
    expect(t2Dup.exposureDirective).toBe('ALREADY_REOPENED_NOOP');

    // Late out-of-order T1 delivered AFTER T2 -> ignored, CANNOT re-close exposure
    const lateT1 = await svc.recordProviderObservation({
      tenantId: 'tenant-a',
      actionCommandId: 'cmd-1',
      actionReceiptId: 'rcpt-t0',
      exposureId: 'exp-1',
      expectedState,
      observedState: { userAccountEnabled: false },
      observationRevision: 1,
      observedAt: '2026-12-28T11:01:00.000Z',
      providerWriteCallCount: 1,
    });
    expect(lateT1.result).toBe('STALE_OBSERVATION_IGNORED');
    expect(lateT1.exposureDirective).toBe('NONE_CANNOT_RECLOSE');
    expect(lateT1.providerWriteCallCount).toBe(1);
    expect(lateT1.automaticRetryTriggered).toBe(false);

    // Ambiguous source ordering (same revision 2 with contradictory state) -> UNRESOLVED
    const ambiguous = await svc.recordProviderObservation({
      tenantId: 'tenant-a',
      actionCommandId: 'cmd-1',
      actionReceiptId: 'rcpt-t0',
      exposureId: 'exp-1',
      expectedState,
      observedState: { userAccountEnabled: false },
      observationRevision: 2,
      observedAt: '2026-12-28T11:05:00.000Z',
      providerWriteCallCount: 1,
    });
    expect(ambiguous.result).toBe('UNRESOLVED');
    expect(ambiguous.exposureDirective).toBe('REQUEST_FRESH_OBSERVATION');

    // Negative control: unrelated tenant B tracker stays isolated
    expect(svc.getObservationHistory('tenant-b', 'cmd-1')).toEqual([]);
    expect(auditRows.every((r) => r.tenant_id === 'tenant-a')).toBe(true);
  });

  it('flags two conflicting non-matching observedState payloads at the same observationRevision as UNRESOLVED', async () => {
    const prismaMock = {
      actionReconciliation: {
        create: jest.fn(({ data }) => Promise.resolve(data)),
      },
    } as any;

    const svc = new ReconciliationService(prismaMock);
    const expectedState = { userAccountEnabled: false, mfaRequired: true };

    const first = await svc.recordProviderObservation({
      tenantId: 'tenant-a',
      actionCommandId: 'cmd-conflict',
      actionReceiptId: 'rcpt-t0',
      exposureId: 'exp-conflict',
      expectedState,
      observedState: { userAccountEnabled: true, mfaRequired: true },
      observationRevision: 3,
      observedAt: '2026-12-28T11:10:00.000Z',
      providerWriteCallCount: 1,
    });
    expect(first.result).toBe('REVERSED');

    const conflict = await svc.recordProviderObservation({
      tenantId: 'tenant-a',
      actionCommandId: 'cmd-conflict',
      actionReceiptId: 'rcpt-t0',
      exposureId: 'exp-conflict',
      expectedState,
      observedState: { userAccountEnabled: true, mfaRequired: false },
      observationRevision: 3,
      observedAt: '2026-12-28T11:10:00.000Z',
      providerWriteCallCount: 1,
    });
    expect(conflict.result).toBe('UNRESOLVED');
    expect(conflict.exposureDirective).toBe('REQUEST_FRESH_OBSERVATION');
  });
});
