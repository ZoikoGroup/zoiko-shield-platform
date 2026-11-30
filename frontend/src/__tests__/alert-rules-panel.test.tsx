import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
vi.mock("@/lib/backend", () => ({
  asList: (v: unknown) => (Array.isArray(v) ? v : []),
  backend: {
    get: (...a: unknown[]) => get(...a),
    post: (...a: unknown[]) => post(...a),
    patch: (...a: unknown[]) => patch(...a),
  },
}));

import AlertRulesPanel, {
  TEMPLATES,
  conditionsForApi,
  describeRule,
  draftFromRule,
  emptyDraft,
  payloadFromDraft,
  problemWith,
} from "@/components/customer/AlertRulesPanel";

const rule = (over: object = {}) => ({
  id: "r1",
  name: "Push to payments",
  description: "",
  severity: "HIGH",
  enabled: true,
  conditions: [{ field: "resource_id", operator: "EQUALS", value: "acme/payments" }],
  threshold: null,
  windowMinutes: null,
  ...over,
});

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  patch.mockReset();
});

describe("draft helpers", () => {
  const draft = (over: object = {}) => ({
    ...emptyDraft(),
    name: "My rule",
    conditions: [{ field: "outcome", operator: "EQUALS", value: " FAILURE " }],
    ...over,
  });

  it("turns IN values into a trimmed list and trims the rest", () => {
    expect(conditionsForApi(draft({ conditions: [{ field: "actor_user_id", operator: "IN", value: " alice, ,bob " }] }))).toEqual([
      { field: "actor_user_id", operator: "IN", value: ["alice", "bob"] },
    ]);
    expect(conditionsForApi(draft())[0].value).toBe("FAILURE");
  });

  it("explains what is wrong before anything is sent", () => {
    expect(problemWith(draft({ name: "ab" }))).toMatch(/name/);
    expect(problemWith(draft({ name: "ab" }), false)).toBeNull();
    expect(problemWith(draft({ conditions: [] }))).toMatch(/at least one condition/);
    expect(problemWith(draft({ conditions: [{ field: "outcome", operator: "EQUALS", value: "  " }] }))).toMatch(/value/);
    expect(problemWith(draft({ conditions: [{ field: "outcome", operator: "IN", value: " , " }] }))).toMatch(/value/);
    expect(problemWith(draft({ useThreshold: true, threshold: "1" }))).toMatch(/between 2 and 1000/);
    expect(problemWith(draft({ useThreshold: true, threshold: "3", windowMinutes: "0" }))).toMatch(/between 1 and 1440/);
    expect(problemWith(draft({ useThreshold: true, threshold: "3.5" }))).toMatch(/between 2 and 1000/);
    expect(problemWith(draft())).toBeNull();
  });

  it("sends the threshold only when it is switched on", () => {
    expect(payloadFromDraft(draft())).toEqual({
      name: "My rule",
      severity: "HIGH",
      conditions: [{ field: "outcome", operator: "EQUALS", value: "FAILURE" }],
    });
    expect(payloadFromDraft(draft({ useThreshold: true, threshold: "5", windowMinutes: "10" }))).toMatchObject({
      threshold: 5,
      windowMinutes: 10,
    });
  });

  it("round-trips a saved rule back into the form", () => {
    const d = draftFromRule(rule({ conditions: [{ field: "outcome", operator: "IN", value: ["a", "b"] }], threshold: 4, windowMinutes: 30 }) as any);
    expect(d).toMatchObject({ useThreshold: true, threshold: "4", windowMinutes: "30" });
    expect(d.conditions[0].value).toBe("a, b");
  });

  it("describes a rule in words", () => {
    expect(describeRule(rule() as any)).toBe("Every time Resource is acme/payments");
    expect(describeRule(rule({ threshold: 5, windowMinutes: 10 }) as any)).toMatch(/^5\+ times in 10 min when/);
  });
});

