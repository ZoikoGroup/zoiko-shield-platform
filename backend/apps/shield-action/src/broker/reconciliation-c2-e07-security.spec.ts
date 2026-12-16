import { BadRequestException, ForbiddenException } from '@nestjs/common';
import * as crypto from 'crypto';
import { SignedCommandBrokerService } from './signed-command-broker.service';
import {
  canonicalCommandPayload,
  type CommandSigningPayload,
  type GovernedCommandSigner,
} from '../command-signing/command-signer.interface';
import { LiveActionExecutorService } from '../executors/live-action-executor.service';
import { DualCustodyApprovalsService } from '../approvals/dual-custody-approvals.service';
import { TwoManRuleService } from '../approval/two-man-rule.service';
import { DevSimulationSigner } from '../command-signing/dev-simulation-signer.service';

function makeTestSigner(): GovernedCommandSigner {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  return {
    async sign(payload: CommandSigningPayload) {
      const sig = crypto
        .sign(null, Buffer.from(canonicalCommandPayload(payload), 'utf8'), privateKey)
        .toString('hex');
      return {
        signature: sig,
        signingKeyId: 'test-key-1',
        publicKey: pubPem,
        algorithm: 'Ed25519',
      };
    },
    async verify(payload: CommandSigningPayload, signature: string, pub: string) {
      try {
        return crypto.verify(
          null,
          Buffer.from(canonicalCommandPayload(payload), 'utf8'),
          pub,
          Buffer.from(signature, 'hex'),
        );
      } catch {
        return false;
      }
    },
    async publicKey() {
      return {
        signingKeyId: 'test-key-1',
        publicKey: pubPem,
        algorithm: 'Ed25519',
      };
    },
  };
}

describe('Master Reconciliation C2 Security Tests — E07, E08, R12, R13', () => {
  const originalEnv = process.env;

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('E07: SignedCommandBrokerService enforces freeze, does not burn nonce on invalid signature, and prevents replay', async () => {
    const signer = makeTestSigner();
    const freezeController = {
      isFrozen: jest.fn().mockResolvedValue({ frozen: false }),
    } as any;
    const broker = new SignedCommandBrokerService(signer, freezeController);

    const cmd = await broker.createSignedCommand(
      'tenant-a',
      'ISOLATE_ENDPOINT',
      'host-01',
      'R2',
      'appr-1',
      'pol-v1',
      300,
      'SIMULATION',
      { parameterDigest: 'sha256:params', entitlementVersion: 'ent-v2' },
    );

    // 1. Tampered signature must fail WITHOUT burning the legitimate nonce
    const forgedReceipt = await broker.dispatchGovernedCommand({
      ...cmd,
      signature: '00'.repeat(64),
    });
    expect(forgedReceipt.executionStatus).toBe('REJECTED_VALIDATION_FAILURE');

    // 2. Active freeze must block legitimate signed command WITHOUT burning nonce
    freezeController.isFrozen.mockResolvedValueOnce({
      frozen: true,
      reason: 'TENANT freeze active: incident drill',
    });
    const frozenReceipt = await broker.dispatchGovernedCommand(cmd);
    expect(frozenReceipt.executionStatus).toBe('REJECTED_FROZEN_TENANT');

    // 3. Unfrozen valid command succeeds once
    const okReceipt = await broker.dispatchGovernedCommand(cmd);
    expect(okReceipt.executionStatus).toBe('EXECUTED_SUCCESSFULLY');

    // 4. Replaying the exact same command is rejected with REJECTED_REPLAY_NONCE
    const replayReceipt = await broker.dispatchGovernedCommand(cmd);
    expect(replayReceipt.executionStatus).toBe('REJECTED_REPLAY_NONCE');
  });

  it('E07/E08: LiveActionExecutorService defaults to simulation, enforces freeze before live dispatch, and fails closed on unknown action', async () => {
    const dualCustody = { consumeForExecution: jest.fn() } as any;
    const noop = {} as any;
    const freezeController = {
      isFrozen: jest
        .fn()
        .mockResolvedValue({ frozen: true, reason: 'GLOBAL freeze active' }),
    } as any;
    const executor = new LiveActionExecutorService(
      dualCustody,
      noop,
      noop,
      noop,
      noop,
      noop,
      freezeController,
    );

    // Omitting isSimulation defaults to SIMULATION (fail-safe)
    const simReceipt = await executor.executeAction({
      tenantId: 'tenant-a',
      actionType: 'BLOCK_PERIMETER_IP',
      targetRef: '203.0.113.9',
      authorityLevel: 'R2',
    });
    expect(simReceipt.status).toBe('SIMULATED');

    // Live dispatch while tenant is frozen throws ForbiddenException before dualCustody or provider call
    await expect(
      executor.executeAction({
        tenantId: 'tenant-a',
        actionType: 'BLOCK_PERIMETER_IP',
        targetRef: '203.0.113.9',
        authorityLevel: 'R2',
        isSimulation: false,
      }),
    ).rejects.toThrow(ForbiddenException);

    // Unknown actionType fails closed with BadRequestException
    await expect(
      executor.executeAction({
        tenantId: 'tenant-a',
        actionType: 'UNKNOWN_DANGEROUS_ACTION' as any,
        targetRef: 'x',
        authorityLevel: 'R2',
        isSimulation: true,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('R12/R13: All in-memory approval methods and DevSimulationSigner.verify fail closed in production', () => {
    process.env = { ...originalEnv, NODE_ENV: 'production', TWO_MAN_SIGNING_KEY: 'prod-test-key' };

    const approvals = new DualCustodyApprovalsService();
    expect(() => approvals.approveRequest('appr-1', 'u2', 'ADMIN')).toThrow(ForbiddenException);
    expect(() => approvals.validateExecutionAuthority('appr-1')).toThrow(ForbiddenException);

    const twoMan = new TwoManRuleService();
    expect(() => twoMan.rejectTicket('t1', 'tk1', 'u2', 'no')).toThrow(ForbiddenException);
    expect(() => twoMan.getTicket('t1', 'tk1')).toThrow(ForbiddenException);
    expect(() => twoMan.validateDualAuthorization('t1', 'tk1', 'p1')).toThrow(ForbiddenException);

    const devSigner = new DevSimulationSigner();
    expect(() =>
      devSigner.verify(
        { tenantId: 't1', actionCommandId: 'c1', nonce: 'n1', payload: {} },
        'dev-sim:deadbeef',
      ),
    ).toThrow(/prohibited in production/i);
  });
});
