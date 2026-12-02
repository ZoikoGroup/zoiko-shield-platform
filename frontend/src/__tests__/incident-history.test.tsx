import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const get = vi.fn();
vi.mock("@/lib/backend", () => ({
  asList: (v: unknown) => (Array.isArray(v) ? v : []),
  backend: { get: (...a: unknown[]) => get(...a) },
}));

import IncidentHistory, { actorLabel, buildHistory } from "@/components/customer/IncidentHistory";

const ME = "11111111-1111-4111-8111-111111111111";

describe("buildHistory", () => {
  it("merges steps, notes and response actions, newest first, with their details", () => {
    const items = buildHistory(
      [{ id: "t1", entry_type: "STATUS_CHANGED", actor_id: ME, title: "Status changed: NEW -> TRIAGED", summary: "Looks real", occurred_at: "2026-12-02T10:00:00Z" }],
      [{ id: "n1", author_id: ME, content: "Checked the repo", classification: "INTERNAL", created_at: "2026-12-02T11:00:00Z" }],
      [{ id: "p1", action_type: "DISABLE_USER_ACCOUNT", target_type: "USER", target_id: "m@x.io", reason: "Unknown pusher", status: "APPROVED", requested_by: "22222222-2222-4222-8222-222222222222", created_at: "2026-12-02T12:00:00Z" }],
      ME,
    );
    expect(items.map((i) => i.kind)).toEqual(["Response action", "Note", "Step"]);
    expect(items[0].facts).toContain("Status: Approved");
    expect(items[0].actor).toBe("22222222");
    expect(items[1].detail).toBe("Checked the repo");
    expect(items[2].actor).toBe("You");
    expect(items[2].detail).toBe("Looks real");
  });

  it("shows each decision as its own step, by whoever made it, at the time it was made", () => {
    const items = buildHistory(
      [],
      [],
      [{
        id: "p1", action_type: "DISABLE_USER_ACCOUNT", target_type: "USER", target_id: "m@x.io", reason: "Unknown pusher",
        status: "APPROVED", requested_by: ME, created_at: "2026-12-02T12:00:00Z",
        approvals: [{ approver_id: ME, decision: "APPROVED", reason: "Confirmed", approved_at: "2026-12-02T12:05:00Z" }],
      }],
      ME,
    );
    expect(items.map((i) => i.title)).toEqual(["Approved: Disable user account", "Proposed: Disable user account"]);
    expect(items[0]).toMatchObject({ actor: "You", detail: "Confirmed", at: "2026-12-02T12:05:00Z" });
  });

  it("labels the signed-in user and leaves unknown actors out", () => {
    expect(actorLabel(ME, ME)).toBe("You");
    expect(actorLabel(null, ME)).toBeNull();
  });
});

describe("IncidentHistory", () => {
  beforeEach(() => {
    get.mockReset();
  });

  it("shows every step with its detail", async () => {
    get.mockImplementation(async (path: string) => {
      if (path.endsWith("/timeline")) return [{ id: "t1", entry_type: "STATUS_CHANGED", actor_id: ME, title: "Status changed: TRIAGED -> INVESTIGATING", summary: "Checking the push", occurred_at: "2026-12-02T10:00:00Z" }];
      if (path.endsWith("/notes")) return [{ id: "n1", author_id: ME, content: "Blocked the account", created_at: "2026-12-02T11:00:00Z" }];
      return { proposals: [] };
    });
    render(<IncidentHistory incidentId="case-1" meId={ME} />);
    expect(await screen.findByText("Status changed: TRIAGED -> INVESTIGATING")).toBeTruthy();
    expect(screen.getByText("Checking the push")).toBeTruthy();
    expect(screen.getByText("Blocked the account")).toBeTruthy();
  });

  it("still shows what loaded, and says what didn't", async () => {
    get.mockImplementation(async (path: string) => {
      if (path.endsWith("/notes")) throw new Error("boom");
      if (path.endsWith("/timeline")) return [{ id: "t1", title: "Case opened", summary: null, occurred_at: "2026-12-02T10:00:00Z" }];
      return { proposals: [] };
    });
    render(<IncidentHistory incidentId="case-1" />);
    expect(await screen.findByText("Case opened")).toBeTruthy();
    expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn’t load the notes/);
  });
});
