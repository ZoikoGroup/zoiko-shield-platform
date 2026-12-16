import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Headers,
  Req,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { PlatformPermissionsGuard } from '../../authorization/guards/platform-permissions.guard';
import { RequirePermissions } from '../../authorization/decorators/require-permissions.decorator';
import { ScimService } from './scim.service';
import { CreateScimUserDto } from './dto/scim-user.dto';
import { CreateScimGroupDto } from './dto/scim-group.dto';
import { ScimPatchDto } from './dto/scim-patch.dto';

interface ScimAuthenticatedReq {
  user?: {
    tenantId?: string;
    role?: string;
    isSuperAdmin?: boolean;
    roles?: string[];
  };
}

@Controller('api/v1/scim/v2')
export class ScimController {
  constructor(private readonly scimService: ScimService) {}

  private resolveAuthorizedTenantId(
    req: ScimAuthenticatedReq,
    headerTenantId?: string,
  ): string {
    const user = req?.user;
    const isPlatformAdmin =
      user?.isSuperAdmin === true ||
      user?.role === 'SUPER_ADMIN' ||
      (Array.isArray(user?.roles) && user.roles.includes('SUPER_ADMIN'));
    const normalizedHeader = headerTenantId?.trim();
    if (
      normalizedHeader === 'tenant-default' ||
      normalizedHeader === 'default-tenant'
    ) {
      throw new BadRequestException(
        'A canonical tenant identifier is required (default-tenant is prohibited).',
      );
    }
    if (!isPlatformAdmin) {
      if (!user?.tenantId) {
        throw new ForbiddenException(
          'Authenticated tenant context is required for SCIM operations.',
        );
      }
      if (normalizedHeader && normalizedHeader !== user.tenantId) {
        throw new ForbiddenException(
          'Cross-tenant SCIM operation denied.',
        );
      }
      return user.tenantId;
    }
    const resolved = normalizedHeader || user?.tenantId;
    if (!resolved || resolved === 'tenant-default' || resolved === 'default-tenant') {
      throw new BadRequestException(
        'Explicit valid x-tenant-id header is required for SCIM operations.',
      );
    }
    return resolved;
  }

  @Get('ServiceProviderConfig')
  @UseGuards(JwtAuthGuard, PlatformPermissionsGuard)
  getServiceProviderConfig() {
    return this.scimService.getServiceProviderConfig();
  }

  @Get('ResourceTypes')
  @UseGuards(JwtAuthGuard, PlatformPermissionsGuard)
  getResourceTypes() {
    return this.scimService.getResourceTypes();
  }

  @Get('Users')
  @UseGuards(JwtAuthGuard, PlatformPermissionsGuard)
  @RequirePermissions('identity:users:read')
  listUsers(
    @Req() req: ScimAuthenticatedReq,
    @Headers('x-tenant-id') headerTenantId?: string,
    @Query('startIndex') startIndex = '1',
    @Query('count') count = '100',
  ) {
    const tenantId = this.resolveAuthorizedTenantId(req, headerTenantId);
    return this.scimService.listUsers(
      tenantId,
      parseInt(startIndex, 10) || 1,
      parseInt(count, 10) || 100,
    );
  }

  @Get('Users/:id')
  @UseGuards(JwtAuthGuard, PlatformPermissionsGuard)
  @RequirePermissions('identity:users:read')
  getUser(
    @Req() req: ScimAuthenticatedReq,
    @Headers('x-tenant-id') headerTenantId: string | undefined,
    @Param('id') id: string,
  ) {
    const tenantId = this.resolveAuthorizedTenantId(req, headerTenantId);
    return this.scimService.getUser(tenantId, id);
  }

  @Post('Users')
  @UseGuards(JwtAuthGuard, PlatformPermissionsGuard)
  @RequirePermissions('identity:users:write')
  @HttpCode(HttpStatus.CREATED)
  createUser(
    @Req() req: ScimAuthenticatedReq,
    @Headers('x-tenant-id') headerTenantId: string | undefined,
    @Body() dto: CreateScimUserDto,
  ) {
    const tenantId = this.resolveAuthorizedTenantId(req, headerTenantId);
    return this.scimService.createUser(tenantId, dto);
  }

  @Patch('Users/:id')
  @UseGuards(JwtAuthGuard, PlatformPermissionsGuard)
  @RequirePermissions('identity:users:write')
  patchUser(
    @Req() req: ScimAuthenticatedReq,
    @Headers('x-tenant-id') headerTenantId: string | undefined,
    @Param('id') id: string,
    @Body() patch: ScimPatchDto,
  ) {
    const tenantId = this.resolveAuthorizedTenantId(req, headerTenantId);
    return this.scimService.patchUser(tenantId, id, patch);
  }

  @Delete('Users/:id')
  @UseGuards(JwtAuthGuard, PlatformPermissionsGuard)
  @RequirePermissions('identity:users:write')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteUser(
    @Req() req: ScimAuthenticatedReq,
    @Headers('x-tenant-id') headerTenantId: string | undefined,
    @Param('id') id: string,
  ) {
    const tenantId = this.resolveAuthorizedTenantId(req, headerTenantId);
    await this.scimService.deleteUser(tenantId, id);
  }

  @Get('Groups')
  @UseGuards(JwtAuthGuard, PlatformPermissionsGuard)
  @RequirePermissions('identity:groups:read')
  listGroups(
    @Req() req: ScimAuthenticatedReq,
    @Headers('x-tenant-id') headerTenantId?: string,
    @Query('startIndex') startIndex = '1',
    @Query('count') count = '100',
  ) {
    const tenantId = this.resolveAuthorizedTenantId(req, headerTenantId);
    return this.scimService.listGroups(
      tenantId,
      parseInt(startIndex, 10) || 1,
      parseInt(count, 10) || 100,
    );
  }

  @Post('Groups')
  @UseGuards(JwtAuthGuard, PlatformPermissionsGuard)
  @RequirePermissions('identity:groups:write')
  @HttpCode(HttpStatus.CREATED)
  createGroup(
    @Req() req: ScimAuthenticatedReq,
    @Headers('x-tenant-id') headerTenantId: string | undefined,
    @Body() dto: CreateScimGroupDto,
  ) {
    const tenantId = this.resolveAuthorizedTenantId(req, headerTenantId);
    return this.scimService.createGroup(tenantId, dto);
  }
}
