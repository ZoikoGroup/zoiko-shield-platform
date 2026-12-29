import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';

export type BreachJurisdiction =
  | 'EU_GDPR_ART33'
  | 'UK_ICO'
  | 'US_FEDERAL'
  | 'OTHER';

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

interface MultiTenantIncidentRecord {
  incidentId: string;
  rehearsalMode: boolean;
  createdAtIso: string;
  tenantClocks: Map<string, TenantIncidentClockLedger>;
  notices: IncidentNoticeDeliveryRecord[];
}

/**
 * Addendum 01 Scenario D (G05-03 / G02 / G11-01) & §07 (GDPR Art. 33 / UK ICO):
 * Manages multi-tenant security incident expansion with strictly independent
 * clocks per tenant/jurisdiction, failed-send fallback escalation, immutable
 * initial notices with linked phased updates, strict per-tenant scope isolation,
 * and rehearsal-mode external-send suppression.
 */
@Injectable()
export class IncidentBreachNotificationService {
  private readonly logger = new Logger(IncidentBreachNotificationService.name);
  private readonly incidents = new Map<string, MultiTenantIncidentRecord>();

  openIncident(params: {
    incidentId?: string;
    rehearsalMode?: boolean;
    initialTenant: {
      tenantId: string;
      jurisdiction: BreachJurisdiction;
      detectedAtIso: string;
      clockStartReasoning: string;
    };
  }): { incidentId: string; rehearsalMode: boolean; clock: TenantIncidentClockLedger } {
    const incidentId = params.incidentId ?? `inc-${randomUUID()}`;
    const clock: TenantIncidentClockLedger = {
      tenantId: params.initialTenant.tenantId,
      jurisdiction: params.initialTenant.jurisdiction,
      detectedAtIso: new Date(params.initialTenant.detectedAtIso).toISOString(),
      processorAwarenessAtIso: null,
      customerNotifiedAtIso: null,
      supportEscalatedAtIso: null,
      clockStartReasoning: params.initialTenant.clockStartReasoning,
      delayReasoning: null,
      deferredToBusinessHours: false,
    };

    const record: MultiTenantIncidentRecord = {
      incidentId,
      rehearsalMode: params.rehearsalMode ?? false,
      createdAtIso: clock.detectedAtIso,
      tenantClocks: new Map([[clock.tenantId, clock]]),
      notices: [],
    };
    this.incidents.set(incidentId, record);

    return { incidentId, rehearsalMode: record.rehearsalMode, clock: { ...clock } };
  }

  recordProcessorAwareness(params: {
    incidentId: string;
    tenantId: string;
    awarenessAtIso: string;
    reasoning: string;
  }): TenantIncidentClockLedger {
    const inc = this.requireIncident(params.incidentId);
    const clock = inc.tenantClocks.get(params.tenantId);
    if (!clock) {
      throw new Error(
        `Tenant '${params.tenantId}' is not attached to incident '${params.incidentId}'`,
      );
    }
    // Preserve earliest awareness timestamp — never silently push forward once confirmed
    if (!clock.processorAwarenessAtIso) {
      clock.processorAwarenessAtIso = new Date(params.awarenessAtIso).toISOString();
      clock.clockStartReasoning = `${clock.clockStartReasoning}; awareness: ${params.reasoning}`;
    }
    return { ...clock };
  }

