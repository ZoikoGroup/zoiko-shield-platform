import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport, Transporter } from 'nodemailer';
import { ChallengePurpose } from './verification-challenge.entity';
import { TransactionalEmailService } from '../notification/transactional-email.service';

const OTP_SUBJECT: Record<ChallengePurpose, string> = {
  PASSWORD_RECOVERY: 'Reset your ZoikoShield password',
  EMAIL_VERIFICATION: 'Verify your ZoikoShield account email',
};

/**
 * Enterprise Identity & Access Mail Service (ZS-EML-TPL-001 v2.0)
 * Uses TransactionalEmailService with ZS-EML-IAM-001, ZS-EML-IAM-005, ZS-EML-IAM-006,
 * ZS-EML-ORG-001 & ZS-EML-ORG-002 production templates.
 * Falls back to SMTP or console logging for local/air-gapped development.
 */
@Injectable()
export class MailService implements OnModuleInit {
  private readonly logger = new Logger(MailService.name);
  private transporter: Transporter | null = null;
  private fromAddress = '';

  constructor(
    private readonly configService: ConfigService,
    @Optional()
    private readonly transactionalEmailService?: TransactionalEmailService,
  ) {}

  onModuleInit(): void {
    const smtpHost =
      this.configService.get<string>('SMTP_HOST') || process.env.SMTP_HOST;
    const smtpPort = Number(
      this.configService.get<string>('SMTP_PORT') ||
        process.env.SMTP_PORT ||
        587,
    );
    const smtpUser =
      this.configService.get<string>('SMTP_USER') ||
      process.env.SMTP_USER ||
      this.configService.get<string>('EMAIL_USER') ||
      process.env.EMAIL_USER;
    const smtpPass =
      this.configService.get<string>('SMTP_PASS') ||
      process.env.SMTP_PASS ||
      this.configService.get<string>('EMAIL_APP_PASSWORD') ||
      process.env.EMAIL_APP_PASSWORD;
    const smtpSecure =
      (this.configService.get<string>('SMTP_SECURE') ||
        process.env.SMTP_SECURE) === 'true';
    const smtpFrom =
      this.configService.get<string>('SMTP_FROM') ||
      process.env.SMTP_FROM ||
      smtpUser ||
      'no-reply@zoikoshield.com';

    if (smtpHost && smtpUser && smtpPass) {
      this.fromAddress = smtpFrom;
      this.transporter = createTransport({
        host: smtpHost,
        port: smtpPort,
        secure: smtpSecure,
        auth: { user: smtpUser, pass: smtpPass },
        connectionTimeout: 5000,
        greetingTimeout: 5000,
        socketTimeout: 8000,
      });
      this.logger.log(
        `MailService initialized with SMTP transport (${smtpHost}:${smtpPort}, from: ${smtpFrom}).`,
      );
      return;
    }

    if (smtpUser && smtpPass) {
      this.fromAddress = smtpFrom;
      this.transporter = createTransport({
        service: 'gmail',
        auth: { user: smtpUser, pass: smtpPass },
        connectionTimeout: 5000,
        greetingTimeout: 5000,
        socketTimeout: 8000,
      });
      this.logger.log(
        `MailService initialized with Gmail transport (${smtpUser}).`,
      );
      return;
    }

    this.logger.warn(
      'SMTP credentials (SMTP_HOST/SMTP_USER/SMTP_PASS or EMAIL_USER/EMAIL_APP_PASSWORD) not configured. Real emails will be recorded via transactional notification ledger.',
    );
  }

