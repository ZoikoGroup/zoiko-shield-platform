import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const get = vi.fn();
const post = vi.fn();
const session = vi.fn();
vi.mock("@/lib/backend", () => ({
  asList: (v: unknown) => (Array.isArray(v) ? v : []),
  backend: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
}));
vi.mock("@/lib/customer-api", () => ({ customerApi: { session: () => session() } }));

import IncidentActions, { NEXT_STATES, memberLabel } from "@/components/customer/IncidentActions";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const incident = (over: object = {}) =>
  ({ id: "case-1", title: "t", description: null, severity: "HIGH", priority: "P2", status: "NEW", owner_id: null, queue_id: null, created_at: "", resolved_at: null, closed_at: null, ...over }) as any;
const member = (principalId: string, name = "Tenant Owner") =>
  ({ id: `m-${principalId}`, tenantId: "t1", principalId, status: "ACTIVE", source: "x", joinedAt: "", roles: [{ id: "r", name }] });

function serve(over: { members?: unknown[]; notes?: unknown[]; reviews?: unknown[] } = {}) {
  get.mockImplementation(async (path: string) => {
    if (path.endsWith("/members")) return over.members ?? [member(ME, "Analyst"), member(OTHER, "Analyst")];
    if (path.endsWith("/notes")) return over.notes ?? [];
    if (path.endsWith("/quality-reviews")) return over.reviews ?? [];
    throw new Error(`unexpected GET ${path}`);
  });
}

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  session.mockReset();
  session.mockResolvedValue({ id: ME, tenantId: "t1", email: "a@b.c", fullName: "A", environmentId: "e", region: "r" });
  post.mockResolvedValue({});
  serve();
});

describe("helpers", () => {
  it("never offers a step the state machine would refuse", () => {
    expect(NEXT_STATES.CLOSED).toEqual([]);
    for (const [from, tos] of Object.entries(NEXT_STATES)) {
      if (from !== "CLOSED") expect(tos).toContain("CLOSED");
    }
    expect(NEXT_STATES.NEW).toEqual(["TRIAGED", "CLOSED"]);
  });

  it("calls out the signed-in user and shortens other ids", () => {
    const me = { id: ME } as any;
    expect(memberLabel(member(ME) as any, me)).toBe("You (Tenant Owner)");
    expect(memberLabel(member(OTHER, "Analyst") as any, me)).toBe("Member 22222222 (Analyst)");
  });
});