  /**
   * Expand an incident when a later discovery adds another tenant (e.g. Tenant B
   * in a separate jurisdiction). Existing tenants' clocks remain completely immutable.
   */
  addAffectedTenant(params: {
    incidentId: string;
    tenantId: string;
    jurisdiction: BreachJurisdiction;
    detectedAtIso: string;
    processorAwarenessAtIso?: string | null;
    clockStartReasoning: string;
  }): TenantIncidentClockLedger {
    const inc = this.requireIncident(params.incidentId);
    if (inc.tenantClocks.has(params.tenantId)) {
      return { ...inc.tenantClocks.get(params.tenantId)! };
    }
    const clock: TenantIncidentClockLedger = {
      tenantId: params.tenantId,
      jurisdiction: params.jurisdiction,
      detectedAtIso: new Date(params.detectedAtIso).toISOString(),
      processorAwarenessAtIso: params.processorAwarenessAtIso
        ? new Date(params.processorAwarenessAtIso).toISOString()
        : null,
      customerNotifiedAtIso: null,
      supportEscalatedAtIso: null,
      clockStartReasoning: params.clockStartReasoning,
      delayReasoning: null,
      deferredToBusinessHours: false,
    };
    inc.tenantClocks.set(params.tenantId, clock);
    return { ...clock };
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
    const inc = this.requireIncident(params.incidentId);
    const clock = inc.tenantClocks.get(params.tenantId);
    if (!clock) {
      throw new Error(
        `Tenant '${params.tenantId}' is not attached to incident '${params.incidentId}'`,
      );
    }

    // Cross-tenant disclosure guard: ensure no OTHER affected tenant ID appears in the payload
    const combinedPayload = `${params.subject}\n${params.body}`;
    for (const otherTenantId of inc.tenantClocks.keys()) {
      if (otherTenantId !== params.tenantId && combinedPayload.includes(otherTenantId)) {
        throw new Error(
          `Cross-tenant disclosure blocked: notice for '${params.tenantId}' referenced another affected tenant '${otherTenantId}'`,
        );
      }
    }

    if (params.delayReasoning) {
      clock.delayReasoning = params.delayReasoning;
    }

    const priorCount = inc.notices.filter(
      (n) => n.tenantId === params.tenantId,
    ).length;
    const sentAtIso = new Date(params.sentAtIso).toISOString();

    // Rehearsal guard: NEVER send an external notice during rehearsal
    if (inc.rehearsalMode) {
      const rehearsalRecord: IncidentNoticeDeliveryRecord = Object.freeze({
        noticeId: `ntc-${randomUUID()}`,
        incidentId: inc.incidentId,
        tenantId: params.tenantId,
        parentNoticeId: params.parentNoticeId ?? null,
        revision: priorCount + 1,
        channel: params.primaryAdapter.channel,
        subject: params.subject,
        body: params.body,
        status: 'REHEARSAL_SUPPRESSED',
        sentAtIso,
        externalSendAttempted: false,
      });
      inc.notices.push(rehearsalRecord);
      return { primaryRecord: rehearsalRecord, fallbackRecord: null };
    }

    const primaryRes = await params.primaryAdapter.send({
      tenantId: params.tenantId,
      recipient: params.recipient,
      subject: params.subject,
      body: params.body,
    });

    const primaryRecord: IncidentNoticeDeliveryRecord = Object.freeze({
      noticeId: `ntc-${randomUUID()}`,
      incidentId: inc.incidentId,
      tenantId: params.tenantId,
      parentNoticeId: params.parentNoticeId ?? null,
      revision: priorCount + 1,
      channel: params.primaryAdapter.channel,
      subject: params.subject,
      body: params.body,
      status: primaryRes.delivered
        ? 'PROVIDER_ACCEPTED'
        : 'OUTSTANDING_FAILED_PRIMARY',
      sentAtIso,
      externalSendAttempted: true,
      errorCode: primaryRes.errorCode,
    });
    inc.notices.push(primaryRecord);

    if (primaryRes.delivered) {
      if (!clock.customerNotifiedAtIso) {
        clock.customerNotifiedAtIso = sentAtIso;
      }
      return { primaryRecord, fallbackRecord: null };
    }

    // Primary failed -> stays outstanding; escalate through approved secondary fallback
    let fallbackRecord: IncidentNoticeDeliveryRecord | null = null;
    if (params.fallbackAdapter) {
      const fbRes = await params.fallbackAdapter.send({
        tenantId: params.tenantId,
        recipient: params.recipient,
        subject: `[FALLBACK ESCALATION] ${params.subject}`,
        body: params.body,
      });
      fallbackRecord = Object.freeze({
        noticeId: `ntc-${randomUUID()}`,
        incidentId: inc.incidentId,
        tenantId: params.tenantId,
        parentNoticeId: primaryRecord.noticeId,
        revision: priorCount + 2,
        channel: params.fallbackAdapter.channel,
        subject: `[FALLBACK ESCALATION] ${params.subject}`,
        body: params.body,
        status: fbRes.delivered
          ? 'ESCALATED_FALLBACK_ACCEPTED'
          : 'OUTSTANDING_FAILED_PRIMARY',
        sentAtIso,
        externalSendAttempted: true,
        errorCode: fbRes.errorCode,
      });
      inc.notices.push(fallbackRecord);
      clock.supportEscalatedAtIso = sentAtIso;
      if (fbRes.delivered && !clock.customerNotifiedAtIso) {
        clock.customerNotifiedAtIso = sentAtIso;
      }
    } else {
      this.logger.warn(
        `Incident '${inc.incidentId}' notice for tenant '${params.tenantId}' failed primary channel and remains outstanding`,
      );
    }

    return { primaryRecord, fallbackRecord };
  }

  getTenantClock(
    incidentId: string,
    tenantId: string,
  ): TenantIncidentClockLedger | undefined {
    const clock = this.incidents.get(incidentId)?.tenantClocks.get(tenantId);
    return clock ? { ...clock } : undefined;
  }

  getTenantNotices(
    incidentId: string,
    tenantId: string,
  ): IncidentNoticeDeliveryRecord[] {
    return (this.incidents.get(incidentId)?.notices ?? []).filter(
      (n) => n.tenantId === tenantId,
    );
  }

  private requireIncident(incidentId: string): MultiTenantIncidentRecord {
    const inc = this.incidents.get(incidentId);
    if (!inc) {
      throw new Error(`Incident '${incidentId}' not found`);
    }
    return inc;
  }
}