describe("AlertRulesPanel", () => {
  it("lists the workspace's rules with severity and plain-words conditions", async () => {
    get.mockResolvedValue([rule(), rule({ id: "r2", name: "Quiet one", enabled: false })]);
    render(<AlertRulesPanel />);
    expect(await screen.findByText("Push to payments")).toBeTruthy();
    expect(screen.getByText("Quiet one")).toBeTruthy();
    expect(screen.getAllByText("Every time Resource is acme/payments")).toHaveLength(2);
    expect(screen.getByText("Off")).toBeTruthy();
    expect(get).toHaveBeenCalledWith("/api/v1/alert-rules");
  });

  it("invites the first rule when there are none", async () => {
    get.mockResolvedValue([]);
    render(<AlertRulesPanel />);
    expect(await screen.findByText(/have not created any alert rules/)).toBeTruthy();
  });

  it("says so, rather than showing an empty list, when loading fails", async () => {
    get.mockRejectedValue(new Error("boom"));
    render(<AlertRulesPanel />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/Could not load.*boom/);
  });

  it("turns a rule off", async () => {
    get.mockResolvedValue([rule()]);
    post.mockResolvedValue({});
    render(<AlertRulesPanel />);
    fireEvent.click(await screen.findByText("Turn off"));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/alert-rules/r1/enabled", { enabled: false }));
  });

  it("creates a rule, after checking it, and reloads the list", async () => {
    get.mockResolvedValue([]);
    post.mockResolvedValue({});
    render(<AlertRulesPanel />);
    fireEvent.click(await screen.findByText("+ New alert rule"));

    fireEvent.click(screen.getByText("Create rule"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/name/);
    expect(post).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Rule name"), { target: { value: "Failed logins" } });
    fireEvent.change(screen.getByLabelText("Condition 1 value"), { target: { value: "GIT_PUSH" } });
    fireEvent.click(screen.getByText("Create rule"));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/alert-rules", {
        name: "Failed logins",
        severity: "HIGH",
        conditions: [{ field: "event_activity", operator: "EQUALS", value: "GIT_PUSH" }],
      }),
    );
    expect(await screen.findByText(/Rule created/)).toBeTruthy();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("shows what the server refused", async () => {
    get.mockResolvedValue([]);
    post.mockRejectedValue(new Error("A tenant can have at most 100 rules."));
    render(<AlertRulesPanel />);
    fireEvent.click(await screen.findByText("+ New alert rule"));
    fireEvent.change(screen.getByLabelText("Rule name"), { target: { value: "Another" } });
    fireEvent.change(screen.getByLabelText("Condition 1 value"), { target: { value: "x" } });
    fireEvent.click(screen.getByText("Create rule"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/at most 100 rules/);
  });

  it("tests a rule against recent events without saving it", async () => {
    get.mockResolvedValue([]);
    post.mockResolvedValue({
      evaluated: 50,
      matched: 3,
      samples: [{ id: "e1", activity: "GIT_PUSH", resource: "acme/payments", actor: "alice", outcome: "SUCCESS" }],
    });
    render(<AlertRulesPanel />);
    fireEvent.click(await screen.findByText("+ New alert rule"));
    fireEvent.change(screen.getByLabelText("Condition 1 value"), { target: { value: "GIT_PUSH" } });
    fireEvent.click(screen.getByText("Test against recent events"));

    expect((await screen.findByRole("status")).textContent).toMatch(/Would have matched 3 of your last 50 events/);
    expect(screen.getByText("GIT_PUSH · acme/payments · alice · SUCCESS")).toBeTruthy();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toBe("/api/v1/alert-rules/preview");

    // Editing the rule invalidates the result it showed.
    fireEvent.change(screen.getByLabelText("Condition 1 value"), { target: { value: "other" } });
    expect(screen.queryByText(/Would have matched/)).toBeNull();
  });

  it("is honest when nothing matches or nothing has arrived yet", async () => {
    get.mockResolvedValue([]);
    post.mockResolvedValueOnce({ evaluated: 20, matched: 0, samples: [] });
    render(<AlertRulesPanel />);
    fireEvent.click(await screen.findByText("+ New alert rule"));
    fireEvent.change(screen.getByLabelText("Condition 1 value"), { target: { value: "x" } });
    fireEvent.click(screen.getByText("Test against recent events"));
    expect(await screen.findByText(/Nothing matched/)).toBeTruthy();

    post.mockResolvedValueOnce({ evaluated: 0, matched: 0, samples: [] });
    fireEvent.click(screen.getByText("Test against recent events"));
    expect(await screen.findByText(/nothing to test against/)).toBeTruthy();
  });

  it("edits an existing rule in place", async () => {
    get.mockResolvedValue([rule()]);
    patch.mockResolvedValue({});
    render(<AlertRulesPanel />);
    fireEvent.click(await screen.findByText("Edit"));
    fireEvent.change(screen.getByLabelText("Rule name"), { target: { value: "Renamed rule" } });
    fireEvent.click(screen.getByText("Save changes"));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(
        "/api/v1/alert-rules/r1",
        expect.objectContaining({ name: "Renamed rule", conditions: [{ field: "resource_id", operator: "EQUALS", value: "acme/payments" }] }),
      ),
    );
  });
});

