import {
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { of } from 'rxjs';
import { HttpLoggingInterceptor } from '../observability/http-logging.interceptor';
import { SlackChannelService } from './notification/channels/slack-channel.service';
import { TeamsChannelService } from './notification/channels/teams-channel.service';
import { LiveTelemetryStreamController } from './streaming/live-telemetry-stream.controller';
import { ScimController } from './identity-adapter/scim/scim.controller';
import { CoreAssuranceEvaluatorService } from './continuous-assurance/core-assurance-evaluator.service';
import { DoraComplianceService } from './sector-packs/dora-compliance.service';
import { Nis2ComplianceService } from './sector-packs/nis2-compliance.service';
import { PciDssComplianceService } from './sector-packs/pci-dss-compliance.service';
import { PaymentMethodService } from './payments/payment-method.service';

describe('Master Reconciliation C2 Regressions — R02, R08, E01, E11, E12, E15, W06', () => {
  const originalEnv = process.env;

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('R02: HttpLoggingInterceptor redacts raw invitation tokens from structured HTTP logs', (done) => {
    const interceptor = new HttpLoggingInterceptor('shield-core');
    const logSpy = jest
      .spyOn((interceptor as any).logger, 'log')
      .mockImplementation(() => undefined);

    const mockContext = {
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'POST',
          path: '/api/v1/auth/owner-invitations/super-secret-raw-token-999/start',
          headers: { 'x-tenant-id': 'tenant-a' },
        }),
        getResponse: () => ({ statusCode: 200 }),
      }),
    } as any;

    interceptor.intercept(mockContext, { handle: () => of({ ok: true }) }).subscribe({
      complete: () => {
        expect(logSpy).toHaveBeenCalledTimes(1);
        const logged = String(logSpy.mock.calls[0][0]);
        expect(logged).not.toContain('super-secret-raw-token-999');
        expect(logged).toContain('/owner-invitations/[REDACTED]/start');
        logSpy.mockRestore();
        done();
      },
    });
  });

  it('R08: SlackChannelService and TeamsChannelService fail closed when webhook URLs are unconfigured', async () => {
    delete process.env.SLACK_NOTIFICATION_WEBHOOK_URL;
    delete process.env.TEAMS_NOTIFICATION_WEBHOOK_URL;

    const slack = new SlackChannelService();
    const teams = new TeamsChannelService();

    const slackRes = await slack.send({
      recipientPrincipalId: 'user-1',
      body: 'test alert',
    });
    const teamsRes = await teams.send({
      recipientPrincipalId: 'user-1',
      body: 'test alert',
    });

    expect(slackRes.delivered).toBe(false);
    expect(slackRes.errorCode).toBe('SLACK_NOT_CONFIGURED');
    expect(teamsRes.delivered).toBe(false);
    expect(teamsRes.errorCode).toBe('TEAMS_NOT_CONFIGURED');
  });

  it('E01: LiveTelemetryStreamController blocks cross-tenant broadcast/simulate injection', () => {
    const streamService = {
      publishEvent: jest.fn(),
      simulateAlertStream: jest.fn(),
    } as any;
    const ctrl = new LiveTelemetryStreamController(streamService);

    expect(() =>
      ctrl.broadcastEvent(
        { user: { tenantId: 'tenant-a', role: 'SECURITY_ANALYST' } },
        { eventType: 'ALERT', tenantId: 'tenant-b', payload: {} } as any,
      ),
    ).toThrow(ForbiddenException);

    expect(streamService.publishEvent).not.toHaveBeenCalled();

    process.env = { ...originalEnv, NODE_ENV: 'production' };
    delete process.env.ENABLE_DEMO_SIMULATION;
    expect(() =>
      ctrl.simulateLiveEvent(
        { user: { tenantId: 'tenant-a', role: 'SECURITY_ANALYST' } },
        { eventType: 'ALERT', tenantId: 'tenant-a' } as any,
      ),
    ).toThrow(ForbiddenException);
  });

  it('E01: ScimController rejects tenant-default and cross-tenant header spoofing', () => {
    const scimService = { listUsers: jest.fn() } as any;
    const ctrl = new ScimController(scimService);

    expect(() =>
      ctrl.listUsers(
        { user: { tenantId: 'tenant-a' } },
        'tenant-default',
      ),
    ).toThrow(BadRequestException);

    expect(() =>
      ctrl.listUsers(
        { user: { tenantId: 'tenant-a' } },
        'tenant-b',
      ),
    ).toThrow(ForbiddenException);

    expect(scimService.listUsers).not.toHaveBeenCalled();
  });

  it('E11: CoreAssuranceEvaluatorService never issues unconditional PASS on missing metrics or expired exceptions', () => {
    const evaluator = new CoreAssuranceEvaluatorService();

    const missingMonitoring = evaluator.evaluateCoreControl({
      tenantId: 'tenant-a',
      environmentId: 'prod',
      controlId: 'SOC2-CC7.2-INCIDENT-MONITORING',
      framework: 'SOC2_TYPE2',
      evidenceDigests: ['sha256:abc'],
      observedMetrics: {},
    });
    expect(missingMonitoring.state).toBe('UNKNOWN');
    expect(missingMonitoring.complianceScore).toBe(0);

    const missingNetwork = evaluator.evaluateCoreControl({
      tenantId: 'tenant-a',
      environmentId: 'prod',
      controlId: 'SOC2-CC6.6-BOUNDARY-PROTECTION',
      framework: 'SOC2_TYPE2',
      evidenceDigests: ['sha256:abc'],
      observedMetrics: {},
    });
    expect(missingNetwork.state).toBe('UNKNOWN');
    expect(missingNetwork.complianceScore).toBe(0);

    const expiredException = evaluator.evaluateCoreControl({
      tenantId: 'tenant-a',
      environmentId: 'prod',
      controlId: 'SOC2-CC6.1-LOGICAL-ACCESS',
      framework: 'SOC2_TYPE2',
      evidenceDigests: ['sha256:abc'],
      exception: {
        exceptionId: 'exc-1',
        approvedBy: 'ciso@example.com',
        expiresAt: '2020-01-01T00:00:00Z',
        rationale: 'Legacy migration',
      },
      observedMetrics: { mfaEnforcedPercent: 100 },
    });
    expect(expiredException.state).toBe('FAILED');
    expect(expiredException.complianceScore).toBe(0);

    const activeException = evaluator.evaluateCoreControl({
      tenantId: 'tenant-a',
      environmentId: 'prod',
      controlId: 'SOC2-CC6.1-LOGICAL-ACCESS',
      framework: 'SOC2_TYPE2',
      evidenceDigests: ['sha256:abc'],
      exception: {
        exceptionId: 'exc-2',
        approvedBy: 'ciso@example.com',
        expiresAt: '2099-01-01T00:00:00Z',
        rationale: 'Approved temporary exception',
      },
      observedMetrics: { mfaEnforcedPercent: 80 },
    });
    expect(activeException.state).toBe('APPROVED_EXCEPTION');
  });

  it('E12: Deferred regulatory packs fail closed outside test and never fabricate COMPLIANT scores', async () => {
    const dora = new DoraComplianceService();
    const nis2 = new Nis2ComplianceService();
    const pci = new PciDssComplianceService();

    // In test env they return honest NOT_EVALUATED (null score), never hardcoded COMPLIANT
    const [doraRes, nis2Res, pciRes] = await Promise.all([
      dora.evaluateTenant('tenant-a'),
      nis2.evaluateTenant('tenant-a'),
      pci.evaluateTenant('tenant-a'),
    ]);
    expect(doraRes.status).toBe('NOT_EVALUATED');
    expect(doraRes.overallScore).toBeNull();
    expect(nis2Res.status).toBe('NOT_EVALUATED');
    expect(nis2Res.domains.supplyChainSecurity.vendorAssessmentsCurrent).toBeNull();
    expect(pciRes.status).toBe('NOT_EVALUATED');
    expect(pciRes.overallScore).toBeNull();

    // In production without ENABLE_DEFERRED_SECTOR_PACKS=true, all three throw ForbiddenException
    process.env = { ...originalEnv, NODE_ENV: 'production' };
    delete process.env.ENABLE_DEFERRED_SECTOR_PACKS;
    await expect(dora.evaluateTenant('tenant-a')).rejects.toThrow(ForbiddenException);
    await expect(nis2.evaluateTenant('tenant-a')).rejects.toThrow(ForbiddenException);
    await expect(pci.evaluateTenant('tenant-a')).rejects.toThrow(ForbiddenException);
  });

  it('E15 / W06: PaymentMethodService scopes accounting handoff strictly to tenant commercial accounts and neutralizes legal entity', async () => {
    const prisma = {
      commercialAccount: {
        findMany: jest.fn().mockResolvedValue([{ id: 'acct-tenant-a' }]),
      },
      commercialInvoice: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      commercialEvent: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: 'evt-1',
          created_at: new Date(),
        }),
      },
    } as any;

    const svc = new PaymentMethodService(prisma);
    await svc.exportAccountingHandoff(
      'tenant-a',
      { periodKey: '2026-12', exportFormat: 'CSV', idempotencyKey: 'idem-1' },
      'actor-1',
    );

    expect(prisma.commercialAccount.findMany).toHaveBeenCalledWith({
      where: {
        tenantBindings: {
          some: { tenant_id: 'tenant-a', status: 'ACTIVE' },
        },
      },
      select: { id: true },
    });
    expect(prisma.commercialInvoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          commercial_account_id: { in: ['acct-tenant-a'] },
        }),
      }),
    );

    delete process.env.VENDOR_LEGAL_ENTITY_NAME;
    const merchant = svc.getSellerMerchantConfig();
    expect(merchant.sellerLegalEntity).not.toBe('Zoiko Tech Inc.');
    expect(merchant.sellerLegalEntity).toContain('Pending');
  });
});
