import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../../prisma/prisma.service';

export type BreachJurisdiction =
  'EU_GDPR_ART33' | 'UK_ICO' | 'US_FEDERAL' | 'OTHER';

export interface TenantIncidentClockLedger {
  tenantId: string;
  jurisdiction: BreachJurisdiction;
  detectedAtIso: string;
  processorAwarenessAtIso: string | null;
  customerNotifiedAtIso: string | null;
  supportEscalatedAtIso: string | null;
  clockStartReasoning: string;
  delayReasoning: string | null;
  deferredToBusinessHours: false;
}

export interface IncidentNoticeDeliveryRecord {
  noticeId: string;
  incidentId: string;
  tenantId: string;
  parentNoticeId: string | null;
  revision: number;
  channel: string;
  subject: string;
  body: string;
  status:
    | 'DISPATCHING'
    | 'DELIVERED'
    | 'PROVIDER_ACCEPTED'
    | 'OUTSTANDING_FAILED_PRIMARY'
    | 'ESCALATED_FALLBACK_ACCEPTED'
    | 'REHEARSAL_SUPPRESSED';
  sentAtIso: string;
  externalSendAttempted: boolean;
  errorCode?: string;
}

export interface NoticeChannelAdapter {
  channel: string;
  send: (params: {
    tenantId: string;
    recipient: string;
    subject: string;
    body: string;
  }) => Promise<{ delivered: boolean; errorCode?: string }>;
}

type ClockRow = {
  tenant_id: string;
  jurisdiction: string;
  detected_at: Date;
  processor_awareness_at: Date | null;
  customer_notified_at: Date | null;
  support_escalated_at: Date | null;
  clock_start_reasoning: string;
  delay_reasoning: string | null;
};

type NoticeRow = {
  id: string;
  incident_id: string;
  tenant_id: string;
  parent_notice_id: string | null;
  revision: number;
  channel: string;
  subject: string;
  body: string;
  status: string;
  sent_at: Date;
  external_send_attempted: boolean;
  error_code: string | null;
};

/**
 * Addendum 01 Scenario D (G05-03 / G02 / G11-01) & §07 (GDPR Art. 33 / UK ICO):
 * Manages multi-tenant security incident expansion with strictly independent
 * clocks per tenant/jurisdiction, failed-send fallback escalation, immutable
 * initial notices with linked phased updates, strict per-tenant scope isolation,
 * and rehearsal-mode external-send suppression.
 *
 * State is durable: notification.BreachIncident (platform-wide, lists the
 * affected tenants), BreachTenantClock and BreachNoticeDelivery
 * (tenant-keyed). A notice row is reserved as DISPATCHING before the external
 * send and settled after it, so a send whose outcome was never recorded stays
 * visible as outstanding rather than vanishing with the process.
 */
@Injectable()
export class IncidentBreachNotificationService {
  private readonly logger = new Logger(IncidentBreachNotificationService.name);

  constructor(private readonly prisma: PrismaService) {}

