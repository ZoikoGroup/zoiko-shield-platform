import { isTenantOwner } from './tenant-owner';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';

describe('isTenantOwner', () => {
  const db = (count: number) => ({
    $queryRawUnsafe: jest.fn().mockResolvedValue([{ count: BigInt(count) }]),
  });

  it('is true when an active membership holds the TENANT_OWNER role', async () => {
    const prisma = db(1);
    await expect(isTenantOwner(prisma as never, TENANT, USER)).resolves.toBe(true);
    expect(prisma.$queryRawUnsafe).toHaveBeenCalledWith(
      expect.stringContaining("r.code = 'TENANT_OWNER'"),
      TENANT,
      USER,
    );
  });

  it('is false when there is no such membership', async () => {
    await expect(isTenantOwner(db(0) as never, TENANT, USER)).resolves.toBe(false);
  });

  it('is false, without querying, for ids that are not UUIDs', async () => {
    const prisma = db(1);
    await expect(isTenantOwner(prisma as never, 'tenant-a', USER)).resolves.toBe(false);
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
  });
});
