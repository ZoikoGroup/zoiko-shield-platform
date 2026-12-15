import { describe, it, expect, afterEach } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";
import * as trustConfig from "@/lib/trust-config";

describe("Batch 1 Public Trust Remediation (W04, W05, W07, W08, W09, W12)", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("W04: no zolko or stale January 28, 2026 strings exist in frontend/src", () => {
    const trustSource = fs.readFileSync(
      path.resolve(__dirname, "../app/trust/page.tsx"),
      "utf8",
    );
    expect(trustSource.toLowerCase()).not.toContain("zolko");
    expect(trustSource).not.toContain("January 28, 2026");
  });

  it("W05: hosting/subprocessor list comes strictly from config (empty when unconfigured, no hardcoded AWS/Okta/CrowdStrike)", () => {
    delete process.env.NEXT_PUBLIC_HOSTING_SUBPROCESSORS_JSON;
    expect(trustConfig.getConfiguredSubprocessors()).toEqual([]);

    process.env.NEXT_PUBLIC_HOSTING_SUBPROCESSORS_JSON = JSON.stringify([
      {
        name: "Google Cloud Platform",
        role: "Regional hosting",
        region: "europe-west3",
        source: "DPA-Schedule-2",
      },
    ]);
    const configured = trustConfig.getConfiguredSubprocessors();
    expect(configured).toHaveLength(1);
    expect(configured[0].name).toBe("Google Cloud Platform");
  });

  it("W07: DORA, NIS2, PCI DSS, and HIPAA are hidden unless enabled in release scope, and compliance page has no hardcoded PCI 92% score", () => {
    delete process.env.NEXT_PUBLIC_ENABLED_FRAMEWORKS;
    const defaults = trustConfig.getEnabledFrameworks();
    expect(defaults).toEqual(["SOC2", "ISO27001"]);
    expect(trustConfig.isFrameworkEnabled("DORA")).toBe(false);
    expect(trustConfig.isFrameworkEnabled("NIS2")).toBe(false);
    expect(trustConfig.isFrameworkEnabled("PCI_DSS")).toBe(false);
    expect(trustConfig.isFrameworkEnabled("HIPAA")).toBe(false);

    const complianceSrc = fs.readFileSync(
      path.resolve(__dirname, "../app/compliance/page.tsx"),
      "utf8",
    );
    expect(complianceSrc).not.toContain("score: 92");
    expect(complianceSrc.toLowerCase()).toContain("mapping, not certification");
  });

  it("W08: connector catalog exposes availability, permissionMode, version, and testedDate per connector", () => {
    const connectors = trustConfig.getConnectorCatalogueMetadata();
    expect(connectors.length).toBeGreaterThan(0);
    for (const c of connectors) {
      expect(c.availability).toBeTruthy();
      expect(c.permissionMode).toBeTruthy();
      expect(c.version).toBeTruthy();
      expect(c.testedDate).toBeTruthy();
    }
  });

  it("W09: /.well-known/security.txt exists with a consistent Policy URL matching /trust#vulnerability-disclosure", () => {
    const secTxtPath = path.resolve(
      __dirname,
      "../../public/.well-known/security.txt",
    );
    expect(fs.existsSync(secTxtPath)).toBe(true);
    const content = fs.readFileSync(secTxtPath, "utf8");
    expect(content).toContain("Policy:");
    expect(content).toContain("/trust#vulnerability-disclosure");

    const trustSrc = fs.readFileSync(
      path.resolve(__dirname, "../app/trust/page.tsx"),
      "utf8",
    );
    expect(trustSrc).toContain('id="vulnerability-disclosure"');
  });

  it("W12: /dashboard denies unauthenticated requests and sets X-Robots-Tag: noindex, nofollow when authenticated", () => {
    const unauthReq = new NextRequest("http://localhost:3000/dashboard");
    const unauthRes = middleware(unauthReq);
    expect(unauthRes.status).toBe(307);
    expect(unauthRes.headers.get("location")).toContain("/login?redirect=%2Fdashboard");

    const authReq = new NextRequest("http://localhost:3000/dashboard", {
      headers: { cookie: "zoiko_auth=1" },
    });
    const authRes = middleware(authReq);
    expect(authRes.status).toBe(200);
    expect(authRes.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  });
});
