import { describe, it, expect } from "vitest";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { metadata as rootMetadata } from "@/app/layout";
import { metadata as dashboardMetadata } from "@/app/customer/dashboard/layout";

describe("Reconciliation W02 / W12 / W13: Public Metadata, Robots & Sitemap", () => {
  it("W02 & W13: Root metadata removes Autonomous SecOps branding and defaults to noindex", () => {
    const titleObj = rootMetadata.title as { default?: string };
    expect(titleObj?.default).toBeDefined();
    expect(titleObj.default).not.toMatch(/Autonomous/i);
    expect(titleObj.default).not.toMatch(/Create Next App/i);
    expect(rootMetadata.robots).toEqual({ index: false, follow: false });
  });

  it("W12: Customer dashboard layout enforces noindex, nofollow", () => {
    expect(dashboardMetadata.robots).toEqual({ index: false, follow: false });
  });

  it("W12 & W13: robots.ts disallows authenticated/dashboard paths and allows public surfaces", () => {
    const cfg = robots();
    const rule = Array.isArray(cfg.rules) ? cfg.rules[0] : cfg.rules;
    expect(rule.allow).toEqual(
      expect.arrayContaining(["/trust", "/verify-certificate", "/assistant", "/help"]),
    );
    expect(rule.disallow).toEqual(
      expect.arrayContaining(["/customer/", "/admin/", "/api/", "/dashboard", "/accept-invite"]),
    );
  });

  it("W13: sitemap.ts lists only canonical public routes", () => {
    const entries = sitemap();
    const urls = entries.map((e) => e.url);
    expect(urls.some((u) => u.endsWith("/trust"))).toBe(true);
    expect(urls.some((u) => u.endsWith("/verify-certificate"))).toBe(true);
    expect(urls.some((u) => u.includes("/customer") || u.includes("/admin"))).toBe(false);
  });
});
