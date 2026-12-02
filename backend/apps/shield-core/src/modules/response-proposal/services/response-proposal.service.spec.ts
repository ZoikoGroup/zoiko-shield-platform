import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ResponseProposalService } from './response-proposal.service';

describe('ResponseProposalService tenant PEP', () => {
  it('binds proposal lookup to both resource ID and authoritative tenant', async () => {
    const prisma = {
      actionProposal: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    const service = new ResponseProposalService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(service.getById('tenant-a', 'proposal-b')).rejects.toThrow(
      NotFoundException,
    );
    expect(prisma.actionProposal.findFirst).toHaveBeenCalledWith({
      where: { id: 'proposal-b', tenant_id: 'tenant-a' },
    });
  });

  it('partitions case proposal lists by tenant in the database query', async () => {
    const prisma = {
      actionProposal: {
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    const service = new ResponseProposalService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await service.listForCase('tenant-a', 'case-1');

    expect(prisma.actionProposal.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenant_id: 'tenant-a', case_id: 'case-1' },
        orderBy: { created_at: 'desc' },
        // Who decided it, and when, travels with each proposal.
        include: {
          approvals: expect.objectContaining({
            select: expect.objectContaining({ approver_id: true, approved_at: true }),
          }),
        },
      }),
    );
  });

  it('lists a whole tenant\'s proposals, scoped to that tenant and capped', async () => {
    const prisma = { actionProposal: { findMany: jest.fn().mockResolvedValue([]) } };
    const service = new ResponseProposalService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await service.listForTenant('tenant-a');
    await service.listForTenant('tenant-a', 9999);

    const [first, second] = prisma.actionProposal.findMany.mock.calls.map(
      (c: unknown[]) => c[0] as { where: unknown; take: number },
    );
    expect(first.where).toEqual({ tenant_id: 'tenant-a' });
    expect(first.take).toBe(100);
    expect(second.take).toBe(200);
  });

  it('refuses to let the proposer approve their own response action (four-eyes)', async () => {
    const evaluate = jest.fn();
    const prisma = {
      actionProposal: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'p1',
          tenant_id: 'tenant-a',
          status: 'PROPOSED',
          requested_by: 'analyst-1',
        }),
      },
    };
    const service = new ResponseProposalService(
      prisma as never,
      {} as never,
      {} as never,
      { evaluate } as never,
      {} as never,
    );

    await expect(
      service.approve({
        tenantId: 'tenant-a',
        proposalId: 'p1',
        approverId: 'analyst-1',
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(evaluate).not.toHaveBeenCalled();
  });

  it('lets a tenant owner approve their own response action', async () => {
    const TENANT = '11111111-1111-4111-8111-111111111111';
    const OWNER = '22222222-2222-4222-8222-222222222222';
    const evaluate = jest.fn().mockResolvedValue({ decision: 'DENY' });
    const prisma = {
      actionProposal: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'p1',
          tenant_id: TENANT,
          status: 'PROPOSED',
          requested_by: OWNER,
        }),
      },
      $queryRawUnsafe: jest.fn().mockResolvedValue([{ count: BigInt(1) }]),
    };
    const service = new ResponseProposalService(
      prisma as never,
      {} as never,
      {} as never,
      { evaluate } as never,
      {} as never,
    );

    // Past the four-eyes check, the ordinary authorization decision still applies.
    await service
      .approve({ tenantId: TENANT, proposalId: 'p1', approverId: OWNER })
      .catch(() => undefined);
    expect(evaluate).toHaveBeenCalled();
  });

  it('records who rejected a response action, and why, through the case timeline service', async () => {
    const prisma = {
      actionProposal: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'p1',
          case_id: 'case-1',
          action_type: 'DISABLE_USER_ACCOUNT',
          status: 'PROPOSED',
        }),
        update: jest.fn().mockReturnValue('update-op'),
      },
      outboxEvent: { create: jest.fn().mockReturnValue('outbox-op') },
      // This module never writes the case timeline table itself.
      caseTimelineEntry: { create: jest.fn() },
      $transaction: jest.fn().mockResolvedValue([{ id: 'p1', status: 'REJECTED' }]),
    };
    const caseTimeline = { append: jest.fn().mockResolvedValue({}) };
    const service = new ResponseProposalService(
      prisma as never,
      { build: jest.fn().mockReturnValue({}) } as never,
      {} as never,
      {} as never,
      caseTimeline as never,
    );

    await service.reject({
      tenantId: 'tenant-a',
      proposalId: 'p1',
      actorId: 'user-9',
      reason: 'Not needed',
    });

    expect(caseTimeline.append).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-a',
        caseId: 'case-1',
        actorId: 'user-9',
        summary: 'Not needed',
        title: 'Response action rejected: DISABLE_USER_ACCOUNT',
      }),
    );
    expect(prisma.caseTimelineEntry.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).toHaveBeenCalledWith(['update-op', 'outbox-op']);
  });

  it('still rejects when the timeline note cannot be written', async () => {
    const prisma = {
      actionProposal: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'p1',
          case_id: 'case-1',
          action_type: 'ISOLATE_ENDPOINT',
          status: 'PROPOSED',
        }),
        update: jest.fn().mockReturnValue('update-op'),
      },
      outboxEvent: { create: jest.fn().mockReturnValue('outbox-op') },
      $transaction: jest.fn().mockResolvedValue([{ id: 'p1', status: 'REJECTED' }]),
    };
    const service = new ResponseProposalService(
      prisma as never,
      { build: jest.fn().mockReturnValue({}) } as never,
      {} as never,
      {} as never,
      { append: jest.fn().mockRejectedValue(new Error('timeline down')) } as never,
    );

    await expect(
      service.reject({ tenantId: 't', proposalId: 'p1', actorId: 'u', reason: 'no' }),
    ).resolves.toEqual({ id: 'p1', status: 'REJECTED' });
  });

  it('refuses to reject a proposal that has already been decided', async () => {
    for (const status of ['APPROVED', 'REJECTED', 'EXPIRED']) {
      const prisma = {
        actionProposal: {
          findFirst: jest.fn().mockResolvedValue({ id: 'p1', status }),
          update: jest.fn(),
        },
        $transaction: jest.fn(),
      };
      const service = new ResponseProposalService(
        prisma as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );

      await expect(
        service.reject({
          tenantId: 'tenant-a',
          proposalId: 'p1',
          actorId: 'user-9',
          reason: 'changed my mind',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    }
  });
});
