import { NotFoundException } from '@nestjs/common';
import { ReconciliationService } from './reconciliation.service';
import { createInMemoryPrisma } from '../../../../libs/database/src/testing/in-memory-prisma';
import type { PrismaService } from '../prisma/prisma.service';
import { SimulationService } from '../simulation/simulation.service';
import { OutboxService } from '../outbox/outbox.service';
import { DispatcherService } from '../dispatcher/dispatcher.service';
import { DevSimulationSigner } from '../command-signing/dev-simulation-signer.service';
import type { ShieldCoreClient } from '../internal-client/shield-core.client';
import type { PolicyReauthorizationService } from '../policy/policy-reauthorization.service';
import type { ApprovalReauthorizationService } from '../approval/approval-reauthorization.service';
import type { FreezeControllerService } from '../freeze-controller/freeze-controller.service';
import type { RateControlService } from '../rate-control/rate-control.service';

type InMemoryPrisma = ReturnType<typeof createInMemoryPrisma>;

/** Seed an action command and its T0 receipt, as one provider write leaves them. */
async function seedCommand(
  prisma: InMemoryPrisma,
  tenantId: string,
  commandId: string,
  receiptId: string,
) {
  const db = prisma as unknown as PrismaService;
  await db.actionCommand.create({
    data: {
      id: commandId,
      tenant_id: tenantId,
      environment_id: 'env-1',
      proposal_id: 'prop-1',
      action_type: 'DISABLE_ACCOUNT',
      nonce: `nonce-${commandId}`,
      expires_at: new Date('2027-01-01T00:00:00Z'),
      correlation_id: commandId,
    },
  });
  await db.actionReceipt.create({
    data: {
      id: receiptId,
      tenant_id: tenantId,
      action_command_id: commandId,
      status: 'SIMULATED',
      correlation_id: commandId,
    },
  });
}

