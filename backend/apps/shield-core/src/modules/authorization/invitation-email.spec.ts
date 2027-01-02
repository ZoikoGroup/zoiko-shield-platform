import { AuthorizationService } from './authorization.service';
import { TransactionalEmailService } from '../notification/transactional-email.service';
import type { PrismaService } from '../../prisma/prisma.service';
import type { MailService } from '../identity-adapter/mail.service';

describe('Invitation email delivery & status reporting (Bug #3)', () => {
  function makePrisma() {
    return {
      role: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'role-analyst',
          code: 'SECURITY_ANALYST',
          name: 'Security Analyst',
          roleLevel: 'TENANT',
          tenantId: null,
        }),
      },
      invitation: {
        create: jest.fn().mockImplementation(async ({ data }) => ({
          id: 'inv-1',
          ...data,
        })),
      },
      tenant: {
        findUnique: jest.fn().mockResolvedValue({ name: 'Acme Security' }),
      },
      identityEvent: {
        create: jest.fn().mockResolvedValue({}),
      },
    } as unknown as PrismaService;
  }

  it('passes tenant display name and returns PROVIDER_ACCEPTED when MailService succeeds', async () => {
    const prisma = makePrisma();
    const mailService = {
      sendMemberInvitationWithStatus: jest.fn().mockResolvedValue({
        inviteUrl: 'https://app.zoikoshield.com/accept-invite?token=abc&type=member',
        deliveryStatus: 'PROVIDER_ACCEPTED',
      }),
    } as unknown as MailService;

    const service = new AuthorizationService(prisma, mailService);
    const result = await service.createInvitation({
      tenantId: 'tenant-1',
      invitedEmail: 'analyst@acme.test',
      roleId: 'role-analyst',
      invitedById: 'owner-1',
    });

    expect(result.emailDeliveryStatus).toBe('PROVIDER_ACCEPTED');
    expect(result.emailDeliveryError).toBeUndefined();
    expect(mailService.sendMemberInvitationWithStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'analyst@acme.test',
        tenantId: 'tenant-1',
        organizationName: 'Acme Security',
        roleName: 'Security Analyst',
      }),
    );
  });

  it('reports NOT_CONFIGURED honestly when MailService is not configured', async () => {
    const prisma = makePrisma();
    const mailService = {
      sendMemberInvitationWithStatus: jest.fn().mockResolvedValue({
        inviteUrl: 'https://app.zoikoshield.com/accept-invite?token=abc&type=member',
        deliveryStatus: 'NOT_CONFIGURED',
        deliveryError: 'SMTP email transport is not configured.',
      }),
    } as unknown as MailService;

    const service = new AuthorizationService(prisma, mailService);
    const result = await service.createInvitation({
      tenantId: 'tenant-1',
      invitedEmail: 'analyst@acme.test',
      roleId: 'role-analyst',
      invitedById: 'owner-1',
    });

    expect(result.emailDeliveryStatus).toBe('NOT_CONFIGURED');
    expect(result.emailDeliveryError).toContain('SMTP');
  });

  it('reports NOT_CONFIGURED with explanation when MailService is unavailable', async () => {
    const prisma = makePrisma();
    const service = new AuthorizationService(prisma, undefined);

    const result = await service.createInvitation({
      tenantId: 'tenant-1',
      invitedEmail: 'analyst@acme.test',
      roleId: 'role-analyst',
      invitedById: 'owner-1',
    });

    expect(result.emailDeliveryStatus).toBe('NOT_CONFIGURED');
    expect(result.emailDeliveryError).toContain('MailService');
  });

  it('renders a valid ZS-EML-ORG-002 invitation email with escaped HTML and join link via legacy fallback', async () => {
    const fakeTemplateEngine = {
      hasTemplate: () => false,
      render: jest.fn(),
    } as any;
    const svc = new TransactionalEmailService(fakeTemplateEngine);
    const receipt = await svc.dispatchTransactionalEmail({
      tenantId: 'tenant-1',
      templateKey: 'ZS-EML-ORG-002',
      recipients: [{ email: 'invitee@acme.test', name: 'Invitee' }],
      variables: {
        organization_name: 'Acme <Corp>',
        invited_role_label: 'Tenant Admin',
        inviter_display_name: 'Jane Owner',
        invitation_url:
          'https://app.zoikoshield.com/accept-invite?token=tok123&type=member',
        invitation_expires_at_local: '2027-01-08T12:00:00Z',
        referenceId: 'ref-org-002-test',
      },
    });

    expect(receipt.subject).toContain('Acme <Corp>');
    expect(receipt.htmlBody).toContain('Acme &lt;Corp&gt;');
    expect(receipt.htmlBody).toContain('https://app.zoikoshield.com/accept-invite?token=tok123&amp;type=member');
    expect(receipt.textBody).toContain('https://app.zoikoshield.com/accept-invite?token=tok123&type=member');
    expect(receipt.textBody).toContain('Tenant Admin');
    expect(receipt.textBody).toContain('2027-01-08T12:00:00Z');
  });
});
