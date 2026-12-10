import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const post = vi.fn();
vi.mock("@/lib/backend", () => ({ backend: { post: (...a: unknown[]) => post(...a) } }));

import ProposeActionForm, { ACTIONS, CUSTOM_ACTION, CUSTOM_VALUE, looksLikeIp, problemWith } from "@/components/customer/ProposeActionForm";

const incident = (over: object = {}) => ({ id: "case-1", status: "NEW", severity: "HIGH", ...over }) as any;
const open = () => fireEvent.click(screen.getByText("+ Propose a response action"));
const fill = (action: string, target: string, why = "Repeated pushes from an unknown account") => {
  fireEvent.change(screen.getByLabelText("Action"), { target: { value: action } });
  fireEvent.change(screen.getByLabelText("Target"), { target: { value: target } });
  fireEvent.change(screen.getByLabelText("Why"), { target: { value: why } });
};

beforeEach(() => {
  post.mockReset();
  post.mockResolvedValue({});
});

describe("helpers", () => {
  it("only offers actions the platform has adapters for, each with a sensible target kind", () => {
    expect(ACTIONS.map((a) => a.value).sort()).toEqual(
      [
        "APPLY_WAF_BLOCK", "ATTACH_DENY_ALL_POLICY", "DEACTIVATE_ACCESS_KEYS", "DISABLE_USER_ACCOUNT", "FORCE_PASSWORD_RESET",
        "ISOLATE_ENDPOINT", "QUARANTINE_FILE", "QUARANTINE_IP_CIDR", "REVOKE_IAM_SESSION", "REVOKE_USER_SESSIONS",
      ].sort(),
    );
    for (const a of ACTIONS.filter((x) => x.targetType === "IP_ADDRESS")) expect(a.kind).toBe("ip");
  });

  it("recognises IPs and ranges, and rejects nonsense", () => {
    for (const ok of ["203.0.113.7", "10.0.0.0/8", "2001:db8::1", "2001:db8::/32"]) expect(looksLikeIp(ok)).toBe(true);
    for (const bad of ["", "999.1.1.1", "1.2.3", "1.2.3.4/40", "host-1", "1.2.3.4; rm", "http://1.2.3.4"]) expect(looksLikeIp(bad)).toBe(false);
  });

  it("explains what is missing in order", () => {
    const wafBlock = ACTIONS.find((a) => a.value === "APPLY_WAF_BLOCK");
    expect(problemWith(undefined, "x", "long enough reason")).toMatch(/Choose an action/);
    expect(problemWith(wafBlock, " ", "long enough reason")).toMatch(/Say what it applies to/);
    expect(problemWith(wafBlock, "not-an-ip", "long enough reason")).toMatch(/IP address/);
    expect(problemWith(wafBlock, "203.0.113.7", "short")).toMatch(/at least 12 characters/);
    expect(problemWith(wafBlock, "203.0.113.7", "long enough reason")).toBeNull();
  });
});

