import { BadRequestException } from '@nestjs/common';
import { DetectionEngineService } from './detection-engine.service';

const T = 'tenant-1';
const event = (over: object = {}) => ({
  id: 'ev-1',
  tenant_id: T,
  event_class: 'SOURCE_CONTROL_AUDIT',
  event_activity: 'GIT_PUSH',
  actor_user_id: 'alice',
  resource_id: 'acme/payments',
  outcome: 'SUCCESS',
  recorded_at: new Date(),
  ...over,
});
const matchRule = (
  over: object = {},
  conditions: object[] = [
    { field: 'resource_id', operator: 'EQUALS', value: 'acme/payments' },
  ],
) => ({
  id: 'rule-1',
  tenant_id: T,
  name: 'Push to payments',
  severity: 'HIGH',
  status: 'ACTIVE',
  current_version: 1,
  required_fields: '[]',
  condition_definition: JSON.stringify({ ruleType: 'MATCH', conditions }),
  ...over,
});

function build(
  rules: any[] = [],
  opts: {
    events?: any[];
    recentMatch?: any;
    thresholdCount?: number;
    ownedRules?: number;
  } = {},
) {
  let runSeq = 0;
  const prisma: any = {
    detectionRule: {
      findMany: jest.fn().mockResolvedValue(rules),
      count: jest.fn().mockResolvedValue(opts.ownedRules ?? 0),
      create: jest
        .fn()
        .mockImplementation(async ({ data }: any) => ({ id: 'new', ...data })),
    },
    detectionRun: {
      create: jest.fn().mockImplementation(async ({ data }: any) => ({
        id: `run-${++runSeq}`,
        ...data,
      })),
      findFirst: jest.fn().mockResolvedValue(opts.recentMatch ?? null),
    },
    normalizedEvent: {
      findMany: jest.fn().mockResolvedValue(opts.events ?? []),
      count: jest.fn().mockResolvedValue(opts.thresholdCount ?? 0),
    },
  };
  const alerts: any = {
    createAlertFromDetectionRun: jest.fn().mockResolvedValue({}),
  };
  return {
    service: new DetectionEngineService(prisma, alerts),
    prisma,
    alerts,
  };
}

