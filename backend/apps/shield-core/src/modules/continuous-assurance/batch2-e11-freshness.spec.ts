import { CoreAssuranceEvaluatorService } from './core-assurance-evaluator.service';

describe('Batch 2 — E11: Control Freshness & State Transitions (STALE never passes)', () => {
  const evaluator = new CoreAssuranceEvaluatorService();

  it('transitions from COMPLETE (fresh) to STALE when evidence exceeds 72h freshness threshold', () => {
    const fresh = evaluator.evaluateCoreControl({
      tenantId: 'tenant-a',
      environmentId: 'prod',
      controlId: 'SOC2-CC6.1-LOGICAL-ACCESS',
      framework: 'SOC2_TYPE2',
      evidenceDigests: ['sha256:abc123'],
      observedMetrics: { mfaEnforcedPercent: 100, evidenceAgeHours: 2 },
    });
    expect(fresh.state).toBe('COMPLETE');

    const stale = evaluator.evaluateCoreControl({
      tenantId: 'tenant-a',
      environmentId: 'prod',
      controlId: 'SOC2-CC6.1-LOGICAL-ACCESS',
      framework: 'SOC2_TYPE2',
      evidenceDigests: ['sha256:abc123'],
      observedMetrics: { mfaEnforcedPercent: 100, evidenceAgeHours: 96 },
    });
    expect(stale.state).toBe('STALE');
    expect(stale.state).not.toBe('COMPLETE');
  });

  it('returns INCOMPLETE when no evidence digests exist, FAILED when threshold breached, and NOT_APPLICABLE when signed rationale provided', () => {
    const missing = evaluator.evaluateCoreControl({
      tenantId: 'tenant-a',
      environmentId: 'prod',
      controlId: 'SOC2-CC6.1-LOGICAL-ACCESS',
      framework: 'SOC2_TYPE2',
      evidenceDigests: [],
      observedMetrics: { mfaEnforcedPercent: 100, evidenceAgeHours: 1 },
    });
    expect(missing.state).toBe('INCOMPLETE');

    const failed = evaluator.evaluateCoreControl({
      tenantId: 'tenant-a',
      environmentId: 'prod',
      controlId: 'SOC2-CC6.1-LOGICAL-ACCESS',
      framework: 'SOC2_TYPE2',
      evidenceDigests: ['sha256:def456'],
      observedMetrics: { mfaEnforcedPercent: 40, evidenceAgeHours: 1 },
    });
    expect(failed.state).toBe('FAILED');

    const na = evaluator.evaluateCoreControl({
      tenantId: 'tenant-a',
      environmentId: 'prod',
      controlId: 'SOC2-CC6.6-BOUNDARY-PROTECTION',
      framework: 'SOC2_TYPE2',
      evidenceDigests: [],
      notApplicableRationale: 'Tenant operates purely in customer-managed private VPC without public perimeter',
      observedMetrics: {},
    });
    expect(na.state).toBe('NOT_APPLICABLE');
  });
});