describe("ProposeActionForm", () => {
  it("sends the proposal to this incident, as a human recommendation, with its undo action", async () => {
    const onProposed = vi.fn();
    render(<ProposeActionForm incident={incident()} onProposed={onProposed} />);
    open();
    fill("DISABLE_USER_ACCOUNT", "  mallory@example.com ");
    fireEvent.click(screen.getByText("Propose action"));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/cases/case-1/response-proposals", {
        targetType: "USER",
        targetId: "mallory@example.com",
        actionType: "DISABLE_USER_ACCOUNT",
        reason: "Repeated pushes from an unknown account",
        recommendationSource: "HUMAN",
        reversible: true,
        rollbackActionType: "ENABLE_USER_ACCOUNT",
      }),
    );
    expect(onProposed).toHaveBeenCalledWith(expect.stringMatching(/Disable user account.*another member/));
  });

  it("marks an action with no undo as not reversible, and includes the risk when given", async () => {
    render(<ProposeActionForm incident={incident()} onProposed={() => {}} />);
    open();
    fill("REVOKE_USER_SESSIONS", "alice@example.com");
    expect(screen.getByText(/can’t be undone automatically/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Risk if it goes wrong"), { target: { value: "Alice is signed out mid-deploy" } });
    fireEvent.click(screen.getByText("Propose action"));
    await waitFor(() => expect(post).toHaveBeenCalled());
    const body = post.mock.calls[0][1];
    expect(body).toMatchObject({ reversible: false, residualRisk: "Alice is signed out mid-deploy" });
    expect(body).not.toHaveProperty("rollbackActionType");
  });

  it("checks an IP before sending anything", async () => {
    render(<ProposeActionForm incident={incident()} onProposed={() => {}} />);
    open();
    fill("APPLY_WAF_BLOCK", "banana");
    fireEvent.click(screen.getByText("Propose action"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/IP address/);
    expect(post).not.toHaveBeenCalled();
  });

  it("says it only records a proposal, that a different member must approve, and that approval simulates", () => {
    render(<ProposeActionForm incident={incident()} onProposed={() => {}} />);
    open();
    expect(screen.getByText(/only records a proposal/).textContent).toMatch(/different member must approve.*simulation, not a live change/);
  });

  it("shows the server's refusal and keeps what was typed", async () => {
    post.mockRejectedValueOnce(new Error("Actor is not authorized to create response proposals"));
    render(<ProposeActionForm incident={incident()} onProposed={() => {}} />);
    open();
    fill("ISOLATE_ENDPOINT", "laptop-7");
    fireEvent.click(screen.getByText("Propose action"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/not authorized/);
    expect((screen.getByLabelText("Target") as HTMLInputElement).value).toBe("laptop-7");
  });

  it("clears and closes after a successful proposal, and can be cancelled", async () => {
    render(<ProposeActionForm incident={incident()} onProposed={() => {}} />);
    open();
    fill("ISOLATE_ENDPOINT", "laptop-7");
    fireEvent.click(screen.getByText("Propose action"));
    await waitFor(() => expect(screen.getByText("+ Propose a response action")).toBeTruthy());
    open();
    expect((screen.getByLabelText("Action") as HTMLSelectElement).value).toBe("");
    fireEvent.click(screen.getByText("Cancel"));
    expect(screen.getByText("+ Propose a response action")).toBeTruthy();
  });

  it("offers nothing on a closed incident", () => {
    render(<ProposeActionForm incident={incident({ status: "CLOSED" })} onProposed={() => {}} />);
    expect(screen.queryByText("+ Propose a response action")).toBeNull();
  });

  it("lets a person enter their own action name, field and value", async () => {
    const onProposed = vi.fn();
    render(<ProposeActionForm incident={incident()} onProposed={onProposed} />);
    open();
    fireEvent.change(screen.getByLabelText("Action"), { target: { value: CUSTOM_VALUE } });
    fireEvent.change(screen.getByLabelText("Action name"), { target: { value: "  Block account " } });
    fireEvent.change(screen.getByLabelText("Field"), { target: { value: "Email address" } });
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: " mallory@example.com " } });
    fireEvent.change(screen.getByLabelText("Why"), { target: { value: "Pushed from an unknown account" } });
    fireEvent.click(screen.getByText("Propose action"));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/cases/case-1/response-proposals", {
        targetType: "Email address",
        targetId: "mallory@example.com",
        actionType: "Block account",
        reason: "Pushed from an unknown account",
        recommendationSource: "HUMAN",
        reversible: false,
      }),
    );
    expect(onProposed).toHaveBeenCalledWith(expect.stringContaining("Proposed: Block account."));
  });

  it("asks for the action name and field before a custom action can be sent", () => {
    const custom = { name: "", field: "" };
    expect(problemWith(CUSTOM_ACTION, "v", "long enough reason", custom)).toMatch(/Name the action/);
    expect(problemWith(CUSTOM_ACTION, "v", "long enough reason", { name: "Block", field: "" })).toMatch(/Say what the value is/);
    expect(problemWith(CUSTOM_ACTION, "", "long enough reason", { name: "Block", field: "Email" })).toMatch(/Say what it applies to/);
    expect(problemWith(CUSTOM_ACTION, "v", "long enough reason", { name: "Block", field: "Email" })).toBeNull();
  });
});
