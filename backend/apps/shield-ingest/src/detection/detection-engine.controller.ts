import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Query,
  Headers,
  Body,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { IsObject, IsOptional, IsString } from 'class-validator';
import {
  DetectionEngineService,
  CreateDetectionRuleDto,
  UpdateDetectionRuleDto,
  PreviewRuleDto,
  RunHistoryDto,
} from './detection-engine.service';
import { requireTenantId } from '../security/tenant-context';

export class TestRuleRequestDto {
  @IsObject()
  sampleEvent!: Record<string, any>;
}

export class ReplayDetectionsRequestDto {
  @IsOptional()
  @IsString()
  tenantId?: string;

  @IsOptional()
  @IsString()
  ruleId?: string;
}

@Controller('api/v1/detections')
export class DetectionEngineController {
  constructor(private readonly detectionService: DetectionEngineService) {}

  /**
   * POST /api/v1/detections
   * Create a new detection rule
   */
  @Post()
  async createRule(
    @Headers('x-tenant-id') headerTenantId: string,
    @Body() dto: CreateDetectionRuleDto,
  ) {
    const tenantId = requireTenantId(headerTenantId, dto.tenantId);
    const rule = await this.detectionService.createRule({
      ...dto,
      tenantId,
    });
    return {
      statusCode: HttpStatus.CREATED,
      message: 'Detection rule created successfully',
      data: rule,
    };
  }

  /**
   * GET /api/v1/detections
   * Query detection rules for tenant
   */
  @Get()
  async getRules(
    @Headers('x-tenant-id') headerTenantId: string,
    @Query('tenantId') queryTenantId?: string,
  ) {
    const tenantId = requireTenantId(headerTenantId, queryTenantId);
    const rules = await this.detectionService.getRules(tenantId);
    return {
      statusCode: HttpStatus.OK,
      data: rules,
    };
  }

  /**
   * GET /api/v1/detections/:detectionId
   * Get single detection rule details
   */
  @Get(':detectionId')
  async getRuleById(
    @Headers('x-tenant-id') headerTenantId: string,
    @Param('detectionId') detectionId: string,
  ) {
    const rule = await this.detectionService.getRuleById(
      requireTenantId(headerTenantId),
      detectionId,
    );
    return {
      statusCode: HttpStatus.OK,
      data: rule,
    };
  }

  /**
   * PATCH /api/v1/detections/:detectionId
   * Update detection rule properties
   */
  @Patch(':detectionId')
  async updateRule(
    @Headers('x-tenant-id') headerTenantId: string,
    @Param('detectionId') detectionId: string,
    @Body() dto: UpdateDetectionRuleDto,
  ) {
    const rule = await this.detectionService.updateRule(
      requireTenantId(headerTenantId),
      detectionId,
      dto,
    );
    return {
      statusCode: HttpStatus.OK,
      message: 'Detection rule updated',
      data: rule,
    };
  }

  /**
   * POST /api/v1/detections/:detectionId/test
   * Test detection rule against sample event payload
   */
  /**
   * POST /api/v1/detections/preview
   * How many of the tenant's recent events a rule's conditions would match.
   * Records nothing and raises no alert.
   */
  @Post('preview')
  @HttpCode(HttpStatus.OK)
  async previewRule(
    @Headers('x-tenant-id') headerTenantId: string,
    @Body() dto: PreviewRuleDto,
  ) {
    return {
      statusCode: HttpStatus.OK,
      data: await this.detectionService.previewRule(
        requireTenantId(headerTenantId),
        dto.conditionDefinition,
        dto.limit,
      ),
    };
  }

  /**
   * POST /api/v1/detections/:detectionId/run-history
   * Run a tenant-owned rule over events received earlier. Reports matches; raises
   * alerts only when asked to.
   */
  @Post(':detectionId/run-history')
  @HttpCode(HttpStatus.OK)
  async runHistory(
    @Headers('x-tenant-id') headerTenantId: string,
    @Param('detectionId') detectionId: string,
    @Body() dto: RunHistoryDto,
  ) {
    return {
      statusCode: HttpStatus.OK,
      data: await this.detectionService.runRuleOnHistory(
        requireTenantId(headerTenantId),
        detectionId,
        dto,
      ),
    };
  }

  @Post(':detectionId/test')
  async testRule(
    @Headers('x-tenant-id') headerTenantId: string,
    @Param('detectionId') detectionId: string,
    @Body() dto: TestRuleRequestDto,
  ) {
    const result = await this.detectionService.testRule(
      requireTenantId(headerTenantId),
      detectionId,
      dto.sampleEvent,
    );
    return {
      statusCode: HttpStatus.OK,
      data: result,
    };
  }

  /**
   * POST /api/v1/detections/:detectionId/activate
   * Activate detection rule
   */
  @Post(':detectionId/activate')
  async activateRule(
    @Headers('x-tenant-id') headerTenantId: string,
    @Param('detectionId') detectionId: string,
  ) {
    const rule = await this.detectionService.activateRule(
      requireTenantId(headerTenantId),
      detectionId,
    );
    return {
      statusCode: HttpStatus.OK,
      message: 'Detection rule activated',
      data: rule,
    };
  }

  /**
   * POST /api/v1/detections/:detectionId/disable
   * Disable detection rule
   */
  @Post(':detectionId/disable')
  async disableRule(
    @Headers('x-tenant-id') headerTenantId: string,
    @Param('detectionId') detectionId: string,
  ) {
    const rule = await this.detectionService.disableRule(
      requireTenantId(headerTenantId),
      detectionId,
    );
    return {
      statusCode: HttpStatus.OK,
      message: 'Detection rule disabled',
      data: rule,
    };
  }

  /**
   * POST /api/v1/detections/:detectionId/replay
   * Replay detection rule over historical normalized events
   */
  @Post(':detectionId/replay')
  async replayRule(
    @Param('detectionId') detectionId: string,
    @Headers('x-tenant-id') headerTenantId: string,
    @Body() body: ReplayDetectionsRequestDto,
  ) {
    const tenantId = requireTenantId(headerTenantId, body.tenantId);
    const result = await this.detectionService.replayDetections(
      tenantId,
      detectionId,
    );
    return {
      statusCode: HttpStatus.OK,
      message: 'Detection replay completed',
      data: result,
    };
  }
}
