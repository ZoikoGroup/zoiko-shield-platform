import {
  Controller,
  Post,
  Get,
  Param,
  Headers,
  Query,
  Body,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import {
  IsBoolean,
  IsDefined,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ResponseProposalService } from '../services/response-proposal.service';
import { JwtAuthGuard } from '../../identity-adapter/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../authorization/guards/permissions.guard';
import { CurrentUser } from '../../identity-adapter/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../identity-adapter/interfaces/jwt-payload.interface';
import { requireTenantId, requireEnvironmentId } from '../../../tenant-context';
import { HumanAuthorityAttestationDto } from '../../human-authority/human-authority.dto';
import { RequireHumanAuthority } from '../../human-authority/human-authority.decorator';
import { HumanAuthorityGuard } from '../../human-authority/human-authority.guard';

// The global ValidationPipe runs with whitelist: true, which strips every
// property that carries no class-validator decorator.
export class CreateProposalDto {
  @IsOptional()
  @IsString()
  @MaxLength(256)
  environmentId?: string;

  // Accepted for compatibility but ignored: the :caseId path parameter is
  // what the proposal is attached to.
  @IsOptional()
  @IsString()
  @MaxLength(256)
  caseId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  alertId?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  targetType!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  targetId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  actionType!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  reason!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  recommendationSource!: string;

  @IsOptional()
  @IsBoolean()
  reversible?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  rollbackActionType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  residualRisk?: string;
}

export class ApproveProposalDto {
  // Was undecorated, so whitelist stripped it even though humanAuthority
  // below validated.
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  reason?: string;

  @IsDefined()
  @ValidateNested()
  @Type(() => HumanAuthorityAttestationDto)
  humanAuthority!: HumanAuthorityAttestationDto;
}

export class RejectProposalDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  reason!: string;
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('api/v1')
export class ResponseProposalController {
  constructor(
    private readonly responseProposalService: ResponseProposalService,
  ) {}

  private resolveTenantId(headerTenantId: string): string {
    return requireTenantId(headerTenantId);
  }

  private resolveEnvironmentId(
    headerEnvironmentId?: string,
    dtoEnvironmentId?: string,
    userEnvironmentId?: string | null,
  ): string {
    return requireEnvironmentId(
      headerEnvironmentId,
      dtoEnvironmentId,
      userEnvironmentId,
    );
  }

  @Post('cases/:caseId/response-proposals')
  async create(
    @Headers('x-tenant-id') headerTenantId: string,
    @Param('caseId') caseId: string,
    @Body() dto: CreateProposalDto,
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-environment-id') headerEnvironmentId?: string,
  ) {
    const tenantId = this.resolveTenantId(headerTenantId);
    const environmentId = this.resolveEnvironmentId(
      headerEnvironmentId,
      dto.environmentId,
      user?.environmentId,
    );
    const proposal = await this.responseProposalService.createProposal({
      tenantId,
      environmentId,
      caseId,
      alertId: dto.alertId,
      targetType: dto.targetType,
      targetId: dto.targetId,
      actionType: dto.actionType,
      reason: dto.reason,
      requestedBy: user.id,
      recommendationSource: dto.recommendationSource,
      reversible: dto.reversible,
      rollbackActionType: dto.rollbackActionType,
      residualRisk: dto.residualRisk,
    });
    return { statusCode: HttpStatus.CREATED, data: proposal };
  }

  @Get('cases/:caseId/response-proposals')
  async listForCase(
    @Headers('x-tenant-id') headerTenantId: string,
    @Param('caseId') caseId: string,
  ) {
    const tenantId = this.resolveTenantId(headerTenantId);
    const proposals = await this.responseProposalService.listForCase(
      tenantId,
      caseId,
    );
    return { statusCode: HttpStatus.OK, tenantId, caseId, proposals };
  }

  @Get('response-proposals')
  async listForTenant(
    @Headers('x-tenant-id') headerTenantId: string,
    @Query('limit') limit?: string,
  ) {
    const tenantId = this.resolveTenantId(headerTenantId);
    const proposals = await this.responseProposalService.listForTenant(
      tenantId,
      limit ? Number(limit) : undefined,
    );
    return { statusCode: HttpStatus.OK, tenantId, proposals };
  }

  @Get('response-proposals/:proposalId')
  async getById(
    @Headers('x-tenant-id') headerTenantId: string,
    @Param('proposalId') proposalId: string,
  ) {
    const tenantId = this.resolveTenantId(headerTenantId);
    const proposal = await this.responseProposalService.getById(
      tenantId,
      proposalId,
    );
    return { statusCode: HttpStatus.OK, data: proposal };
  }

  @Post('response-proposals/:proposalId/approve')
  @UseGuards(HumanAuthorityGuard)
  @RequireHumanAuthority(
    'HIGH_IMPACT_RESPONSE_AUTHORIZATION',
    'ActionProposal',
    'proposalId',
  )
  async approve(
    @Headers('x-tenant-id') headerTenantId: string,
    @Param('proposalId') proposalId: string,
    @Body() dto: ApproveProposalDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const tenantId = this.resolveTenantId(headerTenantId);
    const approval = await this.responseProposalService.approve({
      tenantId,
      proposalId,
      approverId: user.id,
      reason: dto.reason,
    });
    return { statusCode: HttpStatus.OK, data: approval };
  }

  @Post('response-proposals/:proposalId/reject')
  async reject(
    @Headers('x-tenant-id') headerTenantId: string,
    @Param('proposalId') proposalId: string,
    @Body() dto: RejectProposalDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const tenantId = this.resolveTenantId(headerTenantId);
    const proposal = await this.responseProposalService.reject({
      tenantId,
      proposalId,
      actorId: user.id,
      reason: dto.reason,
    });
    return { statusCode: HttpStatus.OK, data: proposal };
  }

  @Post('response-proposals/:proposalId/simulate')
  async simulate(
    @Headers('x-tenant-id') headerTenantId: string,
    @Param('proposalId') proposalId: string,
  ) {
    const simulation = await this.responseProposalService.getSimulation(
      this.resolveTenantId(headerTenantId),
      proposalId,
    );
    return {
      statusCode: HttpStatus.OK,
      data: simulation,
    };
  }

  @Post('response/freeze')
  async freezeResponse(
    @Headers('x-tenant-id') headerTenantId: string,
    @Body() body: { reason?: string },
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const freeze = await this.responseProposalService.freezeTenant(
      this.resolveTenantId(headerTenantId),
      user.id,
      body?.reason ?? '',
    );
    return { statusCode: HttpStatus.OK, frozen: true, data: freeze };
  }

  @Post('response/unfreeze')
  async unfreezeResponse(@Headers('x-tenant-id') headerTenantId: string) {
    const result = await this.responseProposalService.unfreezeTenant(
      this.resolveTenantId(headerTenantId),
    );
    return { statusCode: HttpStatus.OK, ...result };
  }

  @Get('response/freeze-status')
  async getFreezeStatus(@Headers('x-tenant-id') headerTenantId: string) {
    const result = await this.responseProposalService.getFreezeStatus(
      this.resolveTenantId(headerTenantId),
    );
    return { statusCode: HttpStatus.OK, ...result };
  }
}
