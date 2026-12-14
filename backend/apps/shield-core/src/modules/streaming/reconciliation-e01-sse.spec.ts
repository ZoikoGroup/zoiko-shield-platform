import { ForbiddenException } from '@nestjs/common';
import { of } from 'rxjs';
import { LiveTelemetryStreamController } from './live-telemetry-stream.controller';

describe('Reconciliation E01: SSE Tenant Isolation & SuperAdmin Anti-Spoofing', () => {
  const makeController = () => {
    const streamService = {
      subscribeTenantStream: jest.fn().mockReturnValue(of({ data: '{}' })),
    } as any;
    return {
      controller: new LiveTelemetryStreamController(streamService),
      streamService,
    };
  };

  it('denies forged ?superAdmin=true from a non-super-admin principal', () => {
    const { controller } = makeController();
    expect(() =>
      controller.streamEvents(
        { user: { tenantId: 'tenant-a', role: 'SECURITY_ANALYST' } },
        'tenant-a',
        undefined,
        'true',
      ),
    ).toThrow(ForbiddenException);
  });

  it('denies cross-tenant header/query spoofing', () => {
    const { controller } = makeController();
    expect(() =>
      controller.streamEvents(
        { user: { tenantId: 'tenant-a', role: 'TENANT_ADMIN' } },
        'tenant-b',
        undefined,
        undefined,
      ),
    ).toThrow(ForbiddenException);
  });

  it('denies unauthenticated or missing-tenant principal (never falls back to tenant-default)', () => {
    const { controller } = makeController();
    expect(() =>
      controller.streamEvents({ user: {} }, undefined, undefined, undefined),
    ).toThrow(ForbiddenException);
  });

  it('binds stream strictly to authenticated tenant for normal tenant members', () => {
    const { controller, streamService } = makeController();
    controller.streamEvents(
      { user: { tenantId: 'tenant-a', role: 'TENANT_ADMIN' } },
      'tenant-a',
      undefined,
      undefined,
    );
    expect(streamService.subscribeTenantStream).toHaveBeenCalledWith(
      'tenant-a',
      false,
    );
  });
});
