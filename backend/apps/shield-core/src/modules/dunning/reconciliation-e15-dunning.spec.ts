import { DunningService } from './dunning.service';

describe('Reconciliation E15: Durable Safe-Continuity Holds Across Restarts', () => {
  it('persists SAFE_CONTINUITY_HOLD to Postgres and blocks advanceDunning on a fresh instance after restart', async () => {
    const storedRows: any[] = [];
    const dunningCase = {
      id: 'dc-1',
      contract_id: 'contract-1',
      dunning_policy_id: 'pol-1',
      status: 'ACTIVE',
      triggered_at: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000),
      last_action_at: new Date(),
    };

    const prisma = {
      dunningCase: {
        create: jest.fn(async ({ data }: any) => {
          const row = { id: `hold-${storedRows.length + 1}`, created_at: new Date(), ...data };
          storedRows.push(row);
          return row;
        }),
        findFirst: jest.fn(async ({ where }: any) => {
          return (
            storedRows.find(
              (r) =>
                r.contract_id === where.contract_id &&
                r.status === where.status,
            ) || null
          );
        }),
        findUnique: jest.fn(async () => dunningCase),
      },
      dunningPolicy: {
        findUniqueOrThrow: jest.fn(async () => ({
          id: 'pol-1',
          restrict_after_days: 14,
          suspend_after_days: 30,
          terminate_after_days: 60,
        })),
      },
    } as any;

    const contractService = {
      getContractById: jest.fn(async () => ({
        id: 'contract-1',
        status: 'PAST_DUE',
      })),
      transitionState: jest.fn(),
    } as any;

    const policyService = {} as any;

    // Instance 1 grants durable safe-continuity hold
    const instance1 = new DunningService(prisma, contractService, policyService);
    await instance1.grantSafeContinuityDurable('contract-1', {
      incidentId: 'INC-2026-001',
      reason: 'Active P1 containment',
      ttlHours: 72,
      authorizedBy: 'ciso@example.com',
    });

    // Instance 2 simulates a fresh process after restart (empty in-memory Map)
    const instance2 = new DunningService(prisma, contractService, policyService);
    const result = await instance2.advanceDunning('dc-1');

    expect(result.advanced).toBe(false);
    expect((result as any).reason).toBe('SAFE_CONTINUITY_HOLD_ACTIVE');
    expect(contractService.transitionState).not.toHaveBeenCalled();
  });
});