describe("AlertRulesPanel: run on past events", () => {
  const found = (over: object = {}) => ({
    evaluated: 500,
    matched: 4,
    alertsRaised: 0,
    alreadyAlerted: 0,
    notAlerted: 0,
    newest: "2026-11-28T10:00:00Z",
    oldest: "2026-11-20T10:00:00Z",
    samples: [{ id: "e1", activity: "GIT_PUSH", resource: "acme/payments", actor: "alice", outcome: "SUCCESS" }],
    ...over,
  });

  it("a plain check only reports: it never asks for alerts to be raised", async () => {
    get.mockResolvedValue([rule()]);
    post.mockResolvedValue(found());
    render(<AlertRulesPanel />);
    fireEvent.click(await screen.findByText("Run on past events"));
    fireEvent.click(screen.getByText("Check (changes nothing)"));

    expect((await screen.findByRole("status")).textContent).toMatch(/4 of 500 past events match this rule/);
    expect(post).toHaveBeenCalledWith("/api/v1/alert-rules/r1/run-history", { limit: 500, raiseAlerts: false });
    expect(screen.getByText("GIT_PUSH · acme/payments · alice · SUCCESS")).toBeTruthy();
  });

  it("passes the chosen size and time range", async () => {
    get.mockResolvedValue([rule()]);
    post.mockResolvedValue(found());
    render(<AlertRulesPanel />);
    fireEvent.click(await screen.findByText("Run on past events"));
    fireEvent.change(screen.getByLabelText("How many past events"), { target: { value: "1000" } });
    fireEvent.change(screen.getByLabelText("Time range"), { target: { value: "2" } });
    fireEvent.click(screen.getByText("Check (changes nothing)"));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/alert-rules/r1/run-history", { limit: 1000, sinceHours: 168, raiseAlerts: false }),
    );
  });

  it("raises alerts only through a second, explicit step, and says what happened", async () => {
    get.mockResolvedValue([rule()]);
    post.mockResolvedValueOnce(found()).mockResolvedValueOnce(found({ alertsRaised: 3, alreadyAlerted: 1 }));
    render(<AlertRulesPanel />);
    fireEvent.click(await screen.findByText("Run on past events"));
    fireEvent.click(screen.getByText("Check (changes nothing)"));
    fireEvent.click(await screen.findByText("Raise alerts for 4 of these"));

    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(post.mock.calls[1][1]).toMatchObject({ raiseAlerts: true });
    expect((await screen.findByText(/3 new alerts raised, 1 already had one/)).textContent).toBeTruthy();
    expect(screen.queryByText(/Raise alerts for/)).toBeNull();
  });

  it("is upfront about the 25-alert cap", async () => {
    get.mockResolvedValue([rule()]);
    post.mockResolvedValueOnce(found({ matched: 60 })).mockResolvedValueOnce(found({ matched: 60, alertsRaised: 25, notAlerted: 35 }));
    render(<AlertRulesPanel />);
    fireEvent.click(await screen.findByText("Run on past events"));
    fireEvent.click(screen.getByText("Check (changes nothing)"));
    fireEvent.click(await screen.findByText("Raise alerts for 25 of these"));
    expect(await screen.findByText(/35 older matches left out/)).toBeTruthy();
  });

  it("changing the settings discards a result that no longer applies", async () => {
    get.mockResolvedValue([rule()]);
    post.mockResolvedValue(found());
    render(<AlertRulesPanel />);
    fireEvent.click(await screen.findByText("Run on past events"));
    fireEvent.click(screen.getByText("Check (changes nothing)"));
    await screen.findByRole("status");
    fireEvent.change(screen.getByLabelText("How many past events"), { target: { value: "100" } });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/Raise alerts for/)).toBeNull();
  });

  it("shows the server's reason, and is honest about an empty history", async () => {
    get.mockResolvedValue([rule()]);
    post.mockRejectedValueOnce(new Error("Only single-event rules can be run on past events."));
    render(<AlertRulesPanel />);
    fireEvent.click(await screen.findByText("Run on past events"));
    fireEvent.click(screen.getByText("Check (changes nothing)"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/single-event/);

    post.mockResolvedValueOnce(found({ evaluated: 0, matched: 0, samples: [], newest: null, oldest: null }));
    fireEvent.click(screen.getByText("Check (changes nothing)"));
    expect(await screen.findByText(/No events were found in that range/)).toBeTruthy();
  });

  it("offers no history run for a rule that counts events over time", async () => {
    get.mockResolvedValue([rule({ threshold: 5, windowMinutes: 10 })]);
    render(<AlertRulesPanel />);
    await screen.findByText("Push to payments");
    expect(screen.queryByText("Run on past events")).toBeNull();
  });
});

