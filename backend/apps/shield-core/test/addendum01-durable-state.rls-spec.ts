import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  TenantScopedPool,
  runWithTenantScope,
} from '../../../libs/database/src';
import { AutomatedSlaCreditSettlementService } from '../src/modules/sla/automated-sla-credit-settlement.service';
import { RestoreReconciliationService } from '../src/modules/offboarding/restore-reconciliation/restore-reconciliation.service';
import { IncidentBreachNotificationService } from '../src/modules/notification/breach-clock/incident-breach-notification.service';
import { TelemetryReconciliationService } from '../../shield-ingest/src/ingestion/telemetry-reconciliation.service';
import { ReconciliationService } from '../../shield-action/src/reconciliation/reconciliation.service';

/**
 * Addendum 01 reconciliation state against a real PostgreSQL, through each
 * service's own runtime role and tenant row-level security: the guarantees
 * the in-memory fake cannot show. Concurrent replays from separate service
 * instances (standing in for replicas) settle once, tenants cannot read or
 * write each other's rows, and the ledger tables reject UPDATE.
 *
 * Needs RLS_TEST_DATABASE_URL: a DISPOSABLE database, as its owner, with
 * `npm run migrate:deploy` applied. Run with `npm run test:rls`.
 */
const OWNER_URL = process.env.RLS_TEST_DATABASE_URL;
if (!OWNER_URL) {
  throw new Error(
    'RLS_TEST_DATABASE_URL is required: a disposable, migrated database (npm run migrate:deploy)',
  );
}

const PROBE_PASSWORD = 'rls-probe';
const ROLES = {
  core: { login: 'rls_a01_core', group: 'shield_core_app' },
  ingest: { login: 'rls_a01_ingest', group: 'shield_ingest_app' },
  action: { login: 'rls_a01_action', group: 'shield_action_app' },
};
const loginUrl = (role: string) => {
  const url = new URL(OWNER_URL);
  url.username = role;
  url.password = PROBE_PASSWORD;
  return url.toString();
};
const clientFor = (role: string) =>
  new PrismaClient({
    adapter: new PrismaPg(
      new TenantScopedPool({ connectionString: loginUrl(role), max: 8 }),
    ),
  });

// The services take their app's PrismaService, which is a PrismaClient.
const asService = <T>(client: PrismaClient) => client as unknown as T;

