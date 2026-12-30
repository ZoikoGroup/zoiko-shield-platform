import {
  Body,
  Controller,
  Get,
  Headers,
  HttpStatus,
  Optional,
  Param,
  Patch,
  Post,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { IsIn, IsString, IsUUID } from 'class-validator';
import { JwtAuthGuard } from '../identity-adapter/guards/jwt-auth.guard';
import { PermissionsGuard } from '../authorization/guards/permissions.guard';
import { PlatformPermissionsGuard } from '../authorization/guards/platform-permissions.guard';
import { RequirePlatformPermissions } from '../authorization/decorators/require-platform-permissions.decorator';
import { PERMISSION_CODES } from '../authorization/constants';
import { CurrentUser } from '../identity-adapter/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../identity-adapter/interfaces/jwt-payload.interface';
import { InternalAuthGuard } from '../../internal-client/internal-auth.guard';
import {
  CreateSlaDefinitionDto,
  SlaDefinitionService,
} from './sla-definition.service';
import {
  RecordMeasurementDto,
  SlaMeasurementService,
} from './sla-measurement.service';
import {
  ProposeCreditDto,
  ServiceCreditService,
} from './service-credit.service';
import {
  AutomatedSlaCreditSettlementService,
  OutageIntervalInput,
  SlaCreditBandRule,
} from './automated-sla-credit-settlement.service';
import { requireTenantId } from '../../tenant-context';

export class DecideCreditDto {
  @IsIn(['APPROVED', 'REJECTED'])
  decision!: 'APPROVED' | 'REJECTED';

  @IsString()
  reason!: string;
}

export class PostCreditDto {
  @IsUUID()
  invoiceId!: string;
}

@UseGuards(JwtAuthGuard, PlatformPermissionsGuard)
@RequirePlatformPermissions(PERMISSION_CODES.PLATFORM_SLA_DEFINITION_MANAGE)
@Controller('api/v1/sla/definitions')
export class SlaDefinitionController {
  constructor(private readonly definitionService: SlaDefinitionService) {}

  @Post()
  async create(@Body() dto: CreateSlaDefinitionDto) {
    const definition = await this.definitionService.createDefinition(dto);
    return { statusCode: HttpStatus.CREATED, data: definition };
  }

  @Patch(':id/approve')
  async approve(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const definition = await this.definitionService.approveDefinition(
      id,
      user.id,
    );
    return { statusCode: HttpStatus.OK, data: definition };
  }
}

/** Measurements come from the monitoring/telemetry pipeline, not an interactive session. */
@UseGuards(InternalAuthGuard)
@Controller('api/v1/sla/measurements')
export class SlaMeasurementController {
  constructor(private readonly measurementService: SlaMeasurementService) {}

  @Post()
  async record(
    @Headers('x-tenant-id') headerTenantId: string,
    @Body() dto: RecordMeasurementDto,
  ) {
    const measurement = await this.measurementService.recordMeasurement(
      requireTenantId(headerTenantId),
      dto,
    );
    return { statusCode: HttpStatus.CREATED, data: measurement };
  }

  @Get(':id')
  async get(
    @Headers('x-tenant-id') headerTenantId: string,
    @Param('id') id: string,
  ) {
    const measurement = await this.measurementService.getMeasurementById(
      requireTenantId(headerTenantId),
      id,
    );
    return { statusCode: HttpStatus.OK, data: measurement };
  }
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('api/v1/sla/credits')
export class ServiceCreditController {
  constructor(
    private readonly creditService: ServiceCreditService,
    @Optional()
    private readonly settlementService?: AutomatedSlaCreditSettlementService,
  ) {}

  @Post()
  async propose(
    @Headers('x-tenant-id') headerTenantId: string,
    @Body() dto: ProposeCreditDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const credit = await this.creditService.proposeCredit(
      requireTenantId(headerTenantId),
      dto,
      user.id,
    );
    return { statusCode: HttpStatus.CREATED, data: credit };
  }

  @Get(':id')
  async get(
    @Headers('x-tenant-id') headerTenantId: string,
    @Param('id') id: string,
  ) {
    const credit = await this.creditService.getCreditById(
      requireTenantId(headerTenantId),
      id,
    );
    return { statusCode: HttpStatus.OK, data: credit };
  }

  @Patch(':id/decision')
  async decide(
    @Headers('x-tenant-id') headerTenantId: string,
    @Param('id') id: string,
    @Body() dto: DecideCreditDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const credit = await this.creditService.decideCredit(
      requireTenantId(headerTenantId),
      id,
      user.id,
      dto.decision,
      dto.reason,
    );
    return { statusCode: HttpStatus.OK, data: credit };
  }

  @Patch(':id/post')
  async post(
    @Headers('x-tenant-id') headerTenantId: string,
    @Param('id') id: string,
    @Body() dto: PostCreditDto,
  ) {
    const credit = await this.creditService.postCredit(
      requireTenantId(headerTenantId),
      id,
      dto.invoiceId,
    );
    return { statusCode: HttpStatus.OK, data: credit };
  }

  /**
   * Addendum 01 Scenario E (G12-02 / G05-03 / G08-03): Assess cross-month UTC
   * outages (union before split, unrounded availability, non-stacking, rolling
   * 6-month contract-review flag, and idempotent delta adjustment).
   */
  @Post('assess-cross-month')
  async assessCrossMonth(
    @Headers('x-tenant-id') headerTenantId: string,
    @Body()
    body: {
      contractId: string;
      sourceRevision: string;
      monthlyFeeUsd: number;
      availabilityThresholdPercent: number;
      creditBands: SlaCreditBandRule[];
      outages: OutageIntervalInput[];
      nonStackingOnSameFee?: boolean;
      priorRollingSixMonthMisses?: number;
      originalInvoiceId?: string;
    },
  ) {
    if (!this.settlementService) {
      throw new ServiceUnavailableException(
        'AutomatedSlaCreditSettlementService is not configured',
      );
    }
    const report =
      await this.settlementService.assessCrossMonthOutagesAndSettleDelta({
        tenantId: requireTenantId(headerTenantId),
        contractId: body.contractId,
        sourceRevision: body.sourceRevision,
        monthlyFeeUsd: body.monthlyFeeUsd,
        availabilityThresholdPercent: body.availabilityThresholdPercent,
        creditBands: body.creditBands ?? [],
        outages: body.outages ?? [],
        nonStackingOnSameFee: body.nonStackingOnSameFee,
        priorRollingSixMonthMisses: body.priorRollingSixMonthMisses,
        originalInvoiceId: body.originalInvoiceId,
      });
    return { statusCode: HttpStatus.OK, data: report };
  }
}
