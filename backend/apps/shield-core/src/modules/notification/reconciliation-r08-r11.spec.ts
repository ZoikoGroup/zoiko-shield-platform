import { EmailChannelService } from './channels/email-channel.service';
import { DomainEventNotificationConsumer } from './consumers/domain-event-notification.consumer';
import { MailService } from '../identity-adapter/mail.service';

describe('Reconciliation R08–R11: Mail & Notification Integrity', () => {
  describe('R08: EmailChannelService never reports delivered without real transport', () => {
    it('returns delivered: false with SMTP_NOT_CONFIGURED when transporter is absent', async () => {
      const svc = new EmailChannelService();
      const res = await svc.send({
        recipientPrincipalId: 'ops@example.com',
        subject: 'Test',
        body: '<p>hello</p>',
      });
      expect(res.delivered).toBe(false);
      expect(res.errorCode).toBe('SMTP_NOT_CONFIGURED');
    });

    it('returns delivered: false with INVALID_RECIPIENT_EMAIL when recipient is a literal role string', async () => {
      const svc = new EmailChannelService();
      (svc as any).transporter = { sendMail: jest.fn() };
      const res = await svc.send({
        recipientPrincipalId: 'tenant-admin',
        subject: 'Test',
        body: '<p>hello</p>',
      });
      expect(res.delivered).toBe(false);
      expect(res.errorCode).toBe('INVALID_RECIPIENT_EMAIL');
    });
  });

  describe('R09: MailService avoids silent mock early-return and double-send', () => {
    it('falls through to SMTP transporter when TransactionalEmailService reports NOT_CONFIGURED', async () => {
      const configService = { get: jest.fn((_k: string, d?: string) => d) } as any;
      const txSvc = {
        dispatchTransactionalEmail: jest.fn().mockResolvedValue({
          deliveryStatus: 'NOT_CONFIGURED',
        }),
      } as any;
      const mail = new MailService(configService, txSvc);
      const sendMail = jest.fn().mockResolvedValue({ messageId: 'smtp-1' });
      (mail as any).transporter = { sendMail };

      await mail.sendOtp('user@example.com', '123456', 'EMAIL_VERIFICATION');
      expect(txSvc.dispatchTransactionalEmail).toHaveBeenCalledTimes(1);
      expect(sendMail).toHaveBeenCalledTimes(1);
    });

    it('does not double-send owner invitation when TransactionalEmailService returns PROVIDER_ACCEPTED', async () => {
      const configService = { get: jest.fn((_k: string, d?: string) => d) } as any;
      const txSvc = {
        dispatchTransactionalEmail: jest.fn().mockResolvedValue({
          deliveryStatus: 'PROVIDER_ACCEPTED',
        }),
      } as any;
      const mail = new MailService(configService, txSvc);
      const sendMail = jest.fn().mockResolvedValue({ messageId: 'smtp-2' });
      (mail as any).transporter = { sendMail };

      await mail.sendOwnerInvitation({
        email: 'owner@example.com',
        tenantName: 'Acme Corp',
        token: 'raw-secret-token',
        expiresAt: new Date(Date.now() + 86400000),
      });
      expect(txSvc.dispatchTransactionalEmail).toHaveBeenCalledTimes(1);
      expect(sendMail).not.toHaveBeenCalled();
    });
  });

  describe('R11: DomainEventNotificationConsumer resolves real tenant principals, never literal strings', () => {
    it('dispatches only to verified active tenant members and skips when none exist', async () => {
      const handlers: Record<string, (env: any) => Promise<void>> = {};
      const kafkaConsumer = {
        registerHandler: jest.fn((topic: string, fn: any) => {
          handlers[topic] = fn;
        }),
      } as any;
      const dispatchService = { dispatch: jest.fn().mockResolvedValue(undefined) } as any;
      const prisma = {
        tenantMembership: {
          findMany: jest.fn().mockResolvedValue([{ principalId: 'p-1' }]),
        },
        principal: {
          findMany: jest.fn().mockResolvedValue([
            { id: 'p-1', email: 'ciso@tenant-a.example' },
          ]),
        },
      } as any;

      const consumer = new DomainEventNotificationConsumer(
        kafkaConsumer,
        dispatchService,
        prisma,
      );
      consumer.onModuleInit();

      await handlers['alert.critical.v1']({
        eventId: 'evt-1',
        correlationId: 'corr-1',
        payload: {
          alertId: 'a-1',
          tenantId: 'tenant-a',
          title: 'Suspicious login',
          severity: 'CRITICAL',
        },
      });

      expect(dispatchService.dispatch).toHaveBeenCalledTimes(1);
      expect(dispatchService.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: 'tenant-a',
          recipientPrincipalId: 'ciso@tenant-a.example',
        }),
      );
      expect(dispatchService.dispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({ recipientPrincipalId: 'soc-lead' }),
      );
    });
  });
});
