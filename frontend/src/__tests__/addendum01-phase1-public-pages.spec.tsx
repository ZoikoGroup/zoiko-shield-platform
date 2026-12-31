import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import HelpDocumentationPage from "@/app/help/page";
import TrustCenterPage from "@/app/trust/page";
import PricingPage from "@/app/pricing/page";
import VerifyCertificatePage from "@/app/verify-certificate/page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/trust",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/lib/api-client", () => ({
  ZoikoShieldApiClient: {
    getPlanTiers: vi.fn(async () => [
      {
        id: "essential",
        tierCode: "ESSENTIAL",
        displayName: "Shield Essential",
        pricing: { monthlyUsd: 1200, isContractOnly: false },
        allocations: { maxProtectedAssets: 100, includedTelemetryGbPerDay: 10 },
        highlightedFeatures: ["OCSF Normalization"],
      },
    ]),
    recommendPlan: vi.fn(async () => ({
      recommendedPlan: {
        displayName: "Shield Essential",
        pricing: { monthlyUsd: 1200, isContractOnly: false },
      },
      rationale: ["Fits 100 assets"],
    })),
  },
}));

describe("Addendum 01 Phase 1 — Public Pages & Controls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("public-service-health")) {
        return new Response(
          JSON.stringify({
            overallStatus: "Status unavailable",
            freshnessState: "STALE",
            generatedAt: "2026-12-28T00:00:00.000Z",
            upcomingMaintenance: [
              {
                id: "maint-past",
                title: "Elapsed January 2026 window",
                startsAt: "2026-01-28T00:00:00.000Z",
                endsAt: "2026-01-28T02:00:00.000Z",
              },
              {
                id: "maint-future",
                title: "Scheduled future maintenance",
                startsAt: "2099-01-01T00:00:00.000Z",
                endsAt: "2099-01-01T02:00:00.000Z",
              },
            ],
            limitations: ["Freshness feed stale"],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("public-trust-overview")) {
        return new Response(
          JSON.stringify({
            trustStatus: "UNDER_REVIEW",
            securityPosture: "UNATTESTED",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("public-services")) {
        return new Response(
          JSON.stringify([
            {
              id: "svc-core",
              name: "ZoikoShield Core",
              status: "OPERATIONAL",
              regions: ["us-central1"],
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("domains")) {
        return new Response(
          JSON.stringify([{ domain: "G01", name: "Public Assurance", available: 1, total: 3 }]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    }) as typeof fetch;
  });

  it("Support Center / Help (G02/G11-01): renders no tenant profile, integrations list, or pending reviews on anonymous view", () => {
    const { container } = render(<HelpDocumentationPage />);
    expect(screen.getByText(/Help & Documentation/i)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/verified tenant profile|pending reviews/i);
  });

  it("System Status & Trust Center (G01-01, G01-03/G05-01): expires past maintenance windows, shows Status unavailable when stale, and lists region/assurance claims", async () => {
    render(<TrustCenterPage />);
    await waitFor(() => {
      expect(screen.getAllByText(/Status unavailable/i).length).toBeGreaterThan(0);
    });
    expect(screen.queryByText(/Elapsed January 2026 window/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Scheduled future maintenance/i)).toBeInTheDocument();
    expect(screen.getByText(/us-central1/i)).toBeInTheDocument();
    expect(screen.getByText(/G01 Public Assurance & Claim Governance Registry/i)).toBeInTheDocument();
  });

  it("Pricing & Cost Estimator (G01-02/G12-01, G12-02): omits withdrawn claims, flags 90-day search window and host-to-user rule for approval, and marks estimates indicative", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { container } = render(<PricingPage />);
      await waitFor(() => {
        expect(screen.getByText(/Pending Commercial & Legal Approval/i)).toBeInTheDocument();
      });
      expect(screen.getByText(/90-day search window/i)).toBeInTheDocument();
      expect(screen.getByText(/host-to-user counting rule/i)).toBeInTheDocument();
      expect(screen.getByText(/Indicative Estimate Only/i)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Download Indicative Estimate/i })).toBeInTheDocument();
      expect(container.textContent).not.toMatch(/7-year HIPAA|seven-year HIPAA|zero overruns/i);
      const keyWarnings = errorSpy.mock.calls.filter((args) =>
        args.some((a) => String(a).includes('unique "key" prop')),
      );
      expect(keyWarnings).toHaveLength(0);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("Evidence Verifier (G06-02): renders explicit public verifier gating notice", () => {
    render(<VerifyCertificatePage />);
    expect(
      screen.getByText(/Public Evidence Verifier — Explicitly Gated \(G06-02\)/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/An internal or client-side offline test cannot establish public availability/i),
    ).toBeInTheDocument();
  });
});