describe('DetectionEngineService.evaluateTenantRules (live)', () => {
  it("runs only the tenant's own ACTIVE rules (never the shared platform ones), up to a cap", async () => {
    const { service, prisma } = build([]);
    await service.evaluateTenantRules(event());
    expect(prisma.detectionRule.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'ACTIVE', tenant_id: T },
        take: 50,
      }),
    );
  });

  it('raises an alert for a rule that matches, and records the match', async () => {
    const { service, prisma, alerts } = build([matchRule()]);
    const matched = await service.evaluateTenantRules(event());
    expect(matched).toHaveLength(1);
    expect(prisma.detectionRun.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          result: 'MATCHED',
          rule_id: 'rule-1',
          event_id: 'ev-1',
          tenant_id: T,
        }),
      }),
    );
    expect(alerts.createAlertFromDetectionRun).toHaveBeenCalledWith('run-1');
  });

  it('writes NOTHING for a rule that does not match (no row per rule per event, forever)', async () => {
    const { service, prisma, alerts } = build([
      matchRule(),
      matchRule({ id: 'r2' }, [
        { field: 'resource_id', operator: 'EQUALS', value: 'someone/else' },
      ]),
    ]);
    const matched = await service.evaluateTenantRules(
      event({ resource_id: 'unrelated/repo' }),
    );
    expect(matched).toEqual([]);
    expect(prisma.detectionRun.create).not.toHaveBeenCalled();
    expect(alerts.createAlertFromDetectionRun).not.toHaveBeenCalled();
  });

  it('does not record a skipped rule either (a required field is missing on the event)', async () => {
    const { service, prisma } = build([
      matchRule({ required_fields: '["source_ip"]' }),
    ]);
    await service.evaluateTenantRules(event());
    expect(prisma.detectionRun.create).not.toHaveBeenCalled();
  });

  it('still records a rule that is broken, so the mistake is visible', async () => {
    const { service, prisma } = build([
      matchRule({ condition_definition: '{not json' }),
    ]);
    await service.evaluateTenantRules(event());
    expect(prisma.detectionRun.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ result: 'ERROR' }),
      }),
    );
  });

  it('one rule failing does not stop the others, or throw', async () => {
    const { service, alerts, prisma } = build([
      matchRule({ id: 'bad' }),
      matchRule({ id: 'good' }),
    ]);
    let calls = 0;
    prisma.detectionRun.create.mockImplementation(async ({ data }: any) => {
      if (++calls === 1) throw new Error('db hiccup');
      return { id: 'run-ok', ...data };
    });
    const matched = await service.evaluateTenantRules(event());
    expect(matched).toHaveLength(1);
    expect(alerts.createAlertFromDetectionRun).toHaveBeenCalledTimes(1);
  });

  it('matches case-insensitively and supports every operator', async () => {
    const cases: Array<[any, boolean]> = [
      [{ field: 'actor_user_id', operator: 'EQUALS', value: 'ALICE' }, true],
      [{ field: 'actor_user_id', operator: 'NOT_EQUALS', value: 'bob' }, true],
      [
        { field: 'actor_user_id', operator: 'NOT_EQUALS', value: 'alice' },
        false,
      ],
      [{ field: 'resource_id', operator: 'CONTAINS', value: 'PAYMENTS' }, true],
      [{ field: 'resource_id', operator: 'CONTAINS', value: 'billing' }, false],
      [
        { field: 'actor_user_id', operator: 'IN', value: ['bob', 'Alice'] },
        true,
      ],
      [{ field: 'actor_user_id', operator: 'IN', value: ['bob'] }, false],
      [{ field: 'source_ip', operator: 'EQUALS', value: '1.2.3.4' }, false], // field absent on the event
    ];
    for (const [cond, expected] of cases) {
      const { service } = build([matchRule({}, [cond])]);
      const got = (await service.evaluateTenantRules(event())).length > 0;
      if (got !== expected)
        throw new Error(
          `${JSON.stringify(cond)}: expected ${expected}, got ${got}`,
        );
    }
  });

  it('requires ALL conditions (AND)', async () => {
    const { service } = build([
      matchRule({}, [
        { field: 'resource_id', operator: 'EQUALS', value: 'acme/payments' },
        { field: 'outcome', operator: 'EQUALS', value: 'FAILURE' },
      ]),
    ]);
    expect(await service.evaluateTenantRules(event())).toEqual([]);
  });

  describe('threshold rules', () => {
    const threshold = matchRule({
      id: 'thr',
      condition_definition: JSON.stringify({
        ruleType: 'THRESHOLD',
        conditions: [
          { field: 'outcome', operator: 'EQUALS', value: 'SUCCESS' },
        ],
        windowMinutes: 10,
        threshold: 3,
      }),
    });

    it('alerts once the threshold is reached', async () => {
      const { service, alerts } = build([threshold], { thresholdCount: 3 });
      expect(await service.evaluateTenantRules(event())).toHaveLength(1);
      expect(alerts.createAlertFromDetectionRun).toHaveBeenCalledTimes(1);
    });

    it('stays quiet below the threshold', async () => {
      const { service, prisma } = build([threshold], { thresholdCount: 2 });
      expect(await service.evaluateTenantRules(event())).toEqual([]);
      expect(prisma.detectionRun.create).not.toHaveBeenCalled();
    });

    it('stays quiet for the rest of the window after it has fired (no alert per further event)', async () => {
      const { service, prisma, alerts } = build([threshold], {
        thresholdCount: 9,
        recentMatch: { id: 'earlier-run' },
      });
      expect(await service.evaluateTenantRules(event())).toEqual([]);
      expect(alerts.createAlertFromDetectionRun).not.toHaveBeenCalled();
      const [{ where }] = prisma.detectionRun.findFirst.mock.calls[0];
      expect(where).toMatchObject({
        rule_id: 'thr',
        tenant_id: T,
        result: 'MATCHED',
      });
      expect(Date.now() - where.executed_at.gte.getTime()).toBeGreaterThan(
        9 * 60_000,
      );
    });
  });
});

