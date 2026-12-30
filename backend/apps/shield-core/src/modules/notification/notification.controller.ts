import {
  BadRequestException,
  NotFoundException,
  Body,
  Controller,
  Get,
  Headers,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationAcknowledgementService } from './acknowledgement/notification-acknowledgement.service';
import { NotificationPreferenceService } from './preferences/notification-preference.service';
import { JwtAuthGuard } from '../identity-adapter/guards/jwt-auth.guard';
import { CurrentUser } from '../identity-adapter/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../identity-adapter/interfaces/jwt-payload.interface';
import { PermissionsGuard } from '../authorization/guards/permissions.guard';
import { requireTenantId } from '../../tenant-context';
import * as crypto from 'crypto';
import {
  ProductionEmailTemplateEngine,
  EMAIL_TEMPLATE_DOMAINS,
  EmailRenderInput,
} from './templates/production-email-template.engine';
import { EmailChannelService } from './channels/email-channel.service';
import {
  IncidentBreachNotificationService,
  BreachJurisdiction,
} from './breach-clock/incident-breach-notification.service';
import { boundedTake } from '../../../../../libs/database/src';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('api/v1')
export class NotificationController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly acknowledgementService: NotificationAcknowledgementService,
    private readonly preferenceService: NotificationPreferenceService,
    private readonly templateEngine: ProductionEmailTemplateEngine,
    private readonly emailChannel: EmailChannelService,
    @Optional()
    private readonly incidentBreachService?: IncidentBreachNotificationService,
  ) {}

  @Get('notifications')
  async list(
    @Headers('x-tenant-id') tenantId: string,
    @CurrentUser() user?: AuthenticatedUser,
    @Query('limit') limit?: string,
  ) {
    const tid = requireTenantId(tenantId);
    // Bounded: the header polls this every 30s, and delivery history only grows.
    const take = boundedTake(limit);
    // A database failure is an error, not an empty inbox.
    // BUG-01 & R11: Match deliveries addressed to user's principal UUID OR verified
    // email (domain-event notifications resolve recipient email). Never expose
    // cross-user literal catch-all IDs ('tenant-admin', 'soc-lead') unconditionally.
    const recipientMatches: Array<{ recipient_principal_id: string }> = [];
    if (user?.id) {
      recipientMatches.push({ recipient_principal_id: user.id });
    }
    if (user?.email) {
      recipientMatches.push({ recipient_principal_id: user.email });
    }
    return this.prisma.notificationDelivery.findMany({
      where: {
        tenant_id: tid,
        ...(recipientMatches.length > 0 ? { OR: recipientMatches } : {}),
      },
      include: { acknowledgements: true },
      orderBy: { created_at: 'desc' },
      take,
    });
  }

  @Get('notifications/deliveries')
  async listDeliveries(
    @Headers('x-tenant-id') tenantId: string,
    @CurrentUser() user?: AuthenticatedUser,
    @Query('limit') limit?: string,
  ) {
    return this.list(tenantId, user, limit);
  }

  @Get('notifications/templates')
  async listTemplates(@Query('domain') domain?: string) {
    const templates = this.templateEngine.listTemplates(domain);
    const allTemplates = domain
      ? this.templateEngine.listTemplates()
      : templates;
    return {
      domains: EMAIL_TEMPLATE_DOMAINS,
      totalCount: allTemplates.length,
      templates,
    };
  }

  @Post('notifications/templates/:templateId/preview')
  async previewTemplate(
    @Param('templateId') templateId: string,
    @Body() customVariables?: Partial<EmailRenderInput>,
  ) {
    const defaultInput: EmailRenderInput = {
      templateId,
      recipientFirstName: customVariables?.recipientFirstName || 'Alex',
      organizationName:
        customVariables?.organizationName || 'Acme Cybersecurity Corp',
      referenceId:
        customVariables?.referenceId || `ref-${Date.now().toString(36)}`,
      statusLabel: customVariables?.statusLabel || 'ACTIVE',
      occurredAtLocal:
        customVariables?.occurredAtLocal || new Date().toLocaleString(),
      timezone: customVariables?.timezone || 'UTC+0',
      actionUrl:
        customVariables?.actionUrl || 'https://app.zoikoshield.com/actions',
      accountSecurityUrl:
        customVariables?.accountSecurityUrl ||
        'https://app.zoikoshield.com/admin',
      auditUrl:
        customVariables?.auditUrl || 'https://app.zoikoshield.com/ledger',
      billingUrl:
        customVariables?.billingUrl || 'https://app.zoikoshield.com/pricing',
      supportUrl:
        customVariables?.supportUrl || 'https://app.zoikoshield.com/services',
      onboardingUrl:
        customVariables?.onboardingUrl ||
        'https://app.zoikoshield.com/onboarding',
      developerUrl:
        customVariables?.developerUrl ||
        'https://app.zoikoshield.com/developer',
      governanceUrl:
        customVariables?.governanceUrl ||
        'https://app.zoikoshield.com/ai-governance',
      verificationUrl:
        customVariables?.verificationUrl ||
        'https://app.zoikoshield.com/verify-certificate',
      passwordResetUrl:
        customVariables?.passwordResetUrl ||
        'https://app.zoikoshield.com/login',
      tokenExpiresAtLocal: customVariables?.tokenExpiresAtLocal || '24 hours',
      ...customVariables,
    };

    return this.templateEngine.render(defaultInput);
  }

  @Post('notifications/templates/:templateId/send-test')
  async sendTestNotification(
    @Headers('x-tenant-id') tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('templateId') templateId: string,
    @Body()
    body: { recipientEmail?: string; variables?: Partial<EmailRenderInput> },
  ) {
    const validTenantId = requireTenantId(tenantId);
    const recipientEmail = body?.recipientEmail || user?.email;
    if (!recipientEmail) {
      throw new BadRequestException('A recipient email is required');
    }
    const recipientName =
      body?.variables?.recipientFirstName ||
      (user?.email ? user.email.split('@')[0] : 'Security Operator');

    const renderInput: EmailRenderInput = {
      templateId,
      recipientFirstName: recipientName,
      organizationName:
        body?.variables?.organizationName || 'Zoiko Shield Sovereign Tenant',
      referenceId:
        body?.variables?.referenceId || `test-${Date.now().toString(36)}`,
      statusLabel: body?.variables?.statusLabel || 'TEST_VERIFIED',
      occurredAtLocal:
        body?.variables?.occurredAtLocal || new Date().toLocaleString(),
      timezone: body?.variables?.timezone || 'UTC',
      ...body?.variables,
    };

    const rendered = this.templateEngine.render(renderInput);

    // Dispatch via email channel
    const sendResult = await this.emailChannel.send({
      recipientPrincipalId: recipientEmail,
      subject: rendered.subject,
      body: rendered.htmlBody,
    });

    let deliveryId: string | null = null;
    try {
      // Resolve or find default policy for audit tracking
      const activePolicy = await this.prisma.notificationPolicy.findFirst({
        where: { status: 'ACTIVE' },
      });
      const policyId =
        activePolicy?.id ?? '00000000-0000-0000-0000-000000000001';
      const policyVersion = activePolicy?.version ?? 1;

      // Record delivery audit
      const delivery = await this.prisma.notificationDelivery.create({
        data: {
          id: crypto.randomUUID(),
          tenant_id: validTenantId,
          recipient_principal_id: user?.id || recipientEmail,
          event_id: `template-test:${rendered.templateId}:${Date.now()}`,
          policy_id: policyId,
          policy_version: policyVersion,
          template_version: 2,
          correlation_id: crypto.randomUUID(),
          channel: 'EMAIL',
          status: sendResult.delivered ? 'PROVIDER_ACCEPTED' : 'FAILED',
          first_attempt_at: new Date(),
          last_attempt_at: new Date(),
          attempt_count: 1,
          delivered_at: null,
        },
      });
      deliveryId = delivery.id;
    } catch {
      // The send already happened; report that its audit record is missing
      // rather than inventing a delivery id.
    }

    return {
      deliveryId,
      auditRecorded: deliveryId !== null,
      recipient: recipientEmail,
      renderHash: rendered.renderHash,
      templateId: rendered.templateId,
      status: sendResult.delivered ? 'PROVIDER_ACCEPTED' : 'FAILED',
      transport: sendResult.delivered
        ? 'SMTP_RELAY'
        : sendResult.errorCode || 'NOT_SENT',
    };
  }

  @Get('notifications/:notificationId')
  async getById(
    @Headers('x-tenant-id') tenantId: string,
    @Param('notificationId') id: string,
  ) {
    const delivery = await this.prisma.notificationDelivery.findFirst({
      where: { id, tenant_id: requireTenantId(tenantId) },
      include: { acknowledgements: true },
    });
    if (!delivery)
      throw new NotFoundException(`Notification '${id}' not found`);
    return delivery;
  }

  @Post('notifications/:notificationId/retry')
  async retryDeadLettered(
    @Headers('x-tenant-id') tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('notificationId') id: string,
    @Body()
    body: {
      rootCauseFixNote?: string;
      escalationOwner?: string;
    },
  ) {
    const tid = requireTenantId(tenantId);
    const rootCauseFixNote = body?.rootCauseFixNote?.trim();
    const escalationOwner = (body?.escalationOwner || user?.id || '').trim();
    if (!rootCauseFixNote) {
      throw new BadRequestException(
        'Controlled retry rejected: rootCauseFixNote is required after resolving the delivery error.',
      );
    }
    if (!escalationOwner) {
      throw new BadRequestException(
        'Controlled retry rejected: escalationOwner must be recorded before retry.',
      );
    }

    const delivery = await this.prisma.notificationDelivery.findFirst({
      where: { id, tenant_id: tid },
    });
    if (!delivery) {
      throw new NotFoundException(`Notification '${id}' not found`);
    }
    if (!['DEAD_LETTERED', 'FAILED'].includes(delivery.status)) {
      throw new BadRequestException(
        `Only FAILED or DEAD_LETTERED deliveries may be retried (current status: ${delivery.status}).`,
      );
    }

    const now = new Date();
    const previousStatus = delivery.status;
    const previousErrorCode = delivery.error_code;
    const nextAttempt = (delivery.attempt_count || 0) + 1;

    let delivered = false;
    let nextErrorCode: string | null = null;
    if ((delivery.channel || '').toUpperCase().includes('EMAIL')) {
      const sendResult = await this.emailChannel.send({
        recipientPrincipalId: delivery.recipient_principal_id,
        subject: `[Controlled Retry #${nextAttempt}] Notification ${delivery.event_id}`,
        body: `Controlled retry for ${delivery.id}. Escalation owner: ${escalationOwner}. Root-cause note: ${rootCauseFixNote}`,
      });
      delivered = sendResult.delivered;
      nextErrorCode = sendResult.delivered
        ? null
        : sendResult.errorCode || 'RETRY_DELIVERY_FAILED';
    } else {
      // Non-email channels (e.g. webhook) transition to PROCESSING for worker dispatch; never fabricated as DELIVERED
      delivered = false;
      nextErrorCode = null;
    }

    // R08: SMTP relay acceptance is PROVIDER_ACCEPTED (not DELIVERED);
    // DELIVERED is only set upon verified provider delivery webhook receipt.
    const nextStatus = (delivery.channel || '').toUpperCase().includes('EMAIL')
      ? delivered
        ? 'PROVIDER_ACCEPTED'
        : 'FAILED'
      : 'PROCESSING';

    const updated = await this.prisma.notificationDelivery.update({
      where: { id: delivery.id },
      data: {
        status: nextStatus,
        attempt_count: nextAttempt,
        last_attempt_at: now,
        delivered_at: delivery.delivered_at,
        error_code: nextErrorCode,
      },
      include: { acknowledgements: true },
    });

    return {
      ...updated,
      previousStatus,
      previousErrorCode,
      escalationOwner,
      rootCauseFixNote,
      retriedBy: user?.id || escalationOwner,
      retriedAt: now.toISOString(),
    };
  }

  @Post('notifications/:notificationId/acknowledge')
  async acknowledge(
    @Headers('x-tenant-id') tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('notificationId') id: string,
    @Body()
    body: {
      acknowledgementType: 'SEEN' | 'ACKNOWLEDGED' | 'ACCEPTED' | 'DECLINED';
    },
  ) {
    const ackType = body?.acknowledgementType ?? 'ACKNOWLEDGED';
    if (!['SEEN', 'ACKNOWLEDGED', 'ACCEPTED', 'DECLINED'].includes(ackType)) {
      throw new BadRequestException(`Unknown acknowledgementType '${ackType}'`);
    }
    // Only the acknowledgement service can say this was recorded.
    return this.acknowledgementService.acknowledge({
      tenantId: requireTenantId(tenantId),
      notificationDeliveryId: id,
      principalId: user.id,
      acknowledgementType: ackType,
    });
  }

  @Get('notification-preferences')
  async listPreferences(
    @Headers('x-tenant-id') tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.prisma.notificationPreference.findMany({
      where: { tenant_id: requireTenantId(tenantId), principal_id: user.id },
    });
  }

  @Patch('notification-preferences/:id')
  async updatePreference(
    @Headers('x-tenant-id') tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body()
    body: {
      notificationPolicyId: string;
      channel: string;
      enabled: boolean;
      quietHours?: string;
      locale?: string;
    },
  ) {
    if (body.notificationPolicyId && body.notificationPolicyId !== id) {
      throw new BadRequestException(
        'Path and body notification policy identifiers conflict',
      );
    }
    return this.preferenceService.setPreference({
      tenantId: requireTenantId(tenantId),
      principalId: user.id,
      notificationPolicyId: id,
      channel: body.channel,
      enabled: body.enabled,
      quietHours: body.quietHours,
      locale: body.locale,
    });
  }

  @Get('notification-policies')
  async listPolicies() {
    return this.prisma.notificationPolicy.findMany({
      where: { status: 'ACTIVE' },
    });
  }

  @Get('notification-deliveries/:id')
  async getDelivery(
    @Headers('x-tenant-id') tenantId: string,
    @Param('id') id: string,
  ) {
    return this.prisma.notificationDelivery.findFirst({
      where: { id, tenant_id: requireTenantId(tenantId) },
      include: { acknowledgements: true },
    });
  }

  /**
   * Addendum 01 Scenario D (G05-03 / G02 / G11-01): Open a multi-tenant breach
   * notification incident with independent per-tenant jurisdiction clocks.
   */
  @Post('notifications/breach-incidents')
  openBreachIncident(
    @Headers('x-tenant-id') tenantId: string,
    @Body()
    body: {
      incidentId?: string;
      rehearsalMode?: boolean;
      jurisdiction: BreachJurisdiction;
      detectedAtIso: string;
      clockStartReasoning: string;
    },
  ) {
    if (!this.incidentBreachService) {
      throw new ServiceUnavailableException(
        'IncidentBreachNotificationService is not configured',
      );
    }
    const tid = requireTenantId(tenantId);
    return this.incidentBreachService.openIncident({
      incidentId: body.incidentId,
      rehearsalMode: body.rehearsalMode ?? false,
      initialTenant: {
        tenantId: tid,
        jurisdiction: body.jurisdiction,
        detectedAtIso: body.detectedAtIso,
        clockStartReasoning: body.clockStartReasoning,
      },
    });
  }

  @Post('notifications/breach-incidents/:incidentId/awareness')
  recordBreachAwareness(
    @Headers('x-tenant-id') tenantId: string,
    @Param('incidentId') incidentId: string,
    @Body() body: { awarenessAtIso: string; reasoning: string },
  ) {
    if (!this.incidentBreachService) {
      throw new ServiceUnavailableException(
        'IncidentBreachNotificationService is not configured',
      );
    }
    return this.incidentBreachService.recordProcessorAwareness({
      incidentId,
      tenantId: requireTenantId(tenantId),
      awarenessAtIso: body.awarenessAtIso,
      reasoning: body.reasoning,
    });
  }

  @Get('notifications/breach-incidents/:incidentId/clock')
  async getBreachClock(
    @Headers('x-tenant-id') tenantId: string,
    @Param('incidentId') incidentId: string,
  ) {
    if (!this.incidentBreachService) {
      throw new ServiceUnavailableException(
        'IncidentBreachNotificationService is not configured',
      );
    }
    const tid = requireTenantId(tenantId);
    const clock = await this.incidentBreachService.getTenantClock(
      incidentId,
      tid,
    );
    if (!clock) {
      throw new NotFoundException(
        `No breach clock for tenant in incident '${incidentId}'`,
      );
    }
    return {
      clock,
      notices: await this.incidentBreachService.getTenantNotices(
        incidentId,
        tid,
      ),
    };
  }
}