  async sendOtp(
    email: string,
    code: string,
    purpose: ChallengePurpose,
  ): Promise<void> {
    const isVerification = purpose === 'EMAIL_VERIFICATION';
    const templateKey = isVerification ? 'ZS-EML-IAM-001' : 'ZS-EML-IAM-005';
    const appBaseUrl = this.configService
      .get<string>('APP_BASE_URL', 'http://localhost:3000')
      .replace(/\/$/, '');
    const isProd = process.env.NODE_ENV === 'production';
    const safeBase =
      isProd && !appBaseUrl.startsWith('https://')
        ? 'https://app.zoikoshield.com'
        : appBaseUrl;

    const actionUrl = isVerification
      ? `${safeBase}/verify-email?code=${encodeURIComponent(code)}&email=${encodeURIComponent(email)}`
      : `${safeBase}/reset-password?code=${encodeURIComponent(code)}&email=${encodeURIComponent(email)}`;

    if (this.transactionalEmailService) {
      try {
        const receipt =
          await this.transactionalEmailService.dispatchTransactionalEmail({
            tenantId: 'identity-service',
            templateKey,
            recipients: [{ email, name: email.split('@')[0] }],
            variables: {
              referenceId: `otp-${Date.now().toString(36)}`,
              statusLabel: isVerification
                ? 'EMAIL_VERIFICATION_PENDING'
                : 'PASSWORD_RESET_REQUESTED',
              token_expires_at_local: '10 minutes',
              verificationUrl: isVerification ? actionUrl : undefined,
              passwordResetUrl: !isVerification ? actionUrl : undefined,
              actionUrl,
            },
          });
        if (
          receipt?.deliveryStatus === 'PROVIDER_ACCEPTED' ||
          receipt?.deliveryStatus === 'DELIVERED'
        ) {
          return;
        }
      } catch (err: any) {
        this.logger.debug(
          `Transactional email engine fallback: ${err.message}`,
        );
      }
    }

    if (this.transporter) {
      try {
        await this.transporter.sendMail({
          from: this.fromAddress,
          to: email,
          subject: OTP_SUBJECT[purpose],
          text: `Your ${isVerification ? 'email verification' : 'password reset'} code is ${code}. It expires in 10 minutes.\nAction Link: ${actionUrl}`,
        });
        return;
      } catch (transportErr: any) {
        this.logger.warn(
          `Failed to deliver OTP via SMTP: ${transportErr.message}`,
        );
      }
    }

    if (process.env.NODE_ENV !== 'production') {
      this.logger.log(
        `OTP [${purpose}] generated for ${email} (SMTP transport not configured; OTP redacted from logs).`,
      );
    } else {
      this.logger.error(
        `Failed to deliver OTP [${purpose}] for ${email}: no configured SMTP transport accepted the message.`,
      );
    }
  }

  async sendPasswordChangedNotification(email: string): Promise<void> {
    if (this.transactionalEmailService) {
      try {
        await this.transactionalEmailService.dispatchTransactionalEmail({
          tenantId: 'identity-service',
          templateKey: 'ZS-EML-IAM-006',
          recipients: [{ email, name: email.split('@')[0] }],
          variables: {
            referenceId: `pwd-chg-${Date.now().toString(36)}`,
            statusLabel: 'PASSWORD_CHANGED',
            occurredAtLocal: new Date().toISOString(),
          },
        });
      } catch (err: any) {
        this.logger.debug(`Password changed email fallback: ${err.message}`);
      }
    }
  }

  async sendTenantProvisionedConfirmation(input: {
    email: string;
    tenantName: string;
    tenantId: string;
  }): Promise<void> {
    const appBaseUrl = this.configService
      .get<string>('APP_BASE_URL', 'http://localhost:3000')
      .replace(/\/$/, '');
    const isProd = process.env.NODE_ENV === 'production';
    const safeBase =
      isProd && !appBaseUrl.startsWith('https://')
        ? 'https://app.zoikoshield.com'
        : appBaseUrl;
    const actionUrl = `${safeBase}/dashboard`;

    if (this.transactionalEmailService) {
      try {
        await this.transactionalEmailService.dispatchTransactionalEmail({
          tenantId: input.tenantId,
          templateKey: 'ZS-EML-ORG-001',
          recipients: [{ email: input.email, name: input.email.split('@')[0] }],
          variables: {
            organizationName: input.tenantName,
            referenceId: `org-${input.tenantId.substring(0, 8)}`,
            statusLabel: 'PROVISIONED',
            actionUrl,
          },
        });
      } catch (err: any) {
        this.logger.debug(`Tenant provisioned email fallback: ${err.message}`);
      }
    }
  }

