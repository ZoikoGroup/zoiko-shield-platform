import { Injectable, Logger } from '@nestjs/common';
import {
  NotificationChannel,
  SendResult,
} from './notification-channel.interface';

@Injectable()
export class TeamsChannelService implements NotificationChannel {
  readonly channelType = 'TEAMS';
  private readonly logger = new Logger(TeamsChannelService.name);

  async send(params: {
    recipientPrincipalId: string;
    subject?: string;
    body: string;
  }): Promise<SendResult> {
    const webhookUrl = process.env.TEAMS_NOTIFICATION_WEBHOOK_URL?.trim();
    if (!webhookUrl) {
      this.logger.warn(
        `[TEAMS CHANNEL] Delivery skipped for principal ${params.recipientPrincipalId}: TEAMS_NOTIFICATION_WEBHOOK_URL not configured.`,
      );
      return { delivered: false, errorCode: 'TEAMS_NOT_CONFIGURED' };
    }
    try {
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        redirect: 'manual',
        body: JSON.stringify({
          title: params.subject ?? 'ZoikoShield Alert',
          text: params.body,
        }),
      });
      if (!response.ok) {
        return {
          delivered: false,
          errorCode: `TEAMS_HTTP_${response.status}`,
        };
      }
      return { delivered: true };
    } catch (err: any) {
      this.logger.error(
        `[TEAMS CHANNEL] Webhook delivery failed for principal ${params.recipientPrincipalId}: ${err?.message ?? 'unknown error'}`,
      );
      return { delivered: false, errorCode: 'TEAMS_DELIVERY_FAILED' };
    }
  }
}
