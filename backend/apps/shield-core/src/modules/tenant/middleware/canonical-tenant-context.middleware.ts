import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NestMiddleware,
} from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { CanonicalContext } from '../interfaces/canonical-context.interface';

const ALLOWED_RESIDENCY_REGIONS = new Set([
  'us-east-1',
  'us-west-2',
  'eu-west-1',
  'eu-central-1',
  'ap-south-1',
]);

export interface RequestWithCanonicalContext extends Request {
  canonicalContext?: CanonicalContext;
  user?: { tenantId?: string; role?: string; isSuperAdmin?: boolean };
}

@Injectable()
export class CanonicalTenantContextMiddleware implements NestMiddleware {
  use(req: RequestWithCanonicalContext, res: Response, next: NextFunction) {
    // Public/health endpoints do not require tenant context
    const publicPaths = [
      '/health',
      '/health/ready',
      '/health/live',
      '/api/v1/auth/login',
    ];
    if (publicPaths.some((p) => req.path.startsWith(p))) {
      return next();
    }

    const tenantId =
      (req.headers['x-tenant-id'] as string) || (req.query?.tenantId as string);
    const environmentId = req.headers['x-environment-id'] as string | undefined;
    const requestId =
      (req.headers['x-request-id'] as string) || `req-${Date.now()}`;
    const correlationId =
      (req.headers['x-correlation-id'] as string) || requestId;
    const purpose =
      (req.headers['x-purpose'] as string) || 'security-monitoring';

    if (tenantId === 'default-tenant') {
      throw new BadRequestException(
        "'default-tenant' is not a valid tenant identifier",
      );
    }

    if (tenantId) {
      // E01: Never allow raw header/query tenantId to override an authenticated principal's tenant
      if (
        req.user?.tenantId &&
        !req.user.isSuperAdmin &&
        req.user.role !== 'SUPER_ADMIN' &&
        req.user.tenantId !== tenantId
      ) {
        throw new ForbiddenException(
          'Cross-tenant context mismatch: header tenantId does not match authenticated session',
        );
      }
      const legalEntityId = req.headers['x-legal-entity-id'] as
        string | undefined;
      const region = req.headers['x-region'] as string | undefined;
      if (!legalEntityId || !environmentId || !region) {
        throw new BadRequestException(
          'x-legal-entity-id, x-environment-id, and x-region are required with tenant context',
        );
      }
      if (!ALLOWED_RESIDENCY_REGIONS.has(region)) {
        throw new BadRequestException(
          `Unsupported or unknown data residency region '${region}' (fail-closed)`,
        );
      }
      req.canonicalContext = {
        tenantId,
        legalEntityId,
        environmentId,
        region,
        actorId: (req.headers['x-actor-id'] as string) || undefined,
        workloadId: (req.headers['x-workload-id'] as string) || undefined,
        correlationId,
        causationId: (req.headers['x-causation-id'] as string) || undefined,
        traceId: (req.headers['x-trace-id'] as string) || correlationId,
        requestId,
        idempotencyKey:
          (req.headers['x-idempotency-key'] as string) || undefined,
        purpose,
        dataClass: (req.headers['x-data-class'] as string) || 'CONFIDENTIAL',
        policyVersion: '1.0.0',
        contractId: 'ERB-01',
        contractVersion: '1.0.0',
        recordedAt: new Date().toISOString(),
      };
    }

    next();
  }
}
