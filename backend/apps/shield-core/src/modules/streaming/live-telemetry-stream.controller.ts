import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Body,
  Headers,
  Query,
  Req,
  Sse,
  HttpCode,
  HttpStatus,
  MessageEvent,
  UseGuards,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { LiveTelemetryStreamService } from './live-telemetry-stream.service';
import {
  BroadcastStreamEventDto,
  TriggerSimulatedEventDto,
} from './dto/streaming.dto';
import { JwtAuthGuard } from '../identity-adapter/guards/jwt-auth.guard';
import { PermissionsGuard } from '../authorization/guards/permissions.guard';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('api/v1/streaming')
export class LiveTelemetryStreamController {
  constructor(private readonly streamService: LiveTelemetryStreamService) {}

  /**
   * SSE Stream Endpoint: GET /api/v1/streaming/events
   * Delivers real-time tenant-isolated security telemetry, alerts, and JIT state changes.
   */
  @Sse('events')
  streamEvents(
    @Req() req: { user?: { tenantId?: string; role?: string; isSuperAdmin?: boolean; roles?: string[] } },
    @Headers('x-tenant-id') headerTenantId?: string,
    @Query('tenantId') queryTenantId?: string,
    @Query('superAdmin') isSuperAdminQuery?: string,
  ): Observable<MessageEvent> {
    const user = req?.user;
    const isPlatformSuperAdmin =
      user?.isSuperAdmin === true ||
      user?.role === 'SUPER_ADMIN' ||
      (Array.isArray(user?.roles) && user.roles.includes('SUPER_ADMIN'));

    // E01: Never trust untrusted ?superAdmin=true from a non-super-admin principal
    if (isSuperAdminQuery === 'true' && !isPlatformSuperAdmin) {
      throw new ForbiddenException(
        'Super-admin telemetry stream requires verified SUPER_ADMIN principal claims.',
      );
    }

    const requestedTenant = headerTenantId || queryTenantId;
    const authenticatedTenant = user?.tenantId;

    if (!isPlatformSuperAdmin) {
      if (!authenticatedTenant) {
        throw new ForbiddenException(
          'Authenticated tenant context is required for telemetry streaming.',
        );
      }
      if (requestedTenant && requestedTenant !== authenticatedTenant) {
        throw new ForbiddenException(
          'Cross-tenant telemetry stream request denied.',
        );
      }
      return this.streamService.subscribeTenantStream(
        authenticatedTenant,
        false,
      ) as Observable<MessageEvent>;
    }

    const resolvedTenant = requestedTenant || authenticatedTenant;
    if (!resolvedTenant && isSuperAdminQuery !== 'true') {
      throw new BadRequestException(
        'Explicit tenantId or superAdmin=true is required for platform operator stream.',
      );
    }

    return this.streamService.subscribeTenantStream(
      resolvedTenant || 'platform',
      isSuperAdminQuery === 'true',
    ) as Observable<MessageEvent>;
  }

  private assertAuthorizedTargetTenant(
    req: {
      user?: {
        tenantId?: string;
        role?: string;
        isSuperAdmin?: boolean;
        roles?: string[];
      };
    },
    requestedTenantId?: string,
  ): string {
    const user = req?.user;
    const isPlatformSuperAdmin =
      user?.isSuperAdmin === true ||
      user?.role === 'SUPER_ADMIN' ||
      (Array.isArray(user?.roles) && user.roles.includes('SUPER_ADMIN'));
    const authenticatedTenant = user?.tenantId;

    if (!isPlatformSuperAdmin) {
      if (!authenticatedTenant) {
        throw new ForbiddenException(
          'Authenticated tenant context is required for telemetry broadcast.',
        );
      }
      if (requestedTenantId && requestedTenantId !== authenticatedTenant) {
        throw new ForbiddenException(
          'Cross-tenant telemetry event injection denied.',
        );
      }
      return authenticatedTenant;
    }

    const resolvedTenant = requestedTenantId || authenticatedTenant;
    if (!resolvedTenant || resolvedTenant === 'default-tenant' || resolvedTenant === 'tenant-default') {
      throw new BadRequestException(
        'Explicit valid tenantId is required for telemetry broadcast.',
      );
    }
    return resolvedTenant;
  }