describe('DetectionEngineService.previewRule', () => {
  const definition: any = {
    ruleType: 'MATCH',
    conditions: [
      { field: 'actor_user_id', operator: 'EQUALS', value: 'alice' },
    ],
  };
  const events = [
    event({ id: 'a' }),
    event({ id: 'b', actor_user_id: 'bob' }),
    event({ id: 'c' }),
  ];

  it('reports how many recent events would match, with a few samples, and records nothing', async () => {
    const { service, prisma, alerts } = build([], { events });
    const r = await service.previewRule(T, definition);
    expect(r).toMatchObject({ evaluated: 3, matched: 2 });
    expect(r.samples.map((s) => s.id)).toEqual(['a', 'c']);
    expect(r.samples[0]).toMatchObject({
      activity: 'GIT_PUSH',
      resource: 'acme/payments',
      actor: 'alice',
      outcome: 'SUCCESS',
    });
    expect(prisma.detectionRun.create).not.toHaveBeenCalled();
    expect(alerts.createAlertFromDetectionRun).not.toHaveBeenCalled();
  });

  it("looks only at the caller's tenant, newest first", async () => {
    const { service, prisma } = build([], { events });
    await service.previewRule('tenant-xyz', definition, 80);
    expect(prisma.normalizedEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenant_id: 'tenant-xyz' },
        orderBy: { recorded_at: 'desc' },
        take: 80,
      }),
    );
  });

  it('bounds how much it looks at', async () => {
    const { service, prisma } = build([], { events });
    for (const [asked, expected] of [
      [undefined, 50],
      [0, 1],
      [-4, 1],
      [9999, 200],
      [Number.NaN, 50],
    ] as const) {
      prisma.normalizedEvent.findMany.mockClear();
      await service.previewRule(T, definition, asked as number);
      expect(prisma.normalizedEvent.findMany.mock.calls[0][0].take).toBe(
        expected,
      );
    }
  });

  it('caps the samples at five', async () => {
    const many = Array.from({ length: 9 }, (_, i) => event({ id: `e${i}` }));
    const { service } = build([], { events: many });
    const r = await service.previewRule(T, definition);
    expect(r.matched).toBe(9);
    expect(r.samples).toHaveLength(5);
  });

  it('is honest about an empty history, and refuses rule types it cannot preview', async () => {
    const { service } = build([], { events: [] });
    expect(await service.previewRule(T, definition)).toMatchObject({
      evaluated: 0,
      matched: 0,
      samples: [],
    });
    await expect(
      service.previewRule(T, { ...definition, ruleType: 'THRESHOLD' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('DetectionEngineService.createRule: per-tenant limit', () => {
  const dto: any = {
    tenantId: T,
    name: 'r',
    conditionDefinition: { ruleType: 'MATCH', conditions: [] },
  };

  it('allows a rule below the limit', async () => {
    const { service, prisma } = build([], { ownedRules: 99 });
    await service.createRule(dto);
    expect(prisma.detectionRule.create).toHaveBeenCalled();
    expect(prisma.detectionRule.count).toHaveBeenCalledWith({
      where: { tenant_id: T },
    });
  });

  it('refuses the 101st rule, and says what to do', async () => {
    const { service, prisma } = build([], { ownedRules: 100 });
    await expect(service.createRule(dto)).rejects.toThrow(/at most 100 rules/);
    expect(prisma.detectionRule.create).not.toHaveBeenCalled();
  });
});

describe('replays are unchanged: they still record every evaluation', () => {
  it('records a NO_MATCH run when replaying a rule over events', async () => {
    const { service, prisma } = build([matchRule()], {
      events: [event({ resource_id: 'unrelated/repo' })],
    });
    prisma.detectionRule.findFirst = jest
      .fn()
      .mockResolvedValue({ ...matchRule(), detectionRuns: [] });
    await service.replayDetections(T, 'rule-1');
    expect(prisma.detectionRun.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ result: 'NO_MATCH' }),
      }),
    );
  });
});

describe('DetectionEngineService.runRuleOnHistory', () => {
  const rule = (over: object = {}) => ({
    ...matchRule(),
    detectionRuns: [],
    ...over,
  });
  const events = [
    event({ id: 'a' }),
    event({ id: 'b', resource_id: 'unrelated/repo' }),
    event({ id: 'c' }),
  ];
  function setup(opts: { rule?: any; events?: any[]; done?: string[] } = {}) {
    const built = build([], { events: opts.events ?? events });
    built.prisma.detectionRule.findFirst = jest
      .fn()
      .mockResolvedValue(opts.rule === undefined ? rule() : opts.rule);
    built.prisma.detectionRun.findMany = jest
      .fn()
      .mockResolvedValue((opts.done ?? []).map((id) => ({ event_id: id })));
    return built;
  }

  it('by default only reports what would match: no runs, no alerts', async () => {
    const { service, prisma, alerts } = setup();
    const r = await service.runRuleOnHistory(T, 'rule-1');
    expect(r).toMatchObject({ evaluated: 3, matched: 2, alertsRaised: 0 });
    expect(r.samples.map((x) => x.id)).toEqual(['a', 'c']);
    expect(prisma.detectionRun.create).not.toHaveBeenCalled();
    expect(alerts.createAlertFromDetectionRun).not.toHaveBeenCalled();
  });

  it('raises one alert per matching event when asked', async () => {
    const { service, prisma, alerts } = setup();
    const r = await service.runRuleOnHistory(T, 'rule-1', {
      raiseAlerts: true,
    });
    expect(r).toMatchObject({ matched: 2, alertsRaised: 2, alreadyAlerted: 0 });
    expect(prisma.detectionRun.create).toHaveBeenCalledTimes(2);
    expect(alerts.createAlertFromDetectionRun).toHaveBeenCalledTimes(2);
  });

  it('never alerts twice for the same event, so a re-run adds nothing', async () => {
    const { service, alerts } = setup({ done: ['a'] });
    const r = await service.runRuleOnHistory(T, 'rule-1', {
      raiseAlerts: true,
    });
    expect(r).toMatchObject({ alertsRaised: 1, alreadyAlerted: 1 });
    expect(alerts.createAlertFromDetectionRun).toHaveBeenCalledTimes(1);
  });

  it('caps how many alerts one run can raise, and says how many it left out', async () => {
    const many = Array.from({ length: 40 }, (_, i) => event({ id: `e${i}` }));
    const { service, alerts } = setup({ events: many });
    const r = await service.runRuleOnHistory(T, 'rule-1', {
      raiseAlerts: true,
    });
    expect(r).toMatchObject({ matched: 40, alertsRaised: 25, notAlerted: 15 });
    expect(alerts.createAlertFromDetectionRun).toHaveBeenCalledTimes(25);
  });

  it("only touches the tenant's own rule, not a shared one", async () => {
    const { service, prisma } = setup();
    await service.runRuleOnHistory(T, 'rule-1');
    expect(prisma.detectionRule.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'rule-1', tenant_id: T } }),
    );
    const none = setup({ rule: null });
    await expect(none.service.runRuleOnHistory(T, 'x')).rejects.toThrow(
      /not found/,
    );
  });

  it('looks only at the tenant, newest first, within bounds and an optional time range', async () => {
    const { service, prisma } = setup();
    await service.runRuleOnHistory(T, 'rule-1', {
      limit: 99999,
      sinceHours: 24,
    });
    const arg = prisma.normalizedEvent.findMany.mock.calls[0][0];
    expect(arg.take).toBe(1000);
    expect(arg.orderBy).toEqual({ recorded_at: 'desc' });
    expect(arg.where.tenant_id).toBe(T);
    expect(Date.now() - arg.where.recorded_at.gte.getTime()).toBeGreaterThan(
      23 * 3_600_000,
    );
    await service.runRuleOnHistory(T, 'rule-1');
    expect(prisma.normalizedEvent.findMany.mock.calls[1][0].take).toBe(500);
    expect(prisma.normalizedEvent.findMany.mock.calls[1][0].where).toEqual({
      tenant_id: T,
    });
  });

  it('refuses rules it cannot honestly run over history', async () => {
    const threshold = rule({
      condition_definition: JSON.stringify({
        ruleType: 'THRESHOLD',
        conditions: [],
        threshold: 3,
        windowMinutes: 5,
      }),
    });
    await expect(
      setup({ rule: threshold }).service.runRuleOnHistory(T, 'rule-1'),
    ).rejects.toThrow(/single-event/);
    await expect(
      setup({
        rule: rule({ condition_definition: '{nope' }),
      }).service.runRuleOnHistory(T, 'rule-1'),
    ).rejects.toThrow(/cannot be read/);
  });

  it('skips events missing a field the rule requires', async () => {
    const { service } = setup({
      rule: rule({ required_fields: '["source_ip"]' }),
    });
    expect((await service.runRuleOnHistory(T, 'rule-1')).matched).toBe(0);
  });

  it('works on an empty history', async () => {
    const { service } = setup({ events: [] });
    expect(
      await service.runRuleOnHistory(T, 'rule-1', { raiseAlerts: true }),
    ).toMatchObject({
      evaluated: 0,
      matched: 0,
      alertsRaised: 0,
      newest: null,
      oldest: null,
    });
  });
});

