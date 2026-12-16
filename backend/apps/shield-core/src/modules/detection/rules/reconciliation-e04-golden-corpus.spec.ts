import { SuspiciousLoginRule } from './suspicious-login/suspicious-login.rule';
import { CloudPrivilegeEscalationRule } from './cloud-privilege-escalation/cloud-privilege-escalation.rule';
import { DetectionInput } from '../runtime/detection-rule.interface';

describe('Reconciliation E04: Golden Event Corpus & Replay Determinism', () => {
  const suspiciousLogin = new SuspiciousLoginRule();
  const cloudPrivEsc = new CloudPrivilegeEscalationRule();

  it('returns NO_MATCH for benign successful login', () => {
    const input: DetectionInput = {
      tenantId: 'tenant-golden-1',
      contextHealth: 'HEALTHY',
      event: {
        id: 'evt-benign-1',
        event_class: 'AUTHENTICATION',
        outcome: 'SUCCESS',
        severity: 'LOW',
        normalized_payload: { risk_state: 'none' },
      } as any,
      identity: { is_privileged: false, risk_state: 'none' } as any,
      configuration: {},
    };
    const res = suspiciousLogin.evaluate(input);
    expect(res.result).toBe('NO_MATCH');
    expect(res.incompleteData).toBe(false);
  });

  it('returns INDETERMINATE (never silent NO_MATCH) when identity context is missing on failed login', () => {
    const input: DetectionInput = {
      tenantId: 'tenant-golden-1',
      contextHealth: 'HEALTHY',
      event: {
        id: 'evt-missing-id-1',
        event_class: 'AUTHENTICATION',
        outcome: 'FAILURE',
        severity: 'HIGH',
        normalized_payload: {},
      } as any,
      identity: null as any,
      configuration: {},
    };
    const res = suspiciousLogin.evaluate(input);
    expect(res.incompleteData).toBe(true);
    expect(res.result).not.toBe('NO_MATCH');
  });

  it('returns NO_MATCH for non-cloud events on CloudPrivilegeEscalationRule', () => {
    const input: DetectionInput = {
      tenantId: 'tenant-golden-1',
      contextHealth: 'HEALTHY',
      event: {
        id: 'evt-noncloud-1',
        event_class: 'NETWORK_ACTIVITY',
        outcome: 'SUCCESS',
        normalized_payload: {},
      } as any,
      configuration: {},
    };
    const res = cloudPrivEsc.evaluate(input);
    expect(res.result).toBe('NO_MATCH');
  });

  it('is 100% deterministic across repeated replay evaluations of the same fixture', () => {
    const fixture: DetectionInput = {
      tenantId: 'tenant-golden-1',
      contextHealth: 'HEALTHY',
      event: {
        id: 'evt-replay-1',
        event_class: 'CLOUD_AUDIT',
        outcome: 'SUCCESS',
        severity: 'HIGH',
        normalized_payload: {
          action: 'AttachRolePolicy',
          policy_arn: 'arn:aws:iam::aws:policy/AdministratorAccess',
        },
      } as any,
      configuration: {},
    };

    const run1 = cloudPrivEsc.evaluate(fixture);
    const run2 = cloudPrivEsc.evaluate(fixture);
    expect(run1).toEqual(run2);
  });
});
