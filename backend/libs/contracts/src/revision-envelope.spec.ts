import {
  ConflictingRevisionPayloadError,
  RevisionIdempotencyGuard,
  createRevisedDecisionEnvelope,
} from './revision-envelope';

describe('RevisionEnvelope & RevisionIdempotencyGuard (Addendum 01 §08)', () => {
  it('accepts a revision once, ignores identical redeliveries, and rejects conflicting payloads under the same revision', () => {
    const guard = new RevisionIdempotencyGuard();

    const env1 = createRevisedDecisionEnvelope({
      originalDecisionId: 'dec-001',
      scope: {
        tenantId: 'tenant-a',
        entityType: 'CaseAssessment',
        entityId: 'case-1',
      },
      eventTime: '2026-12-28T10:04:00Z',
      observationTime: '2026-12-28T10:25:00Z',
      sourceRevision: 'rev-2',
      supersededRef: 'rev-1',
      reason: 'Partial telemetry replay altered detection outcome',
      reviewer: 'analyst-1',
      payload: { result: 'MATCH', score: 85 },
    });

    const first = guard.accept(env1);
    expect(first.status).toBe('ACCEPTED');

    // Identical payload with reordered keys still hashes identically -> DUPLICATE_IGNORED
    const duplicate = createRevisedDecisionEnvelope({
      originalDecisionId: 'dec-001',
      scope: {
        tenantId: 'tenant-a',
        entityType: 'CaseAssessment',
        entityId: 'case-1',
      },
      eventTime: '2026-12-28T10:04:00Z',
      observationTime: '2026-12-28T10:26:00Z',
      sourceRevision: 'rev-2',
      supersededRef: 'rev-1',
      reason: 'Partial telemetry replay altered detection outcome',
      reviewer: 'analyst-1',
      payload: { score: 85, result: 'MATCH' },
    });
    const second = guard.accept(duplicate);
    expect(second.status).toBe('DUPLICATE_IGNORED');

    // Conflicting payload under same revision -> throws ConflictingRevisionPayloadError
    const conflicting = createRevisedDecisionEnvelope({
      originalDecisionId: 'dec-001',
      scope: {
        tenantId: 'tenant-a',
        entityType: 'CaseAssessment',
        entityId: 'case-1',
      },
      eventTime: '2026-12-28T10:04:00Z',
      observationTime: '2026-12-28T10:27:00Z',
      sourceRevision: 'rev-2',
      supersededRef: 'rev-1',
      reason: 'Tampered payload under existing revision',
      payload: { result: 'NO_MATCH', score: 10 },
    });
    expect(() => guard.accept(conflicting)).toThrow(
      ConflictingRevisionPayloadError,
    );
  });

  it('isolates revisions per tenant so tenant B cannot collide with tenant A', () => {
    const guard = new RevisionIdempotencyGuard();
    const envA = createRevisedDecisionEnvelope({
      originalDecisionId: 'dec-shared-id',
      scope: { tenantId: 'tenant-a', entityType: 'Finding', entityId: 'f-1' },
      eventTime: '2026-12-28T10:00:00Z',
      observationTime: '2026-12-28T10:01:00Z',
      sourceRevision: 'rev-1',
      reason: 'Initial observation',
      payload: { status: 'OPEN' },
    });
    const envB = createRevisedDecisionEnvelope({
      originalDecisionId: 'dec-shared-id',
      scope: { tenantId: 'tenant-b', entityType: 'Finding', entityId: 'f-1' },
      eventTime: '2026-12-28T10:00:00Z',
      observationTime: '2026-12-28T10:01:00Z',
      sourceRevision: 'rev-1',
      reason: 'Initial observation',
      payload: { status: 'RESOLVED' },
    });
    expect(guard.accept(envA).status).toBe('ACCEPTED');
    expect(guard.accept(envB).status).toBe('ACCEPTED');
    expect(guard.listForDecision('tenant-a', 'dec-shared-id')).toHaveLength(1);
    expect(guard.listForDecision('tenant-b', 'dec-shared-id')).toHaveLength(1);
  });
});
