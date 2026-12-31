import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Optional,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { InternalAuthGuard } from '../../internal-client/internal-auth.guard';
import { EmailCredentialVaultService } from './email-credential-vault.service';
import { EmailSecurityService } from './email-security.service';
import { InternalMailEventDto } from './dto/email-security.dto';

const ALLOWED_PHASE2_PROVIDERS = new Set(['MICROSOFT_365', 'GOOGLE_WORKSPACE']);

/**
 * shield-ingest -> shield-core hand-off for Zoiko Mail security events
 * (ZS-UX-EMTI-001 EW06) and shield-action -> shield-core Phase 2 vault lookup.
 * Ingest has already verified the envelope signature, registry, freshness,
 * payload hash and replay receipt.
 */
@Controller('internal/v1/email')
@UseGuards(InternalAuthGuard)
export class EmailSecurityInternalController {
  constructor(
    private readonly emailService: EmailSecurityService,
    @Optional() private readonly vault?: EmailCredentialVaultService,
  ) {}

  @Post('mail-events')
  @HttpCode(HttpStatus.OK)
  async ingestMailEvent(@Body() dto: InternalMailEventDto) {
    const data = await this.emailService.ingestMailEvent(dto);
    return { statusCode: HttpStatus.OK, data };
  }

  /**
   * Internal-only per-tenant PHASE2_WRITE credential reveal for shield-action.
   * Guarded by InternalAuthGuard; returns 404 when no active vault entry exists
   * so shield-action fails closed without falling back to global env tokens.
   */
  @Get('credentials/phase2-write')
  async getPhase2WriteCredential(
    @Query('tenantId') tenantId?: string,
    @Query('provider') provider?: string,
  ) {
    const cleanTenant = tenantId?.trim();
    const cleanProvider = provider?.trim();
    if (!cleanTenant) {
      throw new BadRequestException('tenantId query parameter is required');
    }
    if (!cleanProvider || !ALLOWED_PHASE2_PROVIDERS.has(cleanProvider)) {
      throw new BadRequestException(
        'provider must be MICROSOFT_365 or GOOGLE_WORKSPACE',
      );
    }
    if (!this.vault) {
      throw new NotFoundException('PHASE2_WRITE_VAULT_UNAVAILABLE');
    }
    const plaintext = await this.vault.revealLatestActive(
      cleanTenant,
      'PHASE2_WRITE',
      cleanProvider,
    );
    if (!plaintext) {
      throw new NotFoundException('PHASE2_WRITE_CREDENTIAL_NOT_FOUND');
    }
    try {
      const parsed = JSON.parse(plaintext) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // Plain access token string
    }
    return { accessToken: plaintext };
  }
}
