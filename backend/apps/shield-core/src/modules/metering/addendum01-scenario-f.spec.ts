import { MeteringService } from './metering.service';

describe('Addendum 01 Scenario F — Separate sensor/user metering, catalog version pinning & surface parity (G12-01 / G12-02)', () => {
  const svc = new MeteringService({} as any, {} as any, {} as any);

  const periodStartIso = '2026-04-01T00:00:00.000Z';
  const periodEndIso = '2026-05-01T00:00:00.000Z';

  const sensorObservations = [
    { sensorId: 'S1', eligible: true, occurredAtIso: '2026-04-05T10:00:00.000Z' },
    { sensorId: 'S1', eligible: true, occurredAtIso: '2026-04-06T10:00:00.000Z' }, // duplicate sensor
    { sensorId: 'S2', eligible: true, occurredAtIso: '2026-04-07T10:00:00.000Z' },
  ];
  const userObservations = [
    { userId: 'U1', eligible: true, occurredAtIso: '2026-04-05T11:00:00.000Z' },
  ];

  it('counts 2 unique sensors and 1 unique user before AND after a late U1<->S1 link, preserves accepted order catalog version across catalog updates, and routes missing catalog versions to review while retaining telemetry', () => {
    const catalogs = {
      'cat-v1': {
        unitRule: 'SEPARATE_UNIQUE_SENSOR_AND_USER' as const,
        sensorUnitPriceUsd: 100,
        userUnitPriceUsd: 50,
      },
      'cat-v2': {
        unitRule: 'SEPARATE_UNIQUE_SENSOR_AND_USER' as const,
        sensorUnitPriceUsd: 200,
        userUnitPriceUsd: 90,
      },
    };

    // Before late asset-user link
    const beforeLink = svc.evaluateSeparateUnitMetering({
      tenantId: 'tenant-a',
      orderId: 'ord-1',
      acceptedCatalogVersionId: 'cat-v1',
      availableCatalogVersions: catalogs,
      periodStartIso,
      periodEndIso,
      sensorObservations,
      userObservations,
    });
    expect(beforeLink.status).toBe('RATED');
    expect(beforeLink.uniqueEligibleSensorCount).toBe(2);
    expect(beforeLink.uniqueEligibleUserCount).toBe(1);
    expect(beforeLink.ratedAmountUsd).toBe(250);

    // After late link associating U1 with S1 + catalog v2 published -> counts & cat-v1 price MUST remain unchanged
    const afterLink = svc.evaluateSeparateUnitMetering({
      tenantId: 'tenant-a',
      orderId: 'ord-1',
      acceptedCatalogVersionId: 'cat-v1',
      availableCatalogVersions: catalogs,
      periodStartIso,
      periodEndIso,
      sensorObservations,
      userObservations,
      assetUserLinks: [
        {
          userId: 'U1',
          sensorId: 'S1',
          linkedAtIso: '2026-04-20T14:00:00.000Z',
        },
      ],
    });
    expect(afterLink.status).toBe('RATED');
    expect(afterLink.pinnedCatalogVersionId).toBe('cat-v1');
    expect(afterLink.uniqueEligibleSensorCount).toBe(2);
    expect(afterLink.uniqueEligibleUserCount).toBe(1);
    expect(afterLink.assetUserLinksRecorded).toBe(1);
    expect(afterLink.ratedAmountUsd).toBe(250);

    // Commercial surface parity across estimate, invoice preview, and entitlement decision
    const parity = svc.verifyCommercialSurfaceParity({
      estimate: {
        catalogVersionId: 'cat-v1',
        sensors: afterLink.uniqueEligibleSensorCount,
        users: afterLink.uniqueEligibleUserCount,
        totalUsd: afterLink.ratedAmountUsd!,
      },
      invoicePreview: {
        catalogVersionId: 'cat-v1',
        sensors: 2,
        users: 1,
        totalUsd: 250,
      },
      entitlementDecision: {
        catalogVersionId: 'cat-v1',
        sensors: 2,
        users: 1,
      },
    });
    expect(parity.parityVerified).toBe(true);
    expect(parity.mismatches).toEqual([]);

    // Missing accepted catalog version -> route to review & retain telemetry (NEVER auto-substitute cat-v2)
    const missingVersion = svc.evaluateSeparateUnitMetering({
      tenantId: 'tenant-a',
      orderId: 'ord-legacy',
      acceptedCatalogVersionId: 'cat-v0-deleted',
      availableCatalogVersions: catalogs,
      periodStartIso,
      periodEndIso,
      sensorObservations,
      userObservations,
    });
    expect(missingVersion.status).toBe('ROUTED_TO_REVIEW');
    expect(missingVersion.reviewReason).toBe(
      'MISSING_ACCEPTED_ORDER_CATALOG_VERSION',
    );
    expect(missingVersion.autoSubstitutedNewerCatalog).toBe(false);
    expect(missingVersion.telemetryRetainedCount).toBe(4);
    expect(missingVersion.ratedAmountUsd).toBeNull();

    // Negative control: unrelated Tenant B metering & catalog stay isolated
    const tenantB = svc.evaluateSeparateUnitMetering({
      tenantId: 'tenant-b',
      orderId: 'ord-b-1',
      acceptedCatalogVersionId: 'cat-v1',
      availableCatalogVersions: catalogs,
      periodStartIso,
      periodEndIso,
      sensorObservations: [{ sensorId: 'S-B1', eligible: true, occurredAtIso: '2026-04-08T10:00:00.000Z' }],
      userObservations: [],
    });
    expect(tenantB.status).toBe('RATED');
    expect(tenantB.uniqueEligibleSensorCount).toBe(1);
    expect(tenantB.uniqueEligibleUserCount).toBe(0);
    expect(tenantB.ratedAmountUsd).toBe(100);
  });
});
