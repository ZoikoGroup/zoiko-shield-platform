import type { PrismaService } from '../../prisma/prisma.service';

/**
 * True when the principal holds the TENANT_OWNER role through an active membership of
 * the tenant. Tenant owners hold the tenant's final authority, so the second-person
 * gates on incidents (closure review, approving a response action) are waived for them.
 * Every use must still be recorded in the audit trail.
 *
 * Memberships live in the TypeORM-managed "authorization" schema, hence the raw query;
 * the schema name must stay quoted (reserved keyword).
 */
export async function isTenantOwner(
  prisma: Pick<PrismaService, '$queryRawUnsafe'>,
  tenantId: string,
  principalId: string,
): Promise<boolean> {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuid.test(tenantId) || !uuid.test(principalId)) return false;
  const [row] = await prisma.$queryRawUnsafe<Array<{ count: bigint }>>(
    `SELECT COUNT(*) AS count
       FROM "authorization".tenant_memberships m
       JOIN "authorization".user_roles ur ON ur.membership_id = m.id
       JOIN "authorization".roles r ON r.id = ur.role_id
      WHERE m."tenantId" = $1::uuid
        AND m."principalId" = $2::uuid
        AND m.status = 'ACTIVE'
        AND r.code = 'TENANT_OWNER'`,
    tenantId,
    principalId,
  );
  return !!row && Number(row.count) > 0;
}
