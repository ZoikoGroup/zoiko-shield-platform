import { ForbiddenException } from '@nestjs/common';
import { DualCustodyQuorumService } from '../dual-custody/dual-custody-quorum.service';
import { DualCustodyApprovalsService } from '../approvals/dual-custody-approvals.service';

describe('Reconciliation R12 & R13: Dual-Custody Persistence & Secret Fail-Closed', () => {
  const originalEnv = process.env;

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('R13: rejects missing DUAL_CUSTODY_SECRET_KEY in staging/non-test environments (no hardcoded fallback)', () => {
    process.env = { ...originalEnv, NODE_ENV: 'staging' };
    delete process.env.DUAL_CUSTODY_SECRET_KEY;
    expect(() => new DualCustodyQuorumService({} as any)).toThrow(
      /DUAL_CUSTODY_SECRET_KEY/,
    );
  });

  it('R12: blocks in-memory DualCustodyApprovalsService in production', () => {
    process.env = { ...originalEnv, NODE_ENV: 'production' };
    const svc = new DualCustodyApprovalsService();
    expect(() =>
      svc.initiateApproval(
        'tenant-a',
        'cmd-1',
        'ISOLATE_HOST',
        'host-1',
        'R2',
        'user-1',
        'SOC_ANALYST',
      ),
    ).toThrow(ForbiddenException);
  });
});
