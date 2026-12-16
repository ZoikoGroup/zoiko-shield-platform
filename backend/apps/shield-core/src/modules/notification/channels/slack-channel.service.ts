import { Injectable, Logger } from '@nestjs/common';
import {
  NotificationChannel,
  SendResult,
} from './notification-channel.interface';

@Injectable()
export class SlackChannelService implements NotificationChannel {
  readonly channelType = 'SLACK';
  private readonly logger = new Logger(SlackChannelService.name);

  async send(params: {
    recipientPrincipalId: string;
    subject?: string;
    body: string;
  }): Promise<SendResult> {
    const webhookUrl = process.env.SLACK_NOTIFICATION_WEBHOOK_URL?.trim();
    if (!webhookUrl) {
      this.logger.warn(
        `[SLACK CHANNEL] Delivery skipped for principal ${params.recipientPrincipalId}: SLACK_NOTIFICATION_WEBHOOK_URL not configured.`,
      );
      return { delivered: false, errorCode: 'SLACK_NOT_CONFIGURED' };
    }
    try {
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        redirect: 'manual',
        body: JSON.stringify({
          text: `${params.subject ?? 'ZoikoShield Alert'}: ${params.body}`,
        }),
      });
      if (!response.ok) {
        return {
          delivered: false,
          errorCode: `SLACK_HTTP_${response.status}`,
        };
      }
      return { delivered: true };
    } catch (err: any) {
      this.logger.error(
        `[SLACK CHANNEL] Webhook delivery failed for principal ${params.recipientPrincipalId}: ${err?.message ?? 'unknown error'}`,
      );
      return { delivered: false, errorCode: 'SLACK_DELIVERY_FAILED' };
    }
  }
}
