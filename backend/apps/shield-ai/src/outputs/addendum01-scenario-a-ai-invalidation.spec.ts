import { AiOutputService } from './ai-output.service';

describe('Addendum 01 Scenario A — Dependent AI summary invalidation (G10)', () => {
  it('flags dependent AI summaries for Tenant A as REVIEW_REQUIRED without touching Tenant B', async () => {
    const store = [
      {
        id: 'ai-a-1',
        tenant_id: 'tenant-a',
        citations: JSON.stringify([{ sourceType: 'CASE', sourceId: 'case-101' }]),
        limitations: JSON.stringify([]),
        review_status: 'APPROVED',
      },
      {
        id: 'ai-a-2',
        tenant_id: 'tenant-a',
        citations: JSON.stringify([{ sourceType: 'CASE', sourceId: 'case-999' }]),
        limitations: JSON.stringify([]),
        review_status: 'APPROVED',
      },
      {
        id: 'ai-b-1',
        tenant_id: 'tenant-b',
        citations: JSON.stringify([{ sourceType: 'CASE', sourceId: 'case-101' }]),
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
          const item = store.find((r) => r.id === where.id)!;
          Object.assign(item, data);
          return Promise.resolve(item);
        }),
      },
    } as any;

    const service = new AiOutputService(prismaMock, {
      publishEvent: jest.fn(),
    } as any);

    const res = await service.flagDependentOutputsForReview({
      tenantId: 'tenant-a',
      citationSourceType: 'CASE',
      citationSourceId: 'case-101',
      revisionRef: 'replay-rev-2',
      reason: 'Recovered telemetry altered detection rule outcome',
    });

    expect(res.flaggedOutputIds).toEqual(['ai-a-1']);
    expect(store.find((r) => r.id === 'ai-a-1')?.review_status).toBe(
      'REVIEW_REQUIRED',
    );
    expect(store.find((r) => r.id === 'ai-a-2')?.review_status).toBe(
      'APPROVED',
    );
    // Negative control: Tenant B is completely untouched
    expect(store.find((r) => r.id === 'ai-b-1')?.review_status).toBe(
      'APPROVED',
    );
  });
});
