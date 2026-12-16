import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { PublicEndpoint } from '../../security/endpoint-access.decorator';
import type { SessionMetadata } from '../identity-adapter/session.service';
import { StartOwnerActivationDto } from './dto/start-owner-activation.dto';
import { OwnerActivationService } from './owner-activation.service';

function sessionMetadataFrom(req: Request): SessionMetadata {
  return {
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  };
}

@Controller(['api/v1/auth/owner-invitations', 'auth/owner-invitations'])
export class OwnerActivationController {
  constructor(
    private readonly ownerActivationService: OwnerActivationService,
  ) {}

  /**
   * R02: Preferred non-URL-path inspection route so raw activation tokens
   * never appear in HTTP access logs, proxies, or browser referrers.
   */
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @PublicEndpoint()
  @Post('inspect')
  inspectFromBody(
    @Body('token') bodyToken?: string,
    @Headers('x-invitation-token') headerToken?: string,
  ) {
    const token = (headerToken || bodyToken || '').trim();
    if (!token) {
      throw new BadRequestException('Invitation token is required');
    }
    return this.ownerActivationService.inspect(token);
  }

  /**
   * R02: Preferred non-URL-path activation start route accepting token via
   * request body or x-invitation-token header.
   */
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @PublicEndpoint()
  @Post('start')
  startFromBody(
    @Body() dto: StartOwnerActivationDto & { token?: string },
    @Req() req: Request,
    @Headers('x-invitation-token') headerToken?: string,
  ) {
    const token = (headerToken || dto?.token || '').trim();
    if (!token) {
      throw new BadRequestException('Invitation token is required');
    }
    return this.ownerActivationService.start(
      token,
      dto,
      sessionMetadataFrom(req),
    );
  }

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @PublicEndpoint()
  @Get(':token')
  inspect(@Param('token') token: string) {
    return this.ownerActivationService.inspect(token);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @PublicEndpoint()
  @Post(':token/start')
  start(
    @Param('token') token: string,
    @Body() dto: StartOwnerActivationDto,
    @Req() req: Request,
  ) {
    return this.ownerActivationService.start(
      token,
      dto,
      sessionMetadataFrom(req),
    );
  }
}