  async openIncident(params: {
    incidentId?: string;
    rehearsalMode?: boolean;
    initialTenant: {
      tenantId: string;
      jurisdiction: BreachJurisdiction;
      detectedAtIso: string;
      clockStartReasoning: string;
    };
  }): Promise<{
    incidentId: string;
    rehearsalMode: boolean;
    clock: TenantIncidentClockLedger;
  }> {
    const incidentId = params.incidentId ?? `inc-${randomUUID()}`;
    const rehearsalMode = params.rehearsalMode ?? false;
    const tenantId = params.initialTenant.tenantId;
    const detectedAt = new Date(params.initialTenant.detectedAtIso);

    const clock = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.breachIncident.findUnique({
        where: { id: incidentId },
      });
      if (existing) {
        // Never reopen over an existing incident: that would reset its clocks.
        throw new ConflictException(`Incident '${incidentId}' already exists`);
      }
      await tx.breachIncident.create({
        data: {
          id: incidentId,
          rehearsal_mode: rehearsalMode,
          affected_tenant_ids: [tenantId],
          created_at: detectedAt,
        },
      });
      return tx.breachTenantClock.create({
        data: {
          tenant_id: tenantId,
          incident_id: incidentId,
          jurisdiction: params.initialTenant.jurisdiction,
          detected_at: detectedAt,
          clock_start_reasoning: params.initialTenant.clockStartReasoning,
        },
      });
    });

    return { incidentId, rehearsalMode, clock: this.toClock(clock) };
  }

  async recordProcessorAwareness(params: {
    incidentId: string;
    tenantId: string;
    awarenessAtIso: string;
    reasoning: string;
  }): Promise<TenantIncidentClockLedger> {
    await this.requireIncident(params.incidentId);
    const clock = await this.requireClock(params.incidentId, params.tenantId);
    // Preserve earliest awareness timestamp — never silently push forward once
    // confirmed. The null guard is in the UPDATE itself, so two concurrent
    // confirmations cannot both win.
    if (!clock.processor_awareness_at) {
      await this.prisma.breachTenantClock.updateMany({
        where: {
          incident_id: params.incidentId,
          tenant_id: params.tenantId,
          processor_awareness_at: null,
        },
        data: {
          processor_awareness_at: new Date(params.awarenessAtIso),
          clock_start_reasoning: `${clock.clock_start_reasoning}; awareness: ${params.reasoning}`,
        },
      });
    }
    return this.toClock(
      await this.requireClock(params.incidentId, params.tenantId),
    );
  }

  /**
   * Expand an incident when a later discovery adds another tenant (e.g. Tenant B
   * in a separate jurisdiction). Existing tenants' clocks remain completely immutable.
   */
  async addAffectedTenant(params: {
    incidentId: string;
    tenantId: string;
    jurisdiction: BreachJurisdiction;
    detectedAtIso: string;
    processorAwarenessAtIso?: string | null;
    clockStartReasoning: string;
  }): Promise<TenantIncidentClockLedger> {
    await this.requireIncident(params.incidentId);
    const clock = await this.prisma.$transaction(async (tx) => {
      const lockKey = `breach-incident:${params.incidentId}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey})::bigint)`;
      const existing = await tx.breachTenantClock.findUnique({
        where: {
          incident_id_tenant_id: {
            incident_id: params.incidentId,
            tenant_id: params.tenantId,
          },
        },
      });
      if (existing) return existing;
      const created = await tx.breachTenantClock.create({
        data: {
          tenant_id: params.tenantId,
          incident_id: params.incidentId,
          jurisdiction: params.jurisdiction,
          detected_at: new Date(params.detectedAtIso),
          processor_awareness_at: params.processorAwarenessAtIso
            ? new Date(params.processorAwarenessAtIso)
            : null,
          clock_start_reasoning: params.clockStartReasoning,
        },
      });
      await tx.breachIncident.update({
        where: { id: params.incidentId },
        data: { affected_tenant_ids: { push: params.tenantId } },
      });
      return created;
    });
    return this.toClock(clock);
  }

  /**
   * Dispatch a strictly tenant-scoped notice (or linked phased update) with
   * automatic approved-fallback escalation on primary delivery failure and
   * hard external-send suppression during rehearsal mode.
   */
  async dispatchTenantNotice(params: {
    incidentId: string;
    tenantId: string;
    recipient: string;
    subject: string;
    body: string;
    sentAtIso: string;
    primaryAdapter: NoticeChannelAdapter;
    fallbackAdapter?: NoticeChannelAdapter;
    parentNoticeId?: string | null;
    delayReasoning?: string | null;
  }): Promise<{
    primaryRecord: IncidentNoticeDeliveryRecord;
    fallbackRecord: IncidentNoticeDeliveryRecord | null;
  }> {
    const inc = await this.requireIncident(params.incidentId);
    await this.requireClock(params.incidentId, params.tenantId);

    // Cross-tenant disclosure guard: ensure no OTHER affected tenant ID appears in the payload
    const combinedPayload = `${params.subject}\n${params.body}`;
    for (const otherTenantId of inc.affected_tenant_ids) {
      if (
        otherTenantId !== params.tenantId &&
        combinedPayload.includes(otherTenantId)
      ) {
        throw new Error(
          `Cross-tenant disclosure blocked: notice for '${params.tenantId}' referenced another affected tenant '${otherTenantId}'`,
        );
      }
    }

    if (params.delayReasoning) {
      await this.updateClock(params.incidentId, params.tenantId, {
        delay_reasoning: params.delayReasoning,
      });
    }

    const sentAt = new Date(params.sentAtIso);

    // Rehearsal guard: NEVER send an external notice during rehearsal
    if (inc.rehearsal_mode) {
      const rehearsalRecord = await this.reserveNotice({
        incidentId: params.incidentId,
        tenantId: params.tenantId,
        parentNoticeId: params.parentNoticeId ?? null,
        channel: params.primaryAdapter.channel,
        subject: params.subject,
        body: params.body,
        sentAt,
        status: 'REHEARSAL_SUPPRESSED',
        externalSendAttempted: false,
      });
      return { primaryRecord: rehearsalRecord, fallbackRecord: null };
    }

    const reservedPrimary = await this.reserveNotice({
      incidentId: params.incidentId,
      tenantId: params.tenantId,
      parentNoticeId: params.parentNoticeId ?? null,
      channel: params.primaryAdapter.channel,
      subject: params.subject,
      body: params.body,
      sentAt,
      status: 'DISPATCHING',
      externalSendAttempted: true,
    });
    const primaryRes = await this.sendSafely(params.primaryAdapter, {
      tenantId: params.tenantId,
      recipient: params.recipient,
      subject: params.subject,
      body: params.body,
    });
    const primaryRecord = await this.settleNotice(
      reservedPrimary.noticeId,
      primaryRes.delivered ? 'PROVIDER_ACCEPTED' : 'OUTSTANDING_FAILED_PRIMARY',
      primaryRes.errorCode,
    );

    if (primaryRes.delivered) {
      await this.setClockOnce(
        params.incidentId,
        params.tenantId,
        'customer_notified_at',
        sentAt,
      );
      return { primaryRecord, fallbackRecord: null };
    }

    // Primary failed -> stays outstanding; escalate through approved secondary fallback
    let fallbackRecord: IncidentNoticeDeliveryRecord | null = null;
    if (params.fallbackAdapter) {
      const fallbackSubject = `[FALLBACK ESCALATION] ${params.subject}`;
      const reservedFallback = await this.reserveNotice({
        incidentId: params.incidentId,
        tenantId: params.tenantId,
        parentNoticeId: primaryRecord.noticeId,
        channel: params.fallbackAdapter.channel,
        subject: fallbackSubject,
        body: params.body,
        sentAt,
        status: 'DISPATCHING',
        externalSendAttempted: true,
      });
      const fbRes = await this.sendSafely(params.fallbackAdapter, {
        tenantId: params.tenantId,
        recipient: params.recipient,
        subject: fallbackSubject,
        body: params.body,
      });
      fallbackRecord = await this.settleNotice(
        reservedFallback.noticeId,
        fbRes.delivered
          ? 'ESCALATED_FALLBACK_ACCEPTED'
          : 'OUTSTANDING_FAILED_PRIMARY',
        fbRes.errorCode,
      );
      await this.updateClock(params.incidentId, params.tenantId, {
        support_escalated_at: sentAt,
      });
      if (fbRes.delivered) {
        await this.setClockOnce(
          params.incidentId,
          params.tenantId,
          'customer_notified_at',
          sentAt,
        );
      }
    } else {
      this.logger.warn(
        `Incident '${params.incidentId}' notice for tenant '${params.tenantId}' failed primary channel and remains outstanding`,
      );
    }

    return { primaryRecord, fallbackRecord };
  }

  async getTenantClock(
    incidentId: string,
    tenantId: string,
  ): Promise<TenantIncidentClockLedger | undefined> {
    const clock = await this.findClock(incidentId, tenantId);
    return clock ? this.toClock(clock) : undefined;
  }

  async getTenantNotices(
    incidentId: string,
    tenantId: string,
  ): Promise<IncidentNoticeDeliveryRecord[]> {
    const rows = await this.prisma.breachNoticeDelivery.findMany({
      where: { incident_id: incidentId, tenant_id: tenantId },
      orderBy: { revision: 'asc' },
    });
    return rows.map((r) => this.toNotice(r));
  }

  /**
   * A thrown adapter error is a failed send, not a lost one: the reserved
   * notice is settled as outstanding instead of being left DISPATCHING.
   */
  private async sendSafely(
    adapter: NoticeChannelAdapter,
    message: {
      tenantId: string;
      recipient: string;
      subject: string;
      body: string;
    },
  ): Promise<{ delivered: boolean; errorCode?: string }> {
    try {
      return await adapter.send(message);
    } catch (error) {
      this.logger.warn(
        `Notice adapter '${adapter.channel}' threw: ${(error as Error).message}`,
      );
      return { delivered: false, errorCode: 'ADAPTER_EXCEPTION' };
    }
  }

  /** Insert a notice at the tenant's next revision, under a per-tenant lock. */
  private async reserveNotice(params: {
    incidentId: string;
    tenantId: string;
    parentNoticeId: string | null;
    channel: string;
    subject: string;
    body: string;
    sentAt: Date;
    status: IncidentNoticeDeliveryRecord['status'];
    externalSendAttempted: boolean;
  }): Promise<IncidentNoticeDeliveryRecord> {
    const row = await this.prisma.$transaction(async (tx) => {
      const lockKey = `breach-notice:${params.incidentId}:${params.tenantId}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey})::bigint)`;
      const priorCount = await tx.breachNoticeDelivery.count({
        where: { incident_id: params.incidentId, tenant_id: params.tenantId },
      });
      return tx.breachNoticeDelivery.create({
        data: {
          id: `ntc-${randomUUID()}`,
          incident_id: params.incidentId,
          tenant_id: params.tenantId,
          parent_notice_id: params.parentNoticeId,
          revision: priorCount + 1,
          channel: params.channel,
          subject: params.subject,
          body: params.body,
          status: params.status,
          sent_at: params.sentAt,
          external_send_attempted: params.externalSendAttempted,
        },
      });
    });
    return this.toNotice(row);
  }

  /** Record the send outcome on a reserved notice; content never changes. */
  private async settleNotice(
    noticeId: string,
    status: IncidentNoticeDeliveryRecord['status'],
    errorCode: string | undefined,
  ): Promise<IncidentNoticeDeliveryRecord> {
    const row = await this.prisma.breachNoticeDelivery.update({
      where: { id: noticeId },
      data: { status, error_code: errorCode ?? null },
    });
    return this.toNotice(row);
  }

  private async updateClock(
    incidentId: string,
    tenantId: string,
    data: { delay_reasoning?: string; support_escalated_at?: Date },
  ): Promise<void> {
    await this.prisma.breachTenantClock.updateMany({
      where: { incident_id: incidentId, tenant_id: tenantId },
      data,
    });
  }

  /** Set a clock timestamp only if it is still unset (guarded in the UPDATE). */
  private async setClockOnce(
    incidentId: string,
    tenantId: string,
    field: 'customer_notified_at',
    at: Date,
  ): Promise<void> {
    await this.prisma.breachTenantClock.updateMany({
      where: { incident_id: incidentId, tenant_id: tenantId, [field]: null },
      data: { [field]: at },
    });
  }

  private findClock(incidentId: string, tenantId: string) {
    return this.prisma.breachTenantClock.findUnique({
      where: {
        incident_id_tenant_id: { incident_id: incidentId, tenant_id: tenantId },
      },
    });
  }

  private async requireClock(incidentId: string, tenantId: string) {
    const clock = await this.findClock(incidentId, tenantId);
    if (!clock) {
      throw new Error(
        `Tenant '${tenantId}' is not attached to incident '${incidentId}'`,
      );
    }
    return clock;
  }

  private async requireIncident(incidentId: string) {
    const inc = await this.prisma.breachIncident.findUnique({
      where: { id: incidentId },
    });
    if (!inc) {
      throw new NotFoundException(`Incident '${incidentId}' not found`);
    }
    return inc;
  }

  private toClock(row: ClockRow): TenantIncidentClockLedger {
    return {
      tenantId: row.tenant_id,
      jurisdiction: row.jurisdiction as BreachJurisdiction,
      detectedAtIso: row.detected_at.toISOString(),
      processorAwarenessAtIso:
        row.processor_awareness_at?.toISOString() ?? null,
      customerNotifiedAtIso: row.customer_notified_at?.toISOString() ?? null,
      supportEscalatedAtIso: row.support_escalated_at?.toISOString() ?? null,
      clockStartReasoning: row.clock_start_reasoning,
      delayReasoning: row.delay_reasoning,
      deferredToBusinessHours: false,
    };
  }

  private toNotice(row: NoticeRow): IncidentNoticeDeliveryRecord {
    return Object.freeze({
      noticeId: row.id,
      incidentId: row.incident_id,
      tenantId: row.tenant_id,
      parentNoticeId: row.parent_notice_id,
      revision: row.revision,
      channel: row.channel,
      subject: row.subject,
      body: row.body,
      status: row.status as IncidentNoticeDeliveryRecord['status'],
      sentAtIso: row.sent_at.toISOString(),
      externalSendAttempted: row.external_send_attempted,
      ...(row.error_code ? { errorCode: row.error_code } : {}),
    });
  }
}
