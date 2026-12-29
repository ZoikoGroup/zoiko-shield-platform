import { AiOutputController } from './ai-output.controller';
import { AiOutputService } from '../outputs/ai-output.service';

describe('Addendum 01 Scenario A — AiOutputController Invalidation Endpoint', () => {
  it('flags dependent tenant AI outputs as REVIEW_REQUIRED via HTTP controller', async () => {
    const store = [
      {
        id: 'out-a-1',
        tenant_id: 'tenant-a',
        citations: JSON.stringify([{ sourceType: 'CASE', sourceId: 'case-1' }]),
        limitations: JSON.stringify([]),
        review_status: 'APPROVED',
      },
    ];
    const prismaMock = {
      aiOutput: {
        findMany: jest.fn(({ where }) =>
          Promise.resolve(store.filter((r) => r.tenant_id === where.tenant_id)),
        ),
        update: jest.fn(({ where, data }) => {
          const row = store.find((r) => r.id === where.id)!;
          Object.assign(row, data);
          return Promise.resolve(row);
        }),
      },
    } as any;

    const ctrl = new AiOutputController(
      new AiOutputService(prismaMock, { publishEvent: jest.fn() } as any),
      {} as any,
      {} as any,
      {} as any,
    );

    const res = await ctrl.invalidateDependent({
      tenantId: 'tenant-a',
      citationSourceType: 'CASE',
      citationSourceId: 'case-1',
      revisionRef: 'rev-2',
      reason: 'Telemetry replay updated rule outcome',
    });

    expect(res.data.flaggedOutputIds).toEqual(['out-a-1']);
    expect(store[0].review_status).toBe('REVIEW_REQUIRED');
  });
});
