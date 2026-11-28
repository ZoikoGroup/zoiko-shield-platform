import 'reflect-metadata';
import {
  ExecutionContext,
  ForbiddenException,
  RequestMethod,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CaseController } from '../controllers/case.controller';
import { PermissionsGuard } from '../../authorization/guards/permissions.guard';
import { JwtAuthGuard } from '../../identity-adapter/guards/jwt-auth.guard';
import { PERMISSION_CODES } from '../../authorization/constants';

/**
 * Every /api/v1/cases route (assign, transition, notes, review decisions ...) is only
 * protected by the class-level PermissionsGuard, which adds a base permission by HTTP
 * method: reads need tenant:resource:read, everything else tenant:resource:write. These
 * tests walk EVERY handler on the controller, so a new route is covered automatically,
 * and prove a member who can only read is refused on each write route.
 */

const TENANT = 'tenant-a';

interface Route {
  name: string;
  verb: string;
  handler: (...args: unknown[]) => unknown;
}

function routes(): Route[] {
  const proto = CaseController.prototype as unknown as Record<
    string,
    (...a: unknown[]) => unknown
  >;
  return Object.getOwnPropertyNames(proto)
    .filter((n) => n !== 'constructor' && typeof proto[n] === 'function')
    .map((name) => ({
      name,
      handler: proto[name],
      method: Reflect.getMetadata('method', proto[name]) as number | undefined,
    }))
    .filter((r) => r.method !== undefined)
    .map((r) => ({
      name: r.name,
      handler: r.handler,
      verb: RequestMethod[r.method as number],
    }));
}

/** A decision service that behaves like the real one for the permissions this guard asks for. */
function decisionFor(held: string[]) {
  const seen: string[][] = [];
  return {
    seen,
    service: {
      evaluate: jest.fn(async (input: { requiredPermissions: string[] }) => {
        seen.push(input.requiredPermissions);
        const ok = input.requiredPermissions.every((p) => held.includes(p));
        return {
          decision: ok ? 'PERMIT' : 'DENY',
          reasonCode: ok ? 'OK' : 'MISSING_PERMISSION',
          authorizationDecisionId: 'd1',
        };
      }),
    },
  };
}

function contextFor(
  route: Route,
  over: { tenantHeader?: string } = {},
): ExecutionContext {
  const request = {
    method: route.verb,
    headers: { 'x-tenant-id': over.tenantHeader ?? TENANT } as Record<
      string,
      string
    >,
    params: { caseId: 'case-1' },
    query: {},
    body: {},
    user: {
      id: 'user-1',
      tenantId: TENANT,
      sessionState: 'ACTIVE',
      environmentId: 'e',
      assurance: 'PASSWORD',
      riskState: 'LOW',
      policyVersion: 'v1',
    },
  };
  return {
    getHandler: () => route.handler,
    getClass: () => CaseController,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

const guardWith = (held: string[]) => {
  const d = decisionFor(held);
  return {
    guard: new PermissionsGuard(new Reflector(), d.service as never),
    seen: d.seen,
  };
};

describe('CaseController authorization', () => {
  const all = routes();
  const writes = all.filter((r) => r.verb !== 'GET');
  const reads = all.filter((r) => r.verb === 'GET');

  it('finds the routes it is meant to guard (so the checks below are not vacuous)', () => {
    const names = all.map((r) => r.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'assign',
        'transition',
        'addNote',
        'decideQualityReview',
        'list',
        'getNotes',
      ]),
    );
    expect(writes.length).toBeGreaterThan(10);
    expect(reads.length).toBeGreaterThan(5);
  });

  it('sits behind the sign-in and permission guards as a whole', () => {
    const guards: unknown[] =
      Reflect.getMetadata('__guards__', CaseController) ?? [];
    expect(guards).toEqual(
      expect.arrayContaining([JwtAuthGuard, PermissionsGuard]),
    );
  });

  it.each(writes.map((r) => [r.name, r]))(
    '%s: a read-only member is refused',
    async (_n, route) => {
      const { guard } = guardWith([PERMISSION_CODES.TENANT_RESOURCE_READ]);
      await expect(
        guard.canActivate(contextFor(route as Route)),
      ).rejects.toBeInstanceOf(ForbiddenException);
    },
  );

  it.each(writes.map((r) => [r.name, r]))(
    '%s: requires tenant write access, and a writer is let in',
    async (_n, route) => {
      const { guard, seen } = guardWith([
        PERMISSION_CODES.TENANT_RESOURCE_READ,
        PERMISSION_CODES.TENANT_RESOURCE_WRITE,
      ]);
      await expect(guard.canActivate(contextFor(route as Route))).resolves.toBe(
        true,
      );
      expect(seen[0]).toContain(PERMISSION_CODES.TENANT_RESOURCE_WRITE);
    },
  );

  it.each(reads.map((r) => [r.name, r]))(
    '%s: needs read access, and not write',
    async (_n, route) => {
      const { guard, seen } = guardWith([
        PERMISSION_CODES.TENANT_RESOURCE_READ,
      ]);
      await expect(guard.canActivate(contextFor(route as Route))).resolves.toBe(
        true,
      );
      expect(seen[0]).toContain(PERMISSION_CODES.TENANT_RESOURCE_READ);
      expect(seen[0]).not.toContain(PERMISSION_CODES.TENANT_RESOURCE_WRITE);
    },
  );

  it('a member with no permissions at all is refused everywhere', async () => {
    const { guard } = guardWith([]);
    for (const route of all) {
      await expect(guard.canActivate(contextFor(route))).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    }
  });

  it("a session bound to one tenant cannot act on another tenant's cases", async () => {
    const { guard } = guardWith([
      PERMISSION_CODES.TENANT_RESOURCE_READ,
      PERMISSION_CODES.TENANT_RESOURCE_WRITE,
    ]);
    for (const route of all) {
      await expect(
        guard.canActivate(contextFor(route, { tenantHeader: 'tenant-b' })),
      ).rejects.toThrow(/does not match the tenant-bound session/);
    }
  });
});
