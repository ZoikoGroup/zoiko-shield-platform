import { LiveActionExecutorService } from './live-action-executor.service';

describe('Batch 2 — E08: Ambiguous Provider Timeout Becomes UNKNOWN (No Blind Retry)', () => {
  it('returns status UNKNOWN with reconciliationRequired=true, retryAllowed=false and invokes adapter exactly once', async () => {
    const dualCustody = {
      consumeForExecution: jest.fn().mockResolvedValue(undefined),
    } as any;
    const gcpCloudArmor = {
      blockIp: jest.fn().mockRejectedValue(
        Object.assign(new Error('Provider request timed out'), {
          code: 'ETIMEDOUT',
        }),
      ),
    } as any;
    const noop = {} as any;

    const executor = new LiveActionExecutorService(
      dualCustody,
      gcpCloudArmor,
      noop,
      noop,
      noop,
      noop,
    );

    const receipt = await executor.executeAction({
      tenantId: 'tenant-alpha',
      actionType: 'BLOCK_PERIMETER_IP',
      targetRef: '203.0.113.42',
      authorityLevel: 'R2',
      isSimulation: false,
      approval: { quorumId: 'q-1', proposalId: 'p-1' } as any,
    });

    expect(gcpCloudArmor.blockIp).toHaveBeenCalledTimes(1);
    expect(receipt.status).toBe('UNKNOWN');
    expect(receipt.observedEffect.ambiguousTimeout).toBe(true);
    expect(receipt.observedEffect.reconciliationRequired).toBe(true);
    expect(receipt.observedEffect.retryAllowed).toBe(false);
  });
});