describe("exclusions, cooldown and templates", () => {
  const base = () => ({ ...emptyDraft(), name: "My rule", conditions: [{ field: "event_activity", operator: "EQUALS", value: "GIT_PUSH" }] });

  it("sends an exception with its NOT_ operator, and a list as a list", () => {
    const d = { ...base(), exceptions: [
      { field: "resource_id", operator: "CONTAINS", value: " test " },
      { field: "actor_user_id", operator: "IN", value: "bot, ci ," },
      { field: "outcome", operator: "EQUALS", value: "FAILURE" },
    ] };
    expect(conditionsForApi(d)).toEqual([
      { field: "event_activity", operator: "EQUALS", value: "GIT_PUSH" },
      { field: "resource_id", operator: "NOT_CONTAINS", value: "test" },
      { field: "actor_user_id", operator: "NOT_IN", value: ["bot", "ci"] },
      { field: "outcome", operator: "NOT_EQUALS", value: "FAILURE" },
    ]);
  });

  it("puts a saved NOT_ condition back under 'except' when the rule is edited", () => {
    const d = draftFromRule(
      rule({
        conditions: [
          { field: "event_activity", operator: "EQUALS", value: "GIT_PUSH" },
          { field: "resource_id", operator: "NOT_IN", value: ["a/b", "c/d"] },
        ],
        cooldownMinutes: 45,
      }) as any,
    );
    expect(d.conditions).toEqual([{ field: "event_activity", operator: "EQUALS", value: "GIT_PUSH" }]);
    expect(d.exceptions).toEqual([{ field: "resource_id", operator: "IN", value: "a/b, c/d" }]);
    expect(d).toMatchObject({ useCooldown: true, cooldown: "45", useThreshold: false });
    expect(conditionsForApi(d)).toEqual(rule({ conditions: [
      { field: "event_activity", operator: "EQUALS", value: "GIT_PUSH" },
      { field: "resource_id", operator: "NOT_IN", value: ["a/b", "c/d"] },
    ] }).conditions);
  });

  it("a rule made only of exceptions is refused: it would match everything", () => {
    expect(problemWith({ ...base(), conditions: [], exceptions: [{ field: "resource_id", operator: "EQUALS", value: "x" }] })).toMatch(/only exceptions/);
    expect(problemWith({ ...base(), exceptions: [{ field: "resource_id", operator: "EQUALS", value: " " }] })).toMatch(/needs a value/);
  });

  it("checks the quiet period, and ignores it when a threshold is on", () => {
    expect(problemWith({ ...base(), useCooldown: true, cooldown: "0" })).toMatch(/between 1 and 1440/);
    expect(problemWith({ ...base(), useCooldown: true, cooldown: "1441" })).toMatch(/between 1 and 1440/);
    expect(problemWith({ ...base(), useCooldown: true, cooldown: "abc" })).toMatch(/between 1 and 1440/);
    expect(problemWith({ ...base(), useCooldown: true, cooldown: "30" })).toBeNull();
    expect(problemWith({ ...base(), useThreshold: true, useCooldown: true, cooldown: "abc" })).toBeNull();
  });

  it("includes the cooldown on a new rule, and never sends it alongside a threshold", () => {
    expect(payloadFromDraft({ ...base(), useCooldown: true, cooldown: "30" })).toMatchObject({ cooldownMinutes: 30 });
    const both = payloadFromDraft({ ...base(), useThreshold: true, threshold: "5", windowMinutes: "10", useCooldown: true });
    expect(both).toMatchObject({ threshold: 5, windowMinutes: 10 });
    expect(both).not.toHaveProperty("cooldownMinutes");
  });

  it("an EDIT sends explicit nulls for what was switched off, so a threshold or cooldown can be removed", () => {
    const off = payloadFromDraft(base(), true);
    expect(off).toMatchObject({ threshold: null, windowMinutes: null, cooldownMinutes: null });
    // creating sends none of that
    const created = payloadFromDraft(base(), false);
    expect(created).not.toHaveProperty("threshold");
    expect(created).not.toHaveProperty("cooldownMinutes");
    // switching a cooldown on while editing sends the number, not null
    expect(payloadFromDraft({ ...base(), useCooldown: true, cooldown: "15" }, true)).toMatchObject({ cooldownMinutes: 15, threshold: null });
  });

  it("describes exceptions and the quiet period in words", () => {
    expect(
      describeRule({
        conditions: [
          { field: "event_activity", operator: "EQUALS", value: "GIT_PUSH" },
          { field: "resource_id", operator: "NOT_CONTAINS", value: "test" },
        ],
        threshold: null,
        windowMinutes: null,
        cooldownMinutes: 30,
      }),
    ).toBe("Every time Activity is GIT_PUSH, except Resource does not contain test (at most once every 30 min)");
  });

  it("every template produces a draft that is valid once its blanks are filled in", () => {
    for (const tpl of TEMPLATES) {
      const d = { ...emptyDraft(), ...tpl.make() };
      expect(d.name.length).toBeGreaterThan(2);
      const filled = { ...d, conditions: d.conditions.map((c) => ({ ...c, value: c.value || "x" })) };
      expect(problemWith(filled), tpl.id).toBeNull();
    }
  });

  it("'Pushes, except test repositories' fills in the whole form", async () => {
    get.mockResolvedValue([]);
    render(<AlertRulesPanel />);
    fireEvent.click(await screen.findByText("+ New alert rule"));
    fireEvent.click(screen.getByText("Pushes, except test repositories"));
    expect((screen.getByLabelText("Rule name") as HTMLInputElement).value).toBe("Push (not a test repository)");
    expect((screen.getByLabelText("Condition 1 value") as HTMLInputElement).value).toBe("GIT_PUSH");
    expect((screen.getByLabelText("Exception 1 value") as HTMLInputElement).value).toBe("test");
    expect((screen.getByLabelText("Quiet period in minutes") as HTMLInputElement).value).toBe("30");
  });

  it("creates a rule with an exception and a cooldown from the form", async () => {
    get.mockResolvedValue([]);
    post.mockResolvedValue({});
    render(<AlertRulesPanel />);
    fireEvent.click(await screen.findByText("+ New alert rule"));
    fireEvent.change(screen.getByLabelText("Rule name"), { target: { value: "Real pushes" } });
    fireEvent.change(screen.getByLabelText("Condition 1 value"), { target: { value: "GIT_PUSH" } });
    fireEvent.click(screen.getByText("+ Add an exception"));
    fireEvent.change(screen.getByLabelText("Exception 1 operator"), { target: { value: "CONTAINS" } });
    fireEvent.change(screen.getByLabelText("Exception 1 value"), { target: { value: "test" } });
    fireEvent.click(screen.getByLabelText(/don’t alert again for a while/));
    fireEvent.click(screen.getByText("Create rule"));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/alert-rules", {
        name: "Real pushes",
        severity: "HIGH",
        conditions: [
          { field: "event_activity", operator: "EQUALS", value: "GIT_PUSH" },
          { field: "resource_id", operator: "NOT_CONTAINS", value: "test" },
        ],
        cooldownMinutes: 30,
      }),
    );
  });

  it("removing a threshold while editing really sends the null", async () => {
    get.mockResolvedValue([rule({ threshold: 5, windowMinutes: 10 })]);
    patch.mockResolvedValue({});
    render(<AlertRulesPanel />);
    fireEvent.click(await screen.findByText("Edit"));
    fireEvent.click(screen.getByLabelText("Only alert when it happens several times"));
    fireEvent.click(screen.getByText("Save changes"));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("/api/v1/alert-rules/r1", expect.objectContaining({ threshold: null, windowMinutes: null, cooldownMinutes: null })),
    );
  });

  it("hides the quiet-period control while a threshold is on, and offers no templates when editing", async () => {
    get.mockResolvedValue([rule()]);
    render(<AlertRulesPanel />);
    fireEvent.click(await screen.findByText("Edit"));
    expect(screen.queryByText("Start from:")).toBeNull();
    expect(screen.getByLabelText(/don’t alert again for a while/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Only alert when it happens several times"));
    expect(screen.queryByLabelText(/don’t alert again for a while/)).toBeNull();
  });
});