  /**
   * POST /api/v1/streaming/broadcast
   * Internal ingestion gateway for microservices to broadcast real-time events.
   */
  @Post('broadcast')
  @HttpCode(HttpStatus.OK)
  broadcastEvent(
    @Req()
    req: {
      user?: {
        tenantId?: string;
        role?: string;
        isSuperAdmin?: boolean;
        roles?: string[];
      };
    },
    @Body() dto: BroadcastStreamEventDto,
  ) {
    const authorizedTenantId = this.assertAuthorizedTargetTenant(
      req,
      dto.tenantId,
    );
    const published = this.streamService.publishEvent({
      eventType: dto.eventType,
      tenantId: authorizedTenantId,
      payload: dto.payload,
    });

    return {
      status: 'BROADCAST_SUCCESS',
      eventId: published.eventId,
      timestamp: published.timestamp,
    };
  }

  /**
   * POST /api/v1/streaming/simulate
   * Triggers synthetic real-time event simulation for isolated test/demo environments.
   */
  @Post('simulate')
  @HttpCode(HttpStatus.OK)
  simulateLiveEvent(
    @Req()
    req: {
      user?: {
        tenantId?: string;
        role?: string;
        isSuperAdmin?: boolean;
        roles?: string[];
      };
    },
    @Body() dto: TriggerSimulatedEventDto,
  ) {
    if (
      process.env.NODE_ENV === 'production' &&
      process.env.ENABLE_DEMO_SIMULATION !== 'true'
    ) {
      throw new ForbiddenException(
        'Synthetic telemetry simulation is disabled in production.',
      );
    }
    const tenantId = this.assertAuthorizedTargetTenant(req, dto.tenantId);

    let event;
    switch (dto.eventType) {
      case 'ALERT':
        event = this.streamService.simulateAlertStream(tenantId, {
          alertId: `INC-STREAM-${Date.now().toString().slice(-4)}`,
          title: 'Real-Time EDR Lateral Movement Detected on srv-prod-db-02',
          severity: 'CRITICAL',
          ...(dto.customPayload || {}),
        });
        break;

      case 'JIT':
        event = this.streamService.simulateJitStream(tenantId, {
          requestId: `jit-live-${Date.now().toString().slice(-4)}`,
          requester: 'admin-lead-ops',
          status: 'APPROVED',
          durationMinutes: 60,
          ...(dto.customPayload || {}),
        });
        break;

      case 'MERKLE':
        event = this.streamService.simulateMerkleCommitStream(tenantId, {
          epochBlockNumber: 1044,
          merkleRootHex:
            '9f8e7d6c5b4a3210fedcba9876543210abcdef0123456789abcdef0123456789',
          leafCount: 48,
          ...(dto.customPayload || {}),
        });
        break;

      case 'FREEZE':
        event = this.streamService.publishEvent({
          eventType: 'EMERGENCY_FREEZE_TOGGLED',
          tenantId,
          payload: {
            isFrozen: true,
            actor: 'secops-emergency-commander',
            reason: 'Synthetic Kill-Switch Drill',
            ...(dto.customPayload || {}),
          },
        });
        break;

      default:
        throw new BadRequestException(
          `Unsupported eventType '${dto.eventType}'`,
        );
    }

    return {
      status: 'SIMULATED',
      event,
    };
  }

  /**
   * GET /api/v1/streaming/health
   */
  @Get('health')
  getStreamingHealth() {
    return {
      status: 'HEALTHY',
      service: 'shield-core-streaming',
      protocol: 'Server-Sent Events (SSE) / RFC 8895',
      timestamp: new Date().toISOString(),
    };
  }
}
