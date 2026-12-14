import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { KafkaConsumerService } from '../../../kafka/kafka-consumer.service';
import { EventEnvelope } from '../../../kafka/kafka-producer.service';
import { NotificationDispatchService } from '../dispatch/notification-dispatch.service';
import { PrismaService } from '../../../prisma/prisma.service';

/**
 * Wires domain events to notification dispatch (spec §12/PHASE 5).
 * Dedup is handled generically by KafkaConsumerService's InboxEvent check
 * before any handler runs, so a redelivered event never reaches dispatch() twice.
 *
 * R11: Resolves verified active tenant recipients from TenantMembership + Principal
 * scoped strictly to `tenantId` — never dispatches to hardcoded literal strings.
 */
@Injectable()
export class DomainEventNotificationConsumer implements OnModuleInit {
  private readonly logger = new Logger(DomainEventNotificationConsumer.name);

  constructor(
    private readonly kafkaConsumer: KafkaConsumerService,
    private readonly dispatchService: NotificationDispatchService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  onModuleInit(): void {
    this.kafkaConsumer.registerHandler(
      'audit_package.frozen.v1',
      this.handleAuditPackageFrozen.bind(this),
    );
    this.kafkaConsumer.registerHandler(
      'assessment.reviewed.v1',
      this.handleAssessmentReviewed.bind(this),
    );
    this.kafkaConsumer.registerHandler(
      'exception.expired.v1',
      this.handleExceptionExpired.bind(this),
    );
    this.kafkaConsumer.registerHandler(
      'alert.critical.v1',
      this.handleCriticalAlert.bind(this),
    );
    this.kafkaConsumer.registerHandler(
      'soar.dual_custody_approval.requested.v1',
      this.handleDualCustodyApprovalRequested.bind(this),
    );
    this.kafkaConsumer.registerHandler(
      'billing.quota_threshold.v1',
      this.handleQuotaThreshold.bind(this),
    );
    this.kafkaConsumer.registerHandler(
      'jit.elevation_requested.v1',
      this.handleJitElevationRequested.bind(this),
    );
    this.kafkaConsumer.registerHandler(
      'incident.declared.v1',
      this.handleIncidentDeclared.bind(this),
    );
    this.kafkaConsumer.registerHandler(
      'connector.authorization_failed.v1',
      this.handleConnectorAuthorizationFailed.bind(this),
    );
    this.kafkaConsumer.registerHandler(
      'ai.output_blocked.v1',
      this.handleAiOutputBlocked.bind(this),
    );
    this.kafkaConsumer.registerHandler(
      'maintenance.scheduled.v1',
      this.handleMaintenanceScheduled.bind(this),
    );
    this.kafkaConsumer.registerHandler(
      'billing.invoice_issued.v1',
      this.handleInvoiceIssued.bind(this),
    );
    this.kafkaConsumer.registerHandler(
      'privacy.request_received.v1',
      this.handlePrivacyRequestReceived.bind(this),
    );
  }

  /**
   * Resolves verified active tenant recipients for the requested role codes.
   * Strictly scoped to `tenantId` (no cross-tenant leakage, no literal fallback IDs).
   */
  async resolveTenantRecipients(
    tenantId: string,
    roleCodes: string[],
  ): Promise<string[]> {
    if (!this.prisma || !tenantId) {
      return [];
    }

    const memberships = await this.prisma.tenantMembership.findMany({
      where: {
        tenantId,
        status: 'ACTIVE',
        roles: {
          some: {
            role: {
              code: { in: roleCodes },
            },
          },
        },
      },
      select: { principalId: true },
      take: 50,
    });

    const principalIds = Array.from(
      new Set(memberships.map((m) => m.principalId)),
    );
    if (principalIds.length === 0) {
      return [];
    }

    const principals = await this.prisma.principal.findMany({
      where: {
        id: { in: principalIds },
        status: 'ACTIVE',
      },
      select: { id: true, email: true },
    });

    const recipients = principals
      .map((p) => (p.email && p.email.includes('@') ? p.email : p.id))
      .filter((r): r is string => Boolean(r));

    return Array.from(new Set(recipients));
  }

  private async dispatchToRoleRecipients(input: {
    tenantId: string;
    roleCodes: string[];
    eventId: string;
    eventType: string;
    templateContext: Record<string, string>;
    correlationId: string;
  }): Promise<void> {
    const recipients = await this.resolveTenantRecipients(
      input.tenantId,
      input.roleCodes,
    );

    if (recipients.length === 0) {
      this.logger.warn(
        `No verified active tenant recipients found for event '${input.eventType}' in tenant '${input.tenantId}' (roles: ${input.roleCodes.join(', ')}); skipping dispatch.`,
      );
      return;
    }

    for (const recipientPrincipalId of recipients) {
      await this.dispatchService.dispatch({
        tenantId: input.tenantId,
        eventId: `${input.eventId}:${recipientPrincipalId}`,
        eventType: input.eventType,
        recipientPrincipalId,
        templateContext: input.templateContext,
        correlationId: input.correlationId,
      });
    }
  }

  private async handleAuditPackageFrozen(
    envelope: EventEnvelope<{ packageId: string; tenantId: string }>,
  ): Promise<void> {
    const payload = envelope.payload;
    await this.dispatchToRoleRecipients({
      tenantId: payload.tenantId,
      roleCodes: ['TENANT_OWNER', 'TENANT_ADMIN', 'AUDITOR'],
      eventId: envelope.eventId,
      eventType: 'AUDIT_PACKAGE_FROZEN',
      templateContext: { packageId: payload.packageId },
      correlationId: envelope.correlationId,
    });
  }

  private async handleAssessmentReviewed(
    envelope: EventEnvelope<{
      assessmentId: string;
      approved: boolean;
      tenantId: string;
    }>,
  ): Promise<void> {
    if (envelope.payload.approved) return;
    await this.dispatchToRoleRecipients({
      tenantId: envelope.payload.tenantId,
      roleCodes: ['TENANT_OWNER', 'TENANT_ADMIN'],
      eventId: envelope.eventId,
      eventType: 'ASSESSMENT_REVIEW_REQUIRED',
      templateContext: { assessmentId: envelope.payload.assessmentId },
      correlationId: envelope.correlationId,
    });
  }

  private async handleExceptionExpired(
    envelope: EventEnvelope<{ exceptionId: string; tenantId: string }>,
  ): Promise<void> {
    await this.dispatchToRoleRecipients({
      tenantId: envelope.payload.tenantId,
      roleCodes: ['TENANT_OWNER', 'TENANT_ADMIN'],
      eventId: envelope.eventId,
      eventType: 'EXCEPTION_EXPIRING',
      templateContext: { exceptionId: envelope.payload.exceptionId },
      correlationId: envelope.correlationId,
    });
  }

  private async handleCriticalAlert(
    envelope: EventEnvelope<{
      alertId: string;
      tenantId: string;
      title: string;
      severity: string;
    }>,
  ): Promise<void> {
    await this.dispatchToRoleRecipients({
      tenantId: envelope.payload.tenantId,
      roleCodes: ['SECURITY_ANALYST', 'TENANT_ADMIN', 'TENANT_OWNER'],
      eventId: envelope.eventId,
      eventType: 'CRITICAL_ALERT_DETECTED',
      templateContext: {
        alertId: envelope.payload.alertId,
        title: envelope.payload.title,
        severity: envelope.payload.severity,
      },
      correlationId: envelope.correlationId,
    });
  }

  private async handleDualCustodyApprovalRequested(
    envelope: EventEnvelope<{
      approvalId: string;
      tenantId: string;
      actionType: string;
      targetRef: string;
    }>,
  ): Promise<void> {
    await this.dispatchToRoleRecipients({
      tenantId: envelope.payload.tenantId,
      roleCodes: ['TENANT_OWNER', 'TENANT_ADMIN'],
      eventId: envelope.eventId,
      eventType: 'TWO_MAN_APPROVAL_REQUIRED',
      templateContext: {
        approvalId: envelope.payload.approvalId,
        actionType: envelope.payload.actionType,
        targetRef: envelope.payload.targetRef,
      },
      correlationId: envelope.correlationId,
    });
  }

  private async handleQuotaThreshold(
    envelope: EventEnvelope<{
      tenantId: string;
      consumedGb: number;
      limitGb: number;
      percentage: number;
    }>,
  ): Promise<void> {
    await this.dispatchToRoleRecipients({
      tenantId: envelope.payload.tenantId,
      roleCodes: ['TENANT_OWNER', 'TENANT_ADMIN'],
      eventId: envelope.eventId,
      eventType: 'USAGE_QUOTA_THRESHOLD_EXCEEDED',
      templateContext: {
        consumedGb: String(envelope.payload.consumedGb),
        limitGb: String(envelope.payload.limitGb),
        percentage: `${envelope.payload.percentage}%`,
      },
      correlationId: envelope.correlationId,
    });
  }

  private async handleJitElevationRequested(
    envelope: EventEnvelope<{
      requestId: string;
      tenantId: string;
      principal: string;
      role: string;
    }>,
  ): Promise<void> {
    await this.dispatchToRoleRecipients({
      tenantId: envelope.payload.tenantId,
      roleCodes: ['TENANT_OWNER', 'TENANT_ADMIN'],
      eventId: envelope.eventId,
      eventType: 'JIT_ELEVATION_REQUESTED',
      templateContext: {
        requestId: envelope.payload.requestId,
        principal: envelope.payload.principal,
        role: envelope.payload.role,
      },
      correlationId: envelope.correlationId,
    });
  }

  private async handleIncidentDeclared(
    envelope: EventEnvelope<{
      incidentId: string;
      tenantId: string;
      title: string;
      severity: string;
    }>,
  ): Promise<void> {
    await this.dispatchToRoleRecipients({
      tenantId: envelope.payload.tenantId,
      roleCodes: ['SECURITY_ANALYST', 'TENANT_ADMIN', 'TENANT_OWNER'],
      eventId: envelope.eventId,
      eventType: 'INCIDENT_DECLARED',
      templateContext: {
        incidentId: envelope.payload.incidentId,
        title: envelope.payload.title,
        severity: envelope.payload.severity,
      },
      correlationId: envelope.correlationId,
    });
  }

  private async handleConnectorAuthorizationFailed(
    envelope: EventEnvelope<{
      connectorId: string;
      tenantId: string;
      connectorName: string;
      environmentName?: string;
    }>,
  ): Promise<void> {
    await this.dispatchToRoleRecipients({
      tenantId: envelope.payload.tenantId,
      roleCodes: ['TENANT_OWNER', 'TENANT_ADMIN'],
      eventId: envelope.eventId,
      eventType: 'CONNECTOR_AUTHORIZATION_FAILED',
      templateContext: {
        connectorId: envelope.payload.connectorId,
        connector_name: envelope.payload.connectorName,
        environment_name: envelope.payload.environmentName || 'Production',
      },
      correlationId: envelope.correlationId,
    });
  }

  private async handleAiOutputBlocked(
    envelope: EventEnvelope<{
      useCaseId: string;
      tenantId: string;
      reason: string;
    }>,
  ): Promise<void> {
    await this.dispatchToRoleRecipients({
      tenantId: envelope.payload.tenantId,
      roleCodes: ['TENANT_OWNER', 'TENANT_ADMIN'],
      eventId: envelope.eventId,
      eventType: 'AI_OUTPUT_BLOCKED',
      templateContext: {
        useCaseId: envelope.payload.useCaseId,
        reason: envelope.payload.reason,
      },
      correlationId: envelope.correlationId,
    });
  }

  private async handleMaintenanceScheduled(
    envelope: EventEnvelope<{
      maintenanceId: string;
      tenantId: string;
      windowStart: string;
      windowEnd: string;
    }>,
  ): Promise<void> {
    await this.dispatchToRoleRecipients({
      tenantId: envelope.payload.tenantId,
      roleCodes: ['TENANT_OWNER', 'TENANT_ADMIN'],
      eventId: envelope.eventId,
      eventType: 'MAINTENANCE_SCHEDULED',
      templateContext: {
        maintenanceId: envelope.payload.maintenanceId,
        windowStart: envelope.payload.windowStart,
        windowEnd: envelope.payload.windowEnd,
      },
      correlationId: envelope.correlationId,
    });
  }

  private async handleInvoiceIssued(
    envelope: EventEnvelope<{
      invoiceId: string;
      tenantId: string;
      invoiceNumber: string;
      amountDue: string;
    }>,
  ): Promise<void> {
    await this.dispatchToRoleRecipients({
      tenantId: envelope.payload.tenantId,
      roleCodes: ['TENANT_OWNER', 'TENANT_ADMIN'],
      eventId: envelope.eventId,
      eventType: 'INVOICE_ISSUED',
      templateContext: {
        invoiceId: envelope.payload.invoiceId,
        invoice_number: envelope.payload.invoiceNumber,
        amount_due_display: envelope.payload.amountDue,
      },
      correlationId: envelope.correlationId,
    });
  }

  private async handlePrivacyRequestReceived(
    envelope: EventEnvelope<{
      requestId: string;
      tenantId: string;
      requestType: string;
    }>,
  ): Promise<void> {
    await this.dispatchToRoleRecipients({
      tenantId: envelope.payload.tenantId,
      roleCodes: ['PRIVACY_LEGAL_REVIEWER', 'TENANT_OWNER', 'TENANT_ADMIN'],
      eventId: envelope.eventId,
      eventType: 'PRIVACY_REQUEST_RECEIVED',
      templateContext: {
        requestId: envelope.payload.requestId,
        privacy_request_reference: envelope.payload.requestId,
      },
      correlationId: envelope.correlationId,
    });
  }
}
