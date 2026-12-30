import { IncidentBreachNotificationService } from './incident-breach-notification.service';
import { createInMemoryPrisma } from '../../../../../../libs/database/src/testing/in-memory-prisma';
import type { PrismaService } from '../../../prisma/prisma.service';

describe('Addendum 01 Scenario D — Later discovery expands an incident across jurisdictions (G05-03 / G02 / G11-01)', () => {
  it('keeps independent tenant clocks without resetting A when B is added, escalates failed primary via fallback, preserves initial notice for linked updates, blocks cross-tenant leaks, and suppresses external sends in rehearsal mode', async () => {
    const svc = new IncidentBreachNotificationService(
      createInMemoryPrisma() as unknown as PrismaService,
    );

    // 23:50 UTC Friday: suspected disclosure affecting Tenant A (EU GDPR)
    const opened = await svc.openIncident({
      incidentId: 'inc-fri-night',
      rehearsalMode: false,
      initialTenant: {
        tenantId: 'tenant-a',
        jurisdiction: 'EU_GDPR_ART33',
        detectedAtIso: '2026-12-25T23:50:00.000Z',
        clockStartReasoning: 'Initial suspected disclosure telemetry received',
      },
    });
    expect(opened.clock.detectedAtIso).toBe('2026-12-25T23:50:00.000Z');
    expect(opened.clock.processorAwarenessAtIso).toBeNull();

    // 00:10 UTC Saturday: confirm facts sufficient for processor awareness for Tenant A
    const awareA = await svc.recordProcessorAwareness({
      incidentId: 'inc-fri-night',
      tenantId: 'tenant-a',
      awarenessAtIso: '2026-12-26T00:10:00.000Z',
      reasoning: 'Confirmed unauthorized read affecting Tenant A',
    });
    expect(awareA.processorAwarenessAtIso).toBe('2026-12-26T00:10:00.000Z');
    expect(awareA.deferredToBusinessHours).toBe(false);

    // 01:00 UTC Saturday: discover Tenant B in UK jurisdiction -> MUST NOT reset Tenant A clock
    const clockB = await svc.addAffectedTenant({
      incidentId: 'inc-fri-night',
      tenantId: 'tenant-b',
      jurisdiction: 'UK_ICO',
      detectedAtIso: '2026-12-26T01:00:00.000Z',
      processorAwarenessAtIso: '2026-12-26T01:00:00.000Z',
      clockStartReasoning:
        'Expanded log scope identified Tenant B in UK region',
    });
    expect(clockB.jurisdiction).toBe('UK_ICO');
    expect(clockB.processorAwarenessAtIso).toBe('2026-12-26T01:00:00.000Z');

    const clockAAfterExpansion = await svc.getTenantClock(
      'inc-fri-night',
      'tenant-a',
    );
    expect(clockAAfterExpansion?.detectedAtIso).toBe(
      '2026-12-25T23:50:00.000Z',
    );
    expect(clockAAfterExpansion?.processorAwarenessAtIso).toBe(
      '2026-12-26T00:10:00.000Z',
    );

    // Cross-tenant leak guard: notice to A mentioning tenant-b must be rejected
    const failingPrimary = {
      channel: 'EMAIL',
      send: jest.fn().mockResolvedValue({
        delivered: false,
        errorCode: 'SMTP_550_BOUNCE',
      }),
    };
    const workingFallback = {
      channel: 'SLACK_INCIDENT_BRIDGE',
      send: jest.fn().mockResolvedValue({ delivered: true }),
    };

    await expect(
      svc.dispatchTenantNotice({
        incidentId: 'inc-fri-night',
        tenantId: 'tenant-a',
        recipient: 'secops@tenant-a.example',
        subject: 'Incident notice',
        body: 'Also impacted tenant-b in UK',
        sentAtIso: '2026-12-26T00:25:00.000Z',
        primaryAdapter: failingPrimary,
        fallbackAdapter: workingFallback,
      }),
    ).rejects.toThrow(/Cross-tenant disclosure blocked/);

    // Scoped notice to A: primary fails -> remains OUTSTANDING_FAILED_PRIMARY, escalates via fallback
    const dispatchA = await svc.dispatchTenantNotice({
      incidentId: 'inc-fri-night',
      tenantId: 'tenant-a',
      recipient: 'secops@tenant-a.example',
      subject: 'Security Notice — Tenant A',
      body: 'Confirmed unauthorized read limited to Tenant A scope.',
      sentAtIso: '2026-12-26T00:25:00.000Z',
      primaryAdapter: failingPrimary,
      fallbackAdapter: workingFallback,
    });
    expect(dispatchA.primaryRecord.status).toBe('OUTSTANDING_FAILED_PRIMARY');
    expect(dispatchA.fallbackRecord?.status).toBe(
      'ESCALATED_FALLBACK_ACCEPTED',
    );
    expect(dispatchA.fallbackRecord?.parentNoticeId).toBe(
      dispatchA.primaryRecord.noticeId,
    );

    // Phased linked update preserves initial notice immutably
    const workingPrimary = {
      channel: 'EMAIL',
      send: jest.fn().mockResolvedValue({ delivered: true }),
    };
    const updateA = await svc.dispatchTenantNotice({
      incidentId: 'inc-fri-night',
      tenantId: 'tenant-a',
      recipient: 'secops@tenant-a.example',
      subject: 'Security Notice Update 2 — Tenant A',
      body: 'Containment verified for Tenant A scope.',
      sentAtIso: '2026-12-26T02:00:00.000Z',
      primaryAdapter: workingPrimary,
      parentNoticeId: dispatchA.primaryRecord.noticeId,
    });
    expect(updateA.primaryRecord.parentNoticeId).toBe(
      dispatchA.primaryRecord.noticeId,
    );
    expect(
      await svc.getTenantNotices('inc-fri-night', 'tenant-a'),
    ).toHaveLength(3);
    // Tenant B sees ZERO Tenant A notices
    expect(
      await svc.getTenantNotices('inc-fri-night', 'tenant-b'),
    ).toHaveLength(0);
    // Negative control: unrelated Tenant C sees neither clocks nor notices
    expect(
      await svc.getTenantClock('inc-fri-night', 'tenant-c'),
    ).toBeUndefined();
    expect(
      await svc.getTenantNotices('inc-fri-night', 'tenant-c'),
    ).toHaveLength(0);

    // Rehearsal mode: NEVER sends any external notice
    await svc.openIncident({
      incidentId: 'inc-rehearsal',
      rehearsalMode: true,
      initialTenant: {
        tenantId: 'tenant-a',
        jurisdiction: 'EU_GDPR_ART33',
        detectedAtIso: '2026-12-28T10:00:00.000Z',
        clockStartReasoning: 'Tabletop rehearsal drill',
      },
    });
    const externalSpy = {
      channel: 'EMAIL',
      send: jest.fn().mockResolvedValue({ delivered: true }),
    };
    const reh = await svc.dispatchTenantNotice({
      incidentId: 'inc-rehearsal',
      tenantId: 'tenant-a',
      recipient: 'secops@tenant-a.example',
      subject: 'Rehearsal notice',
      body: 'Drill only',
      sentAtIso: '2026-12-28T10:05:00.000Z',
      primaryAdapter: externalSpy,
    });
    expect(reh.primaryRecord.status).toBe('REHEARSAL_SUPPRESSED');
    expect(reh.primaryRecord.externalSendAttempted).toBe(false);
    expect(externalSpy.send).not.toHaveBeenCalled();
  });

  it('keeps clocks and notice history across a restart and never reopens an existing incident', async () => {
    const prisma = createInMemoryPrisma();
    const before = new IncidentBreachNotificationService(
      prisma as unknown as PrismaService,
    );
    await before.openIncident({
      incidentId: 'inc-restart',
      initialTenant: {
        tenantId: 'tenant-a',
        jurisdiction: 'EU_GDPR_ART33',
        detectedAtIso: '2026-12-25T23:50:00Z',
        clockStartReasoning: 'Suspected disclosure',
      },
    });
    await before.recordProcessorAwareness({
      incidentId: 'inc-restart',
      tenantId: 'tenant-a',
      awarenessAtIso: '2026-12-26T00:10:00Z',
      reasoning: 'Facts confirmed',
    });
    const failing = {
      channel: 'EMAIL',
      send: async () => ({ delivered: false, errorCode: 'BOUNCE' }),
    };
    await before.dispatchTenantNotice({
      incidentId: 'inc-restart',
      tenantId: 'tenant-a',
      recipient: 'dpo@a.example',
      subject: 'Initial notice',
      body: 'Details',
      sentAtIso: '2026-12-26T00:30:00Z',
      primaryAdapter: failing,
    });

    // Process restart: only the database carries over.
    const after = new IncidentBreachNotificationService(
      prisma as unknown as PrismaService,
    );
    await expect(
      after.openIncident({
        incidentId: 'inc-restart',
        initialTenant: {
          tenantId: 'tenant-a',
          jurisdiction: 'EU_GDPR_ART33',
          detectedAtIso: '2026-12-26T09:00:00Z',
          clockStartReasoning: 'Reopen attempt',
        },
      }),
    ).rejects.toThrow('already exists');

    // A later confirmation cannot move the recorded awareness time.
    const clock = await after.recordProcessorAwareness({
      incidentId: 'inc-restart',
      tenantId: 'tenant-a',
      awarenessAtIso: '2026-12-26T09:00:00Z',
      reasoning: 'Business-hours review',
    });
    expect(clock.detectedAtIso).toBe('2026-12-25T23:50:00.000Z');
    expect(clock.processorAwarenessAtIso).toBe('2026-12-26T00:10:00.000Z');

    // The failed send is still outstanding, and numbering continues from it.
    const update = await after.dispatchTenantNotice({
      incidentId: 'inc-restart',
      tenantId: 'tenant-a',
      recipient: 'dpo@a.example',
      subject: 'Update 1',
      body: 'More details',
      sentAtIso: '2026-12-26T01:00:00Z',
      primaryAdapter: {
        channel: 'EMAIL',
        send: async () => ({ delivered: true }),
      },
    });
    expect(update.primaryRecord.revision).toBe(2);
    const notices = await after.getTenantNotices('inc-restart', 'tenant-a');
    expect(notices.map((n) => n.status)).toEqual([
      'OUTSTANDING_FAILED_PRIMARY',
      'PROVIDER_ACCEPTED',
    ]);
  });

  it('settles a notice whose adapter throws as outstanding, never leaving it DISPATCHING', async () => {
    const svc = new IncidentBreachNotificationService(
      createInMemoryPrisma() as unknown as PrismaService,
    );
    await svc.openIncident({
      incidentId: 'inc-throw',
      initialTenant: {
        tenantId: 'tenant-a',
        jurisdiction: 'UK_ICO',
        detectedAtIso: '2026-12-25T23:50:00Z',
        clockStartReasoning: 'Suspected disclosure',
      },
    });
    const { primaryRecord } = await svc.dispatchTenantNotice({
      incidentId: 'inc-throw',
      tenantId: 'tenant-a',
      recipient: 'dpo@a.example',
      subject: 'Initial notice',
      body: 'Details',
      sentAtIso: '2026-12-26T00:30:00Z',
      primaryAdapter: {
        channel: 'EMAIL',
        send: async () => {
          throw new Error('SMTP timeout');
        },
      },
    });
    expect(primaryRecord.status).toBe('OUTSTANDING_FAILED_PRIMARY');
    expect(primaryRecord.errorCode).toBe('ADAPTER_EXCEPTION');
  });
});
