import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import EmailOverviewPage from "@/app/email/page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/email",
  useSearchParams: () => new URLSearchParams(),
}));

const mockOverview = {
  protectionState: "HEALTHY_SYNCED" as const,
  truthBanner: "Read-only telemetry healthy across verified window.",
  phase2ActionsLocked: true,
  activePolicyVersion: "v1.0.0",
  connectorsSummary: { active: 1, total: 1, degraded: 0, revoked: 0 },
  coverageDenominator: {
    ingestedEvents: 42,
    eligibleEvents: 42,
    completenessGrade: "COMPLETE",
    missingEvents: 0,
  },
  openFindingsCount: 2,
  criticalFindingsCount: 1,
  pendingActionsCount: 0,
  providers: [
    {
      id: "conn-1",
      displayName: "M365 Defender",
      provider: "MICROSOFT_365",
      residencyCode: "US",
      lastSyncAt: "2026-12-30T10:00:00.000Z",
      status: "ACTIVE",
    },
  ],
  recentThreats: [],
};

vi.mock("@/lib/api-client", () => ({
  ZoikoShieldApiClient: {
    getEmailOverview: vi.fn(async () => mockOverview),
  },
}));

describe("WF-01 Email Overview — Export summary CTA", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders Export summary CTA and downloads JSON summary on click", async () => {
    const createObjectURLSpy = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:mock-summary");
    const revokeObjectURLSpy = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    render(<EmailOverviewPage />);

    const exportBtn = await screen.findByRole("button", {
      name: /export summary/i,
    });
    await waitFor(() => expect(exportBtn).not.toBeDisabled());

    fireEvent.click(exportBtn);

    expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLSpy).toHaveBeenCalledWith("blob:mock-summary");

    createObjectURLSpy.mockRestore();
    revokeObjectURLSpy.mockRestore();
    clickSpy.mockRestore();
  });
});