  async sendOwnerInvitation(input: {
    email: string;
    tenantName: string;
    token: string;
    expiresAt: Date;
  }): Promise<string> {
    const appBaseUrl = this.configService
      .get<string>('APP_BASE_URL', 'http://localhost:3000')
      .replace(/\/$/, '');

    // Gate 3 rejects non-HTTPS action links outside local development, so an
    // unset APP_BASE_URL in production would otherwise surface as a generic
    // "CTA URL must use HTTPS" render failure far from its cause.
    if (
      process.env.NODE_ENV === 'production' &&
      !appBaseUrl.startsWith('https://')
    ) {
      throw new Error(
        `APP_BASE_URL must be an https:// origin in production to build owner invitation links. Received: '${appBaseUrl}'`,
      );
    }

    const activationUrl = `${appBaseUrl}/accept-invite?token=${encodeURIComponent(input.token)}`;

    if (this.transactionalEmailService) {
      try {
        const receipt =
          await this.transactionalEmailService.dispatchTransactionalEmail({
            tenantId: input.tenantName,
            templateKey: 'ZS-EML-ORG-002',
            recipients: [{ email: input.email, name: input.email.split('@')[0] }],
            variables: {
              organization_name: input.tenantName,
              inviter_display_name: 'Zoiko Shield Onboarding Command',
              invited_role_label: 'Organization Owner',
              referenceId: `inv-${Date.now().toString(36)}`,
              statusLabel: 'INVITATION_SENT',
              invitation_expires_at_local: input.expiresAt.toISOString(),
              invitation_url: activationUrl,
            },
          });
        if (
          receipt?.deliveryStatus === 'PROVIDER_ACCEPTED' ||
          receipt?.deliveryStatus === 'DELIVERED'
        ) {
          return activationUrl;
        }
      } catch (err: any) {
        this.logger.debug(
          `Transactional invitation engine fallback: ${err.message}`,
        );
      }
    }

    if (this.transporter) {
      try {
        await this.transporter.sendMail({
          from: this.fromAddress,
          to: input.email,
          subject: `Activate your ${input.tenantName} ZoikoShield account`,
          text: [
            `You have been invited to activate the ZoikoShield tenant ${input.tenantName}.`,
            `Open this single-use link, accept the access disclosure, and authenticate with ZoikoID: ${activationUrl}`,
            `The link expires at ${input.expiresAt.toISOString()}.`,
            'If you were not expecting this invitation, do not use the link.',
          ].join('\n\n'),
        });
        return activationUrl;
      } catch (transportErr: any) {
        this.logger.warn(
          `Failed to deliver owner invitation via SMTP: ${transportErr.message}`,
        );
      }
    }

    this.logger.warn(
      `Owner activation email not sent via SMTP for ${input.email} (${input.tenantName}); expires ${input.expiresAt.toISOString()} [token redacted].`,
    );
    return activationUrl;
  }

  /**
   * R04: Canonical tenant member invitation delivery via TransactionalEmailService / SMTP.
   * Never logs the raw invitation token.
   */
  async sendMemberInvitation(input: {
    email: string;
    tenantId: string;
    organizationName?: string;
    roleName: string;
    token: string;
    expiresAt: Date;
  }): Promise<string> {
    const result = await this.sendMemberInvitationWithStatus(input);
    return result.inviteUrl;
  }