describe("IncidentActions", () => {
  it("assigns the incident to a chosen member", async () => {
    const onChanged = vi.fn();
    render(<IncidentActions incident={incident()} onChanged={onChanged} />);
    await screen.findByText("You (Analyst)");
    expect(screen.getByText("Assign").hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByLabelText("Assign to"), { target: { value: OTHER } });
    fireEvent.click(screen.getByText("Assign"));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/cases/case-1/assign", { ownerId: OTHER }));
    expect(onChanged).toHaveBeenCalledWith("Owner updated.");
  });

  it("offers 'Assign to me' only when it isn't already mine", async () => {
    const { rerender } = render(<IncidentActions incident={incident()} onChanged={() => {}} />);
    fireEvent.click(await screen.findByText("Assign to me"));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/cases/case-1/assign", { ownerId: ME }));
    rerender(<IncidentActions incident={incident({ owner_id: ME })} onChanged={() => {}} />);
    await waitFor(() => expect(screen.queryByText("Assign to me")).toBeNull());
  });

  it("moves an incident only with a reason, and only to steps that are allowed", async () => {
    render(<IncidentActions incident={incident({ status: "NEW" })} onChanged={() => {}} />);
    const select = await screen.findByLabelText("Move to");
    expect(Array.from((select as HTMLSelectElement).options).map((o) => o.value)).toEqual(["", "TRIAGED", "CLOSED"]);

    fireEvent.change(select, { target: { value: "TRIAGED" } });
    expect(screen.getByText("Move to Triaged").hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "  looked at it  " } });
    fireEvent.click(screen.getByText("Move to Triaged"));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/cases/case-1/transition", { toState: "TRIAGED", reason: "looked at it" }),
    );
  });

  it("sends a reason category only when closing, and warns about the review for High severity", async () => {
    render(<IncidentActions incident={incident()} onChanged={() => {}} />);
    fireEvent.change(await screen.findByLabelText("Move to"), { target: { value: "TRIAGED" } });
    expect(screen.queryByLabelText("Reason category")).toBeNull();
    fireEvent.change(screen.getByLabelText("Move to"), { target: { value: "CLOSED" } });
    expect(screen.getByText(/needs approval from a\s+different member/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "test push" } });
    fireEvent.change(screen.getByLabelText("Reason category"), { target: { value: "FALSE_POSITIVE" } });
    fireEvent.click(screen.getByText("Move to Closed"));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/cases/case-1/transition", { toState: "CLOSED", reason: "test push", disposition: "FALSE_POSITIVE" }),
    );
  });

  it("does not warn about a review when closing a Low incident", async () => {
    render(<IncidentActions incident={incident({ severity: "LOW" })} onChanged={() => {}} />);
    fireEvent.change(await screen.findByLabelText("Move to"), { target: { value: "CLOSED" } });
    expect(screen.queryByText(/needs approval/)).toBeNull();
  });

  it("shows the server's reason when it refuses, and reloads the review that was requested", async () => {
    post.mockRejectedValueOnce(new Error("A CLOSURE_REVIEW must be approved by another reviewer before this case can move to CLOSED"));
    render(<IncidentActions incident={incident()} onChanged={() => {}} />);
    fireEvent.change(await screen.findByLabelText("Move to"), { target: { value: "CLOSED" } });
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "done" } });
    serve({ reviews: [{ id: "rv1", review_type: "CLOSURE_REVIEW", trigger: "HIGH case moving to CLOSED", requested_by: ME, status: "PENDING", comments: null }] });
    fireEvent.click(screen.getByText("Move to Closed"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/must be approved by another reviewer/);
    const region = await screen.findByRole("region", { name: "Review" });
    expect(region.textContent).toMatch(/Closure review requested/);
  });

  it("won't let you approve a review you requested yourself", async () => {
    serve({ reviews: [{ id: "rv1", review_type: "CLOSURE_REVIEW", trigger: "x", requested_by: ME, status: "PENDING", comments: null }] });
    render(<IncidentActions incident={incident()} onChanged={() => {}} />);
    expect((await screen.findByRole("region", { name: "Review" })).textContent).toMatch(/can.t approve your own request/);
    expect(screen.queryByText("Approve")).toBeNull();
  });

  it("lets a different member approve or reject", async () => {
    serve({ reviews: [{ id: "rv1", review_type: "CLOSURE_REVIEW", trigger: "x", requested_by: OTHER, status: "PENDING", comments: null }] });
    render(<IncidentActions incident={incident()} onChanged={() => {}} />);
    fireEvent.click(await screen.findByText("Approve"));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/cases/case-1/quality-reviews/rv1/decide", { decision: "APPROVED" }),
    );
    expect(screen.getByText("Reject")).toBeTruthy();
  });

  it("ignores reviews that are already decided", async () => {
    serve({ reviews: [{ id: "rv0", review_type: "CLOSURE_REVIEW", trigger: "x", requested_by: OTHER, status: "APPROVED", comments: null }] });
    render(<IncidentActions incident={incident()} onChanged={() => {}} />);
    await screen.findByText("Notes");
    expect(screen.queryByRole("region", { name: "Review" })).toBeNull();
  });

  it("shows notes and adds a new one", async () => {
    serve({ notes: [{ id: "n1", author_id: ME, content: "Checked the repo, test push.", created_at: "2026-11-28T10:00:00Z" }] });
    render(<IncidentActions incident={incident()} onChanged={() => {}} />);
    expect(await screen.findByText("Checked the repo, test push.")).toBeTruthy();
    expect(screen.getByText(/You ·/)).toBeTruthy();
    expect(screen.getByText("Add note").hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByLabelText("New note"), { target: { value: "  follow up  " } });
    fireEvent.click(screen.getByText("Add note"));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/cases/case-1/notes", { content: "follow up" }));
    await waitFor(() => expect((screen.getByLabelText("New note") as HTMLTextAreaElement).value).toBe(""));
  });

  it("offers nothing to move on a closed incident", async () => {
    render(<IncidentActions incident={incident({ status: "CLOSED" })} onChanged={() => {}} />);
    expect(await screen.findByText("This incident is closed.")).toBeTruthy();
    expect(screen.queryByLabelText("Move to")).toBeNull();
  });

  it("drops the half-typed form when a different incident is selected", async () => {
    const { rerender } = render(<IncidentActions incident={incident()} onChanged={() => {}} />);
    fireEvent.change(await screen.findByLabelText("New note"), { target: { value: "draft" } });
    rerender(<IncidentActions incident={incident({ id: "case-2" })} onChanged={() => {}} />);
    await waitFor(() => expect((screen.getByLabelText("New note") as HTMLTextAreaElement).value).toBe(""));
    expect(get).toHaveBeenCalledWith("/api/v1/cases/case-2/notes");
  });

  it("says so when it can't load, rather than showing empty controls as if all is well", async () => {
    get.mockRejectedValue(new Error("boom"));
    render(<IncidentActions incident={incident()} onChanged={() => {}} />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/Could not load incident actions: boom/);
  });
});

