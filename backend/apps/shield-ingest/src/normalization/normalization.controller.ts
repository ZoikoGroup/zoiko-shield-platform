import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Headers,
  Body,
  HttpStatus,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { NormalizationService } from './normalization.service';
import { TelemetryReconciliationService } from '../ingestion/telemetry-reconciliation.service';
import { requireTenantId } from '../security/tenant-context';
import { boundedTake } from '../../../../libs/database/src';

export class ReplayQueryDto {
  tenantId?: string;
  connectorId?: string;
}

@Controller('api/v1')
export class NormalizationController {
  constructor(
    private readonly normalizationService: NormalizationService,
    @Optional()
    private readonly telemetryReconciliation?: TelemetryReconciliationService,
  ) {}

  /**
   * GET /api/v1/events
   * Query normalized events for tenant
   */
  @Get('events')
  async getNormalizedEvents(
    @Headers('x-tenant-id') headerTenantId: string,
    @Query('tenantId') queryTenantId?: string,
    @Query('limit') limit?: number,
  ) {
    const tenantId = requireTenantId(headerTenantId, queryTenantId);
    const events = await this.normalizationService.getNormalizedEvents(
      tenantId,
      limit ? Number(limit) : 50,
    );
    return {
      statusCode: HttpStatus.OK,
      data: events,
    };
  }

  /**
   * GET /api/v1/events/:eventId
   * Get single normalized event record
   */
  @Get('events/:eventId')
  async getNormalizedEventById(
    @Headers('x-tenant-id') headerTenantId: string,
    @Param('eventId') eventId: string,
  ) {
    const event = await this.normalizationService.getNormalizedEventById(
      requireTenantId(headerTenantId),
      eventId,
    );
    return {
      statusCode: HttpStatus.OK,
      data: event,
    };
  }

  /**
   * GET /api/v1/quarantine
   * Query quarantined events for tenant
   */
  @Get('quarantine')
  async getQuarantinedEvents(
    @Headers('x-tenant-id') headerTenantId: string,
    @Query('tenantId') queryTenantId?: string,
    @Query('limit') limit?: string,
  ) {
    const tenantId = requireTenantId(headerTenantId, queryTenantId);
    const quarantined = await this.normalizationService.getQuarantinedEvents(
      tenantId,
      boundedTake(limit),
    );
    return {
      statusCode: HttpStatus.OK,
      data: quarantined,
    };
  }

  /**
   * POST /api/v1/quarantine/:eventId/reprocess
   * Reprocess a quarantined event
   */
  @Post('quarantine/:eventId/reprocess')
  async reprocessQuarantinedEvent(
    @Headers('x-tenant-id') headerTenantId: string,
    @Param('eventId') quarantineId: string,
  ) {
    const result = await this.normalizationService.reprocessQuarantinedEvent(
      requireTenantId(headerTenantId),
      quarantineId,
    );
    return {
      statusCode: HttpStatus.OK,
      message: 'Quarantine reprocessed',
      data: result,
    };
  }

  /**
   * POST /api/v1/events/replay
   * Idempotent replay of raw events
   */
  @Post('events/replay')
  async replayEvents(
    @Headers('x-tenant-id') headerTenantId: string,
    @Body() body: ReplayQueryDto,
  ) {
    const tenantId = requireTenantId(headerTenantId, body.tenantId);
    const result = await this.normalizationService.replayEvents(
      tenantId,
      body.connectorId,
    );
    return {
      statusCode: HttpStatus.OK,
      message: 'Event replay execution completed',
      data: result,
    };
  }

  /**
   * Addendum 01 Scenario A (G06-03 / G09): Record a half-open `[startIso, endIso)` feed gap.
   */
  @Post('events/coverage-gaps')
  async recordCoverageGap(
    @Headers('x-tenant-id') headerTenantId: string,
    @Body()
    body: {
      connectorId: string;
      startIso: string;
      endIso: string;
      reason?: string;
    },
  ) {
    if (!this.telemetryReconciliation) {
      throw new ServiceUnavailableException(
        'TelemetryReconciliationService is not configured',
      );
    }
    const tenantId = requireTenantId(headerTenantId);
    return {
      statusCode: HttpStatus.CREATED,
      data: await this.telemetryReconciliation.recordCoverageGap(
        tenantId,
        body.connectorId,
        body.startIso,
        body.endIso,
        body.reason,
      ),
    };
  }

  @Get('events/coverage-gaps')
  async getCoverageGaps(
    @Headers('x-tenant-id') headerTenantId: string,
    @Query('connectorId') connectorId: string,
  ) {
    if (!this.telemetryReconciliation) {
      return { statusCode: HttpStatus.OK, data: [] };
    }
    const tenantId = requireTenantId(headerTenantId);
    return {
      statusCode: HttpStatus.OK,
      data: await this.telemetryReconciliation.getMissingCoverageIntervals(
        tenantId,
        connectorId,
      ),
    };
  }

  @Post('events/coverage-gaps/partial-replay')
  async applyPartialRecoveryReplay(
    @Headers('x-tenant-id') headerTenantId: string,
    @Body()
    body: {
      connectorId: string;
      startIso: string;
      endIso: string;
      sourceEventIds: string[];
    },
  ) {
    if (!this.telemetryReconciliation) {
      throw new ServiceUnavailableException(
        'TelemetryReconciliationService is not configured',
      );
    }
    const tenantId = requireTenantId(headerTenantId);
    return {
      statusCode: HttpStatus.OK,
      data: await this.telemetryReconciliation.applyPartialRecoveryReplay({
        tenantId,
        connectorId: body.connectorId,
        startIso: body.startIso,
        endIso: body.endIso,
        sourceEventIds: body.sourceEventIds ?? [],
      }),
    };
  }

  @Post('events/coverage-exports')
  async createCoverageExportSnapshot(
    @Headers('x-tenant-id') headerTenantId: string,
    @Body()
    body: {
      exportId: string;
      connectorId: string;
      connectorHealthyAtExport: boolean;
      exportedAtIso?: string;
      supersedesExportId?: string | null;
    },
  ) {
    if (!this.telemetryReconciliation) {
      throw new ServiceUnavailableException(
        'TelemetryReconciliationService is not configured',
      );
    }
    const tenantId = requireTenantId(headerTenantId);
    return {
      statusCode: HttpStatus.CREATED,
      data: await this.telemetryReconciliation.createCoverageExportSnapshot({
        exportId: body.exportId,
        tenantId,
        connectorId: body.connectorId,
        connectorHealthyAtExport: body.connectorHealthyAtExport,
        exportedAtIso: body.exportedAtIso,
        supersedesExportId: body.supersedesExportId ?? null,
      }),
    };
  }
}