describe('exclusions and cooldown', () => {
  it('NOT_IN and NOT_CONTAINS exclude, and need the field to be present', async () => {
    const cases: Array<[any, boolean]> = [
      [
        {
          field: 'resource_id',
          operator: 'NOT_IN',
          value: ['other/repo', 'Acme/Payments'],
        },
        false,
      ],
      [
        { field: 'resource_id', operator: 'NOT_IN', value: ['other/repo'] },
        true,
      ],
      [
        { field: 'resource_id', operator: 'NOT_CONTAINS', value: 'PAYMENTS' },
        false,
      ],
      [
        { field: 'resource_id', operator: 'NOT_CONTAINS', value: 'billing' },
        true,
      ],
      // the event has no source_ip at all: not matched, like NOT_EQUALS
      [{ field: 'source_ip', operator: 'NOT_IN', value: ['1.2.3.4'] }, false],
      [{ field: 'source_ip', operator: 'NOT_CONTAINS', value: '1.2' }, false],
      // NOT_IN with something that is not a list never matches
      [
        { field: 'resource_id', operator: 'NOT_IN', value: 'other/repo' },
        false,
      ],
    ];
    for (const [cond, expected] of cases) {
      const { service } = build([matchRule({}, [cond])]);
      const got = (await service.evaluateTenantRules(event())).length > 0;
      if (got !== expected)
        throw new Error(
          `${JSON.stringify(cond)}: expected ${expected}, got ${got}`,
        );
    }
  });

  it('"push, except test repositories" alerts on a real repo and not on a test one', async () => {
    const conditions = [
      { field: 'event_activity', operator: 'EQUALS', value: 'GIT_PUSH' },
      { field: 'resource_id', operator: 'NOT_CONTAINS', value: 'test' },
    ];
    expect(
      (
        await build([matchRule({}, conditions)]).service.evaluateTenantRules(
          event(),
        )
      ).length,
    ).toBe(1);
    expect(
      (
        await build([matchRule({}, conditions)]).service.evaluateTenantRules(
          event({ resource_id: 'me/testing-repo' }),
        )
      ).length,
    ).toBe(0);
  });

  describe('cooldown', () => {
    const cooling = (minutes: number) =>
      matchRule({
        condition_definition: JSON.stringify({
          ruleType: 'MATCH',
          cooldownMinutes: minutes,
          conditions: [
            {
              field: 'resource_id',
              operator: 'EQUALS',
              value: 'acme/payments',
            },
          ],
        }),
      });

    it('alerts the first time, when nothing has fired recently', async () => {
      const { service, alerts } = build([cooling(30)]);
      expect(await service.evaluateTenantRules(event())).toHaveLength(1);
      expect(alerts.createAlertFromDetectionRun).toHaveBeenCalledTimes(1);
    });

    it('stays quiet while the rule fired within its cooldown, and writes nothing', async () => {
      const { service, prisma, alerts } = build([cooling(30)], {
        recentMatch: { id: 'earlier' },
      });
      expect(await service.evaluateTenantRules(event())).toEqual([]);
      expect(alerts.createAlertFromDetectionRun).not.toHaveBeenCalled();
      expect(prisma.detectionRun.create).not.toHaveBeenCalled();
      const [{ where }] = prisma.detectionRun.findFirst.mock.calls[0];
      expect(where).toMatchObject({
        rule_id: 'rule-1',
        tenant_id: T,
        result: 'MATCHED',
      });
      const ageMs = Date.now() - where.executed_at.gte.getTime();
      expect(ageMs).toBeGreaterThan(29 * 60_000);
      expect(ageMs).toBeLessThan(31 * 60_000);
    });

    it('a rule without a cooldown never looks (every match alerts, as before)', async () => {
      const { service, prisma } = build([matchRule()], {
        recentMatch: { id: 'earlier' },
      });
      expect(await service.evaluateTenantRules(event())).toHaveLength(1);
      expect(prisma.detectionRun.findFirst).not.toHaveBeenCalled();
    });

    it('only checks the cooldown for events that actually match', async () => {
      const { service, prisma } = build([cooling(30)]);
      await service.evaluateTenantRules(
        event({ resource_id: 'unrelated/repo' }),
      );
      expect(prisma.detectionRun.findFirst).not.toHaveBeenCalled();
    });

    it('does not apply to running a rule over past events', async () => {
      const built = build([], {
        events: [event({ id: 'a' }), event({ id: 'b' })],
        recentMatch: { id: 'earlier' },
      });
      built.prisma.detectionRule.findFirst = jest
        .fn()
        .mockResolvedValue({ ...cooling(30), detectionRuns: [] });
      built.prisma.detectionRun.findMany = jest.fn().mockResolvedValue([]);
      const r = await built.service.runRuleOnHistory(T, 'rule-1', {
        raiseAlerts: true,
      });
      expect(r).toMatchObject({ matched: 2, alertsRaised: 2 });
    });
  });
});