describe('Addendum 01 durable reconciliation state (real PostgreSQL)', () => {
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  let owner: Client;
  let core: PrismaClient;
  let ingest: PrismaClient;
  let action: PrismaClient;

  beforeAll(async () => {
    owner = new Client({ connectionString: OWNER_URL });
    await owner.connect();
    for (const role of Object.values(ROLES)) {
      await owner.query(`DROP ROLE IF EXISTS ${role.login}`);
      await owner.query(
        `CREATE ROLE ${role.login} LOGIN PASSWORD '${PROBE_PASSWORD}'`,
      );
      await owner.query(`GRANT ${role.group} TO ${role.login}`);
    }
    // Scenario B's audit rows reference a real receipt (foreign key).
    await owner.query(
      `INSERT INTO action."ActionCommand"(id, tenant_id, environment_id, proposal_id, action_type, nonce, expires_at, correlation_id)
       VALUES ($1, $2, 'env-1', 'prop-1', 'DISABLE_ACCOUNT', $1, now() + interval '1 day', $1)`,
      [`cmd-${tenantA}`, tenantA],
    );
    await owner.query(
      `INSERT INTO action."ActionReceipt"(id, tenant_id, action_command_id, status, correlation_id)
       VALUES ($1, $2, $3, 'SIMULATED', $1)`,
      [`rcpt-${tenantA}`, tenantA, `cmd-${tenantA}`],
    );
    core = clientFor(ROLES.core.login);
    ingest = clientFor(ROLES.ingest.login);
    action = clientFor(ROLES.action.login);
  });

  afterAll(async () => {
    await Promise.all([core, ingest, action].map((c) => c?.$disconnect()));
    if (!owner) return;
    await owner.query('BEGIN');
    await owner.query(`SELECT set_config('zoiko.tenant_erasure', 'on', true)`);
    for (const table of [
      'sla."SlaCreditRevision"',
      'sla."SlaCreditPosting"',
      'ingest."TelemetryCoverageExport"',
      'ingest."TelemetryCoverageGap"',
      'ingest."TelemetryReplayEvent"',
      'action."ActionReconciliation"',
      'action."ActionObservationTracker"',
      'offboarding."RestoreRecordDisposition"',
      'offboarding."RestoreTenantAccessState"',
      'notification."BreachNoticeDelivery"',
      'notification."BreachTenantClock"',
    ]) {
      await owner.query(`DELETE FROM ${table} WHERE tenant_id = ANY($1)`, [
        [tenantA, tenantB],
      ]);
    }
    await owner.query('COMMIT');
    await owner.query(
      `DELETE FROM action."ActionReceipt" WHERE tenant_id = $1`,
      [tenantA],
    );
    await owner.query(
      `DELETE FROM action."ActionCommand" WHERE tenant_id = $1`,
      [tenantA],
    );
    await owner.query(
      `DELETE FROM notification."BreachIncident" WHERE $1 = ANY(affected_tenant_ids)`,
      [tenantA],
    );
    await owner.query(
      `DELETE FROM offboarding."RestoreReconciliationTarget" WHERE snapshot_id = $1`,
      [`snap-${tenantA}`],
    );
    for (const role of Object.values(ROLES)) {
      await owner.query(`DROP ROLE IF EXISTS ${role.login}`);
    }
    await owner.end();
  });

  it('Scenario E: concurrent replays of one revision from separate instances settle exactly once', async () => {
    const input = {
      tenantId: tenantA,
      contractId: 'ctr-rls',
      sourceRevision: 'rev-late',
      monthlyFeeUsd: 10000,
      availabilityThresholdPercent: 99.9,
      creditBands: [{ belowPercent: 99.9, creditPercent: 5 }],
      outages: [
        {
          serviceId: 'svc-core',
          startIso: '2026-04-30T23:10:00Z',
          endIso: '2026-05-01T00:20:00Z',
        },
      ],
      originalInvoiceId: 'inv-apr',
    };
    const reports = await Promise.all(
      Array.from({ length: 6 }, () =>
        runWithTenantScope(tenantA, () =>
          new AutomatedSlaCreditSettlementService(
            asService(core),
          ).assessCrossMonthOutagesAndSettleDelta(input),
        ),
      ),
    );
    const totals = reports.map((r) => r.totalDeltaAdjustmentUsd).sort();
    expect(totals).toEqual([0, 0, 0, 0, 0, 500]);

    const revisions = await runWithTenantScope(tenantA, () =>
      core.slaCreditRevision.findMany({ where: { contract_id: 'ctr-rls' } }),
    );
    expect(revisions).toHaveLength(2); // April and May, once each
    const april = await runWithTenantScope(tenantA, () =>
      core.slaCreditPosting.findFirst({
        where: { contract_id: 'ctr-rls', period_month: '2026-04' },
      }),
    );
    expect(Number(april?.posted_credit_usd)).toBe(500);

    // Tenant B sees none of tenant A's settlement.
    expect(
      await runWithTenantScope(tenantB, () =>
        core.slaCreditPosting.count({ where: { contract_id: 'ctr-rls' } }),
      ),
    ).toBe(0);

    // The revision ledger rejects UPDATE even for its owner.
    await expect(
      owner.query(
        `UPDATE sla."SlaCreditRevision" SET delta_adjustment_usd = 0 WHERE tenant_id = $1`,
        [tenantA],
      ),
    ).rejects.toThrow(/append-only/);
  });

  it('Scenario A: concurrent replays count each source event once; exports are tenant-private and immutable', async () => {
    await runWithTenantScope(tenantA, () =>
      new TelemetryReconciliationService(asService(ingest)).recordCoverageGap(
        tenantA,
        'source-s',
        '2026-12-28T10:00:00Z',
        '2026-12-28T10:15:00Z',
      ),
    );
    const eventIds = Array.from({ length: 40 }, (_, i) => `evt-${i}`);
    const replays = await Promise.all(
      Array.from({ length: 5 }, () =>
        runWithTenantScope(tenantA, () =>
          new TelemetryReconciliationService(
            asService(ingest),
          ).applyPartialRecoveryReplay({
            tenantId: tenantA,
            connectorId: 'source-s',
            startIso: '2026-12-28T10:00:00Z',
            endIso: '2026-12-28T10:08:00Z',
            sourceEventIds: eventIds,
          }),
        ),
      ),
    );
    expect(replays.reduce((n, r) => n + r.distinctEventsAccepted, 0)).toBe(40);
    for (const r of replays) {
      expect(r.remainingMissingIntervals).toEqual([
        {
          startIso: '2026-12-28T10:08:00.000Z',
          endIso: '2026-12-28T10:15:00.000Z',
          reason: 'FEED_GAP',
        },
      ]);
    }

    const svc = new TelemetryReconciliationService(asService(ingest));
    await runWithTenantScope(tenantA, () =>
      svc.createCoverageExportSnapshot({
        exportId: 'exp-rls',
        tenantId: tenantA,
        connectorId: 'source-s',
        connectorHealthyAtExport: true,
      }),
    );
    expect(
      await runWithTenantScope(tenantB, () =>
        svc.getCoverageExportSnapshot(tenantA, 'exp-rls'),
      ),
    ).toBeUndefined();
    await expect(
      owner.query(
        `UPDATE ingest."TelemetryCoverageExport" SET connector_healthy_at_export = false WHERE tenant_id = $1`,
        [tenantA],
      ),
    ).rejects.toThrow(/append-only/);
  });

  it('Scenario B: concurrent reversals from separate instances reopen the exposure once', async () => {
    const observe = (rev: number, enabled: boolean) => ({
      tenantId: tenantA,
      actionCommandId: `cmd-${tenantA}`,
      actionReceiptId: `rcpt-${tenantA}`,
      exposureId: 'exp-1',
      expectedState: { userAccountEnabled: false },
      observedState: { userAccountEnabled: enabled },
      observationRevision: rev,
      observedAt: `2026-12-28T11:0${rev}:00Z`,
    });
    await runWithTenantScope(tenantA, () =>
      new ReconciliationService(asService(action)).recordProviderObservation(
        observe(1, false),
      ),
    );
    const reversals = await Promise.all(
      Array.from({ length: 4 }, () =>
        runWithTenantScope(tenantA, () =>
          new ReconciliationService(
            asService(action),
          ).recordProviderObservation(observe(2, true)),
        ),
      ),
    );
    expect(
      reversals.filter((r) => r.exposureDirective === 'REOPEN_EXPOSURE_ONCE'),
    ).toHaveLength(1);

    const late = await runWithTenantScope(tenantA, () =>
      new ReconciliationService(asService(action)).recordProviderObservation(
        observe(1, false),
      ),
    );
    expect(late.exposureDirective).toBe('NONE_CANNOT_RECLOSE');
    expect(late.observationHistoryCount).toBe(6);
    // Measured from the fixture's single receipt under the service's own role.
    expect(late.providerWriteCallCount).toBe(1);
    expect(late.singleProviderWriteHeld).toBe(true);
    expect(
      await runWithTenantScope(tenantB, () =>
        new ReconciliationService(asService(action)).getObservationHistory(
          tenantA,
          `cmd-${tenantA}`,
        ),
      ),
    ).toEqual([]);
  });

  it("Scenario C: a tenant-scoped restore cannot write or read another tenant's dispositions", async () => {
    const fresh = {
      available: true,
      fresh: true,
      verifiedAtIso: '2026-12-29T10:00:00Z',
    };
    const svc = new RestoreReconciliationService(asService(core));
    const base = {
      snapshotId: `snap-${tenantA}`,
      region: 'eu-west-1',
      externalAuthorities: {
        holds: { ...fresh, sourceName: 'HOLDS', records: [] },
        erasures: { ...fresh, sourceName: 'ERASURES', records: [] },
        delegations: { ...fresh, sourceName: 'DELEGATIONS', records: [] },
        entitlements: { ...fresh, sourceName: 'ENTITLEMENTS', records: [] },
      },
    };
    const res = await runWithTenantScope(tenantA, () =>
      svc.reconcileRestoredSnapshot({
        ...base,
        restoredRecords: [
          { recordId: 'rec-1', tenantId: tenantA, category: 'CASE' },
        ],
      }),
    );
    expect(
      await runWithTenantScope(tenantA, () =>
        svc.queryOrdinarySurface({
          restoreId: res.restoreId,
          tenantId: tenantA,
          actorId: 'analyst-a',
          surface: 'SEARCH',
        }),
      ),
    ).toEqual({ allowed: true, visibleRecordIds: ['rec-1'] });
    expect(
      (
        await runWithTenantScope(tenantB, () =>
          svc.queryOrdinarySurface({
            restoreId: res.restoreId,
            tenantId: tenantA,
            actorId: 'analyst-b',
            surface: 'SEARCH',
          }),
        )
      ).visibleRecordIds,
    ).toEqual([]);

    // Writing tenant B's record under tenant A's scope is refused by the
    // database, and the whole reconciliation rolls back.
    await expect(
      runWithTenantScope(tenantA, () =>
        svc.reconcileRestoredSnapshot({
          ...base,
          restoredRecords: [
            { recordId: 'rec-b', tenantId: tenantB, category: 'CASE' },
          ],
        }),
      ),
    ).rejects.toThrow();
    expect(
      await runWithTenantScope(tenantB, () =>
        core.restoreRecordDisposition.count({ where: { tenant_id: tenantB } }),
      ),
    ).toBe(0);
  });

  it('Scenario D: concurrent notices get distinct revisions, and another tenant reads none of them', async () => {
    const incidentId = `inc-${tenantA}`;
    const svc = new IncidentBreachNotificationService(asService(core));
    await runWithTenantScope(tenantA, () =>
      svc.openIncident({
        incidentId,
        initialTenant: {
          tenantId: tenantA,
          jurisdiction: 'EU_GDPR_ART33',
          detectedAtIso: '2026-12-25T23:50:00Z',
          clockStartReasoning: 'Suspected disclosure',
        },
      }),
    );
    const delivered = {
      channel: 'EMAIL',
      send: async () => ({ delivered: true }),
    };
    const sent = await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        runWithTenantScope(tenantA, () =>
          new IncidentBreachNotificationService(
            asService(core),
          ).dispatchTenantNotice({
            incidentId,
            tenantId: tenantA,
            recipient: 'dpo@a.example',
            subject: `Update ${i}`,
            body: 'Details',
            sentAtIso: '2026-12-26T01:00:00Z',
            primaryAdapter: delivered,
          }),
        ),
      ),
    );
    expect(sent.map((s) => s.primaryRecord.revision).sort()).toEqual([
      1, 2, 3, 4,
    ]);
    expect(
      await runWithTenantScope(tenantB, () =>
        svc.getTenantNotices(incidentId, tenantA),
      ),
    ).toEqual([]);
  });
});
