import { BadRequestException, NotFoundException } from '@nestjs/common';
import { EmailSecurityInternalController } from './email-security-internal.controller';

describe('EmailSecurityInternalController', () => {
  const emailService = {
    ingestMailEvent: jest.fn(),
  } as any;

  it('reveals JSON PHASE2_WRITE credential for a tenant and provider', async () => {
    const vault = {
      revealLatestActive: jest.fn(async () =>
        JSON.stringify({
          accessToken: 'tok-tenant-a',
          quarantineFolderId: 'qf-1',
        }),
      ),
    } as any;
    const ctrl = new EmailSecurityInternalController(emailService, vault);

    const res = await ctrl.getPhase2WriteCredential(
      'tenant-a',
      'MICROSOFT_365',
    );
    expect(res).toEqual({
      accessToken: 'tok-tenant-a',
      quarantineFolderId: 'qf-1',
    });
    expect(vault.revealLatestActive).toHaveBeenCalledWith(
      'tenant-a',
      'PHASE2_WRITE',
      'MICROSOFT_365',
    );
  });

  it('wraps plain token strings as { accessToken }', async () => {
    const vault = {
      revealLatestActive: jest.fn(async () => 'plain-token-123'),
    } as any;
    const ctrl = new EmailSecurityInternalController(emailService, vault);

    const res = await ctrl.getPhase2WriteCredential(
      'tenant-a',
      'GOOGLE_WORKSPACE',
    );
    expect(res).toEqual({ accessToken: 'plain-token-123' });
  });

  it('throws 404 when no active PHASE2_WRITE credential exists', async () => {
    const vault = {
      revealLatestActive: jest.fn(async () => null),
    } as any;
    const ctrl = new EmailSecurityInternalController(emailService, vault);

    await expect(
      ctrl.getPhase2WriteCredential('tenant-b', 'MICROSOFT_365'),
    ).rejects.toThrow(NotFoundException);
  });

  it('throws 400 when tenantId or provider is invalid', async () => {
    const ctrl = new EmailSecurityInternalController(emailService);
    await expect(
      ctrl.getPhase2WriteCredential('', 'MICROSOFT_365'),
    ).rejects.toThrow(BadRequestException);
    await expect(
      ctrl.getPhase2WriteCredential('tenant-a', 'UNKNOWN_PROVIDER'),
    ).rejects.toThrow(BadRequestException);
  });
});
