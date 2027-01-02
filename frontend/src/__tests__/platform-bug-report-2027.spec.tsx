import React from "react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const mockPathname = vi.fn(() => "/login");

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/image", () => ({
  default: (props: Record<string, unknown>) => {
    const { priority: _p, fill: _f, unoptimized: _u, ...rest } = props;
    // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
    return <img {...rest} />;
  },
}));

vi.mock("@/components/public-assistant/api", () => ({
  loadConfig: vi.fn().mockResolvedValue({
    flags: { assistant_launcher: true, assistant_kill: false },
  }),
}));

import { AuthShell } from "@/components/auth/AuthShell";
import PrivacyPolicyPage from "@/app/privacy/page";
import TermsOfServicePage from "@/app/terms/page";
import SecurityPage from "@/app/security/page";
import AccessibilityPage from "@/app/accessibility/page";
import { PublicAssistantMount } from "@/components/public-assistant/PublicAssistantMount";
import HomePage from "@/app/page";
import ContinuousCompliancePage from "@/app/compliance/page";
import { ZoikoShieldApiClient, ZoikoShieldApiError } from "@/lib/api-client";

describe("Jan 2027 Zoiko Shield bug report regression tests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPathname.mockReturnValue("/login");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("Bugs #1 & #2: login footer links point to 5 distinct dedicated routes", () => {
    render(
      <AuthShell activeTab="login">
        <div>Login form</div>
      </AuthShell>,
    );

    expect(screen.getByRole("link", { name: "Privacy" })).toHaveAttribute("href", "/privacy");
    expect(screen.getByRole("link", { name: "Terms" })).toHaveAttribute("href", "/terms");
    expect(screen.getByRole("link", { name: "Security" })).toHaveAttribute("href", "/security");
    expect(screen.getByRole("link", { name: "Accessibility" })).toHaveAttribute("href", "/accessibility");
    expect(screen.getByRole("link", { name: "Help" })).toHaveAttribute("href", "/help");
  });

  it("Bugs #1 & #2: Privacy, Terms, Security, and Accessibility pages render", () => {
    const pages = [
      { Component: PrivacyPolicyPage, heading: /Privacy Policy/i },
      { Component: TermsOfServicePage, heading: /Terms of Service/i },
      { Component: SecurityPage, heading: /Security Overview/i },
      { Component: AccessibilityPage, heading: /Accessibility Statement/i },
    ];
    for (const { Component, heading } of pages) {
      const { unmount } = render(<Component />);
      expect(screen.getByRole("heading", { name: heading })).toBeInTheDocument();
      unmount();
    }
  });

  it("Bug #4: Command Center time-range dropdown opens and updates selection", async () => {
    vi.spyOn(ZoikoShieldApiClient, "getConnectors").mockResolvedValue([]);
    render(<HomePage />);

    const trigger = await screen.findByRole("button", { name: /Time range: Last 24 hours/i });
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(screen.getByRole("button", { name: "Last 7 days" }));
    expect(screen.getByRole("button", { name: /Time range: Last 7 days/i })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.getByText(/illustrative 7 days layout/i)).toBeInTheDocument();
  });

  it("Bug #5: Export Airgap Bundle downloads baseline snapshot on 403 and alerts on 500", async () => {
    vi.spyOn(ZoikoShieldApiClient, "getComplianceDriftAssessment").mockResolvedValue({
      score: 92,
      driftStatus: "COMPLIANT",
      slaAlarms: [],
    } as any);
    vi.spyOn(ZoikoShieldApiClient, "evaluateDoraPosture").mockResolvedValue(null as any);
    vi.spyOn(ZoikoShieldApiClient, "evaluateNis2Posture").mockResolvedValue(null as any);

    const createObjectURL = vi.fn(() => "blob:mock-snapshot");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const exportSpy = vi
      .spyOn(ZoikoShieldApiClient, "exportAirgapPackage")
      .mockRejectedValueOnce(new ZoikoShieldApiError("G4 gate disabled", 403, "/api/v1/compliance/airgap/export-package"))
      .mockRejectedValueOnce(new ZoikoShieldApiError("Internal error", 500, "/api/v1/compliance/airgap/export-package"));

    render(<ContinuousCompliancePage />);
    const exportBtn = await screen.findByRole("button", { name: /Export Airgap Bundle/i });

    fireEvent.click(exportBtn);
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Baseline compliance snapshot JSON downloaded/i)).toBeInTheDocument();

    fireEvent.click(exportBtn);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Failed to export compliance bundle: Internal error/i);
    expect(exportSpy).toHaveBeenCalledTimes(2);
  });

  it("Bug #7: authenticated workspace routes show persistent ZS AI Copilot shortcut", () => {
    mockPathname.mockReturnValue("/customer/dashboard");
    render(<PublicAssistantMount />);

    const link = screen.getByRole("link", { name: /Open AI Security Copilot/i });
    expect(link).toHaveAttribute("href", "/copilot");
  });

  it("Bug #8: login page docks the assistant launcher to the bottom-left on desktop", () => {
    mockPathname.mockReturnValue("/login");
    const { container } = render(<PublicAssistantMount />);
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.className).toContain("lg:left-6");
    expect(wrapper.className).toContain("lg:right-auto");
  });
});