describe("IncidentActions: closing shortcut and the second-member rule", () => {
  const only = (id: string) => serve({ members: [member(id, "Analyst")] });

  it("'Close as false positive' preselects the close, the category and a reason to finish", async () => {
    render(<IncidentActions incident={incident({ severity: "LOW" })} onChanged={() => {}} />);
    fireEvent.click(await screen.findByText("Close as false positive"));
    expect((screen.getByLabelText("Move to") as HTMLSelectElement).value).toBe("CLOSED");
    expect((screen.getByLabelText("Reason category") as HTMLSelectElement).value).toBe("FALSE_POSITIVE");
    const reason = screen.getByLabelText("Reason") as HTMLTextAreaElement;
    expect(reason.value).toBe("False positive: ");
    fireEvent.change(reason, { target: { value: "False positive: my own test push" } });
    fireEvent.click(screen.getByText("Move to Closed"));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/cases/case-1/transition", {
        toState: "CLOSED",
        reason: "False positive: my own test push",
        disposition: "FALSE_POSITIVE",
      }),
    );
  });

  it("does not overwrite a reason that was already typed", async () => {
    render(<IncidentActions incident={incident({ severity: "LOW" })} onChanged={() => {}} />);
    fireEvent.change(await screen.findByLabelText("Move to"), { target: { value: "TRIAGED" } });
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "already written" } });
    fireEvent.click(screen.getByText("Close as false positive"));
    expect((screen.getByLabelText("Reason") as HTMLTextAreaElement).value).toBe("already written");
  });

  it("tells a sole member up front that nobody can approve a High closure, and sends nothing", async () => {
    only(ME);
    render(<IncidentActions incident={incident({ severity: "HIGH" })} onChanged={() => {}} />);
    fireEvent.click(await screen.findByText("Close as false positive"));
    expect((await screen.findByRole("note")).textContent).toMatch(/only active member.*Settings → Members.*Nothing has been requested/);
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "False positive: test" } });
    expect(screen.getByText("Move to Closed").hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByText("Move to Closed"));
    expect(post).not.toHaveBeenCalled();
  });

  it("does not block a sole member from closing a Low incident (no review is needed)", async () => {
    only(ME);
    render(<IncidentActions incident={incident({ severity: "LOW" })} onChanged={() => {}} />);
    fireEvent.click(await screen.findByText("Close as false positive"));
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "False positive: test" } });
    expect(screen.queryByRole("note")).toBeNull();
    expect(screen.getByText("Move to Closed").hasAttribute("disabled")).toBe(false);
  });

  it("does not claim 'only member' when the member list could not be loaded", async () => {
    get.mockImplementation(async (path: string) => {
      if (path.endsWith("/members")) throw new Error("members unavailable");
      return [];
    });
    render(<IncidentActions incident={incident({ severity: "HIGH" })} onChanged={() => {}} />);
    await screen.findByRole("alert");
    fireEvent.change(screen.getByLabelText("Move to"), { target: { value: "CLOSED" } });
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("with a second member it just explains the review", async () => {
    render(<IncidentActions incident={incident({ severity: "HIGH" })} onChanged={() => {}} />);
    fireEvent.click(await screen.findByText("Close as false positive"));
    await screen.findByText("You (Analyst)");
    expect(screen.queryByRole("note")).toBeNull();
    expect(screen.getByText(/needs approval from a\s+different member/)).toBeTruthy();
  });

  it("lets a tenant owner who is the only member close a high-severity incident without a second person", async () => {
    serve({ members: [member(ME)] });
    render(<IncidentActions incident={incident()} onChanged={() => {}} />);
    fireEvent.change(await screen.findByLabelText("Move to"), { target: { value: "CLOSED" } });
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "done" } });
    expect(screen.queryByText(/needs approval/)).toBeNull();
    expect(screen.queryByRole("note")).toBeNull();
    expect((screen.getByText("Move to Closed") as HTMLButtonElement).disabled).toBe(false);
  });
});