  /**
   * R04: Sends a tenant member invitation email and returns a truthful delivery
   * status so callers never falsely report an email as sent when SMTP is absent
   * or delivery failed. Never logs the raw invitation token.
   */
  async sendMemberInvitationWithStatus(input: {
    email: string;
    tenantId: string;
    organizationName?: string;
    roleName: string;
    token: string;
    expiresAt: Date;
  }): Promise<{
    inviteUrl: string;
    deliveryStatus:
      | 'PROVIDER_ACCEPTED'
      | 'DELIVERED'
      | 'NOT_CONFIGURED'
      | 'FAILED';
    deliveryError?: string;
  }> {
    const appBaseUrl = this.configService
      .get<string>('APP_BASE_URL', 'http://localhost:3000')
      .replace(/\/$/, '');

    if (
      process.env.NODE_ENV === 'production' &&
      !appBaseUrl.startsWith('https://')
    ) {
      throw new Error(
        `APP_BASE_URL must be an https:// origin in production to build member invitation links.`,
      );
    }

    const inviteUrl = `${appBaseUrl}/accept-invite?token=${encodeURIComponent(input.token)}&type=member`;
    const organizationLabel = input.organizationName?.trim() || input.tenantId;
    let lastError: string | undefined;
    let sawNotConfigured = false;

    if (this.transactionalEmailService) {
      try {
        const receipt =
          await this.transactionalEmailService.dispatchTransactionalEmail({
            tenantId: input.tenantId,
            templateKey: 'ZS-EML-ORG-002',
            recipients: [{ email: input.email, name: input.email.split('@')[0] }],
            variables: {
              organization_name: organizationLabel,
              inviter_display_name: 'Tenant Administrator',
              invited_role_label: input.roleName,
              referenceId: `inv-${Date.now().toString(36)}`,
              statusLabel: 'INVITATION_SENT',
              invitation_expires_at_local: input.expiresAt.toISOString(),
              invitation_url: inviteUrl,
              actionUrl: inviteUrl,
            },
          });
        if (
          receipt?.deliveryStatus === 'PROVIDER_ACCEPTED' ||
          receipt?.deliveryStatus === 'DELIVERED'
        ) {
          return { inviteUrl, deliveryStatus: receipt.deliveryStatus };
        }
        if (receipt?.deliveryStatus === 'NOT_CONFIGURED') {
          sawNotConfigured = true;
        }
        if (receipt?.deliveryError) {
          lastError = receipt.deliveryError;
        }
      } catch (err: any) {
        lastError = err?.message || 'Transactional email dispatch failed';
        this.logger.warn(
          `Transactional member invitation engine fallback: ${lastError}`,
        );
      }
    }

    if (this.transporter) {
      try {
        await this.transporter.sendMail({
          from: this.fromAddress,
          to: input.email,
          subject: `You have been invited to join ${organizationLabel} on ZoikoShield (${input.roleName})`,
          text: [
            `You have been invited to join ${organizationLabel} on ZoikoShield as ${input.roleName}.`,
            `Accept your single-use invitation: ${inviteUrl}`,
            `This link expires at ${input.expiresAt.toISOString()}.`,
          ].join('\n\n'),
        });
        return { inviteUrl, deliveryStatus: 'PROVIDER_ACCEPTED' };
      } catch (transportErr: any) {
        lastError = transportErr?.message || 'SMTP transport sendMail failed';
        this.logger.warn(
          `Failed to deliver member invitation via SMTP: ${lastError}`,
        );
        return {
          inviteUrl,
          deliveryStatus: 'FAILED',
          deliveryError: lastError,
        };
      }
    }

    const deliveryStatus =
      lastError && !sawNotConfigured ? 'FAILED' : 'NOT_CONFIGURED';
    const deliveryError =
      lastError ||
      'SMTP email transport is not configured (set SMTP_HOST/SMTP_USER/SMTP_PASS).';
    this.logger.warn(
      `Member invitation email not sent (${deliveryStatus}) for ${input.email} (tenant ${input.tenantId}, role ${input.roleName}) [token redacted]: ${deliveryError}`,
    );
    return {
      inviteUrl,
      deliveryStatus,
      deliveryError,
    };
  }
}