describe('Addendum 01 Scenario B — Provider reverses confirmed change & late T1 readback (G04-03 / G07-03 / G06-03)', () => {
  it('preserves T0 receipt, reopens exposure once on T2 reversal, rejects late T1 re-closure, flags ambiguous ordering UNRESOLVED, and triggers zero retries or reused approvals', async () => {
    const prisma = createInMemoryPrisma();
    await seedCommand(prisma, 'tenant-a', 'cmd-1', 'rcpt-t0');
    const svc = new ReconciliationService(prisma as unknown as PrismaService);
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
    });
    expect(t1.result).toBe('VERIFIED');
    expect(t1.exposureDirective).toBe('CONFIRMED_CLOSED');
    expect(t1.originalReceiptPreserved).toBe(true);
    expect(t1.providerWriteCallCount).toBe(1);
    expect(t1.singleProviderWriteHeld).toBe(true);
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
    });
    expect(ambiguous.result).toBe('UNRESOLVED');
    expect(ambiguous.exposureDirective).toBe('REQUEST_FRESH_OBSERVATION');

    // Negative control: unrelated tenant B tracker stays isolated
    expect(await svc.getObservationHistory('tenant-b', 'cmd-1')).toEqual([]);
    // Recording five observations wrote nothing to the provider.
    expect(prisma.tables.get('ActionReceipt')).toHaveLength(1);
    expect(ambiguous.providerWriteCallCount).toBe(1);
    const auditRows = prisma.tables.get('ActionReconciliation') ?? [];
    expect(auditRows).toHaveLength(5);
    expect(auditRows.every((r) => r.tenant_id === 'tenant-a')).toBe(true);
    expect(
      (await svc.getObservationHistory('tenant-a', 'cmd-1')).map(
        (h) => h.result,
      ),
    ).toEqual([
      'VERIFIED',
      'REVERSED',
      'REVERSED',
      'STALE_OBSERVATION_IGNORED',
      'UNRESOLVED',
    ]);
  });

  it('judges a late T1 against ordering recorded before a restart, so it still cannot re-close the exposure', async () => {
    const prisma = createInMemoryPrisma();
    await seedCommand(prisma, 'tenant-a', 'cmd-restart', 'rcpt-t0');
    const observation = (
      observationRevision: number,
      enabled: boolean,
      observedAt: string,
    ) => ({
      tenantId: 'tenant-a',
      actionCommandId: 'cmd-restart',
      actionReceiptId: 'rcpt-t0',
      exposureId: 'exp-1',
      expectedState: { userAccountEnabled: false },
      observedState: { userAccountEnabled: enabled },
      observationRevision,
      observedAt,
    });

    const before = new ReconciliationService(
      prisma as unknown as PrismaService,
    );
    await before.recordProviderObservation(
      observation(1, false, '2026-12-28T11:00:00Z'),
    );
    const t2 = await before.recordProviderObservation(
      observation(2, true, '2026-12-28T11:05:00Z'),
    );
    expect(t2.exposureDirective).toBe('REOPEN_EXPOSURE_ONCE');

    // Process restart (or another replica): only the database carries over.
    const after = new ReconciliationService(prisma as unknown as PrismaService);
    const lateT1 = await after.recordProviderObservation(
      observation(1, false, '2026-12-28T11:00:00Z'),
    );
    expect(lateT1.result).toBe('STALE_OBSERVATION_IGNORED');
    expect(lateT1.exposureDirective).toBe('NONE_CANNOT_RECLOSE');
    expect(lateT1.highestObservationRevision).toBe(2);
    expect(lateT1.observationHistoryCount).toBe(3);

    const t2Again = await after.recordProviderObservation(
      observation(2, true, '2026-12-28T11:05:00Z'),
    );
    expect(t2Again.exposureDirective).toBe('ALREADY_REOPENED_NOOP');
    expect(prisma.tables.get('ActionObservationTracker')).toHaveLength(1);
  });

  it('counts provider writes from the receipts the simulation path persists, not from the caller', async () => {
    const prisma = createInMemoryPrisma();
    const db = prisma as unknown as PrismaService;
    const dispatcher = new DispatcherService();
    const dispatch = jest.spyOn(dispatcher, 'dispatchSimulated');
    const simulation = new SimulationService(
      db,
      new OutboxService(),
      {
        getAuthorizationContext: async () => ({
          tenantId: 'tenant-a',
          environmentId: 'env-1',
          proposalId: 'prop-1',
          actionType: 'DISABLE_ACCOUNT',
          targetType: 'USER',
          targetId: 'user-42',
          authorityLevel: 'R2',
          policyVersion: '1.0',
          connectorCapability: 'idp',
          approval: { approvalId: 'appr-1' },
        }),
      } as unknown as ShieldCoreClient,
      {
        check: () => ({ allowed: true }),
      } as unknown as PolicyReauthorizationService,
      {
        check: () => ({ allowed: true }),
      } as unknown as ApprovalReauthorizationService,
      {
        isFrozen: async () => ({ frozen: false }),
      } as unknown as FreezeControllerService,
      {
        checkCeiling: async () => ({ allowed: true }),
      } as unknown as RateControlService,
      new DevSimulationSigner(),
      dispatcher,
    );

    // T0: one simulated provider write through the real pipeline.
    const t0 = await simulation.simulate('tenant-a', 'prop-1', 'corr-1');
    expect(t0.status).toBe('SIMULATED');
    const commandId = t0.actionCommandId as string;
    const receiptId = t0.actionReceiptId as string;

    const svc = new ReconciliationService(db);
    const observe = (rev: number, enabled: boolean) =>
      svc.recordProviderObservation({
        tenantId: 'tenant-a',
        actionCommandId: commandId,
        actionReceiptId: receiptId,
        exposureId: 'exp-1',
        expectedState: { userAccountEnabled: false },
        observedState: { userAccountEnabled: enabled },
        observationRevision: rev,
        observedAt: `2026-12-28T11:0${rev}:00Z`,
        // A caller claiming a count is ignored: the field is not part of the
        // input any more, and the service counts receipts itself.
        ...({ providerWriteCallCount: 0 } as object),
      });

    const t1 = await observe(1, false);
    const t2 = await observe(2, true);
    const lateT1 = await observe(1, false);

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(prisma.tables.get('ActionReceipt')).toHaveLength(1);
    for (const outcome of [t1, t2, lateT1]) {
      expect(outcome.providerWriteCallCount).toBe(1);
      expect(outcome.singleProviderWriteHeld).toBe(true);
      expect(outcome.automaticRetryTriggered).toBe(false);
    }
    expect(t2.exposureDirective).toBe('REOPEN_EXPOSURE_ONCE');
    expect(lateT1.exposureDirective).toBe('NONE_CANNOT_RECLOSE');
  });

  it('reports a second provider write for the same command instead of hiding it', async () => {
    const prisma = createInMemoryPrisma();
    await seedCommand(prisma, 'tenant-a', 'cmd-retry', 'rcpt-t0');
    const svc = new ReconciliationService(prisma as unknown as PrismaService);
    const observe = (rev: number) =>
      svc.recordProviderObservation({
        tenantId: 'tenant-a',
        actionCommandId: 'cmd-retry',
        actionReceiptId: 'rcpt-t0',
        exposureId: 'exp-1',
        expectedState: { userAccountEnabled: false },
        observedState: { userAccountEnabled: false },
        observationRevision: rev,
        observedAt: `2026-12-28T11:0${rev}:00Z`,
      });

    expect((await observe(1)).singleProviderWriteHeld).toBe(true);

    // Something retried the write outside this flow: a second receipt exists.
    await (prisma as unknown as PrismaService).actionReceipt.create({
      data: {
        id: 'rcpt-retry',
        tenant_id: 'tenant-a',
        action_command_id: 'cmd-retry',
        status: 'SIMULATED',
        correlation_id: 'cmd-retry',
      },
    });

    const after = await observe(2);
    expect(after.providerWriteCallCount).toBe(2);
    expect(after.singleProviderWriteHeld).toBe(false);
    const tracker = prisma.tables.get('ActionObservationTracker') ?? [];
    expect(tracker[0]?.provider_write_call_count).toBe(2);
  });

  it("rejects an observation whose receipt is not this tenant's command, and records nothing", async () => {
    const prisma = createInMemoryPrisma();
    await seedCommand(prisma, 'tenant-a', 'cmd-a', 'rcpt-a');
    await seedCommand(prisma, 'tenant-b', 'cmd-b', 'rcpt-b');
    const svc = new ReconciliationService(prisma as unknown as PrismaService);
    const base = {
      exposureId: 'exp-1',
      expectedState: { userAccountEnabled: false },
      observedState: { userAccountEnabled: false },
      observationRevision: 1,
      observedAt: '2026-12-28T11:01:00Z',
    };

    // Another tenant's receipt.
    await expect(
      svc.recordProviderObservation({
        ...base,
        tenantId: 'tenant-a',
        actionCommandId: 'cmd-a',
        actionReceiptId: 'rcpt-b',
      }),
    ).rejects.toThrow(NotFoundException);
    // Own receipt, but named under a command it does not belong to.
    await expect(
      svc.recordProviderObservation({
        ...base,
        tenantId: 'tenant-b',
        actionCommandId: 'cmd-a',
        actionReceiptId: 'rcpt-b',
      }),
    ).rejects.toThrow(NotFoundException);

    expect(prisma.tables.get('ActionReconciliation') ?? []).toHaveLength(0);
    expect(prisma.tables.get('ActionObservationTracker') ?? []).toHaveLength(0);
  });

  it('flags two conflicting non-matching observedState payloads at the same observationRevision as UNRESOLVED', async () => {
    const prisma = createInMemoryPrisma();
    await seedCommand(prisma, 'tenant-a', 'cmd-conflict', 'rcpt-t0');
    const svc = new ReconciliationService(prisma as unknown as PrismaService);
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
    });
    expect(conflict.result).toBe('UNRESOLVED');
    expect(conflict.exposureDirective).toBe('REQUEST_FRESH_OBSERVATION');
  });
});
