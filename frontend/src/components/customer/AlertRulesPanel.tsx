"use client";

import React, { useCallback, useEffect, useState } from "react";
import { asList, backend } from "@/lib/backend";

/**
 * Alert rules a workspace administrator defines: "when an event matches these
 * conditions, raise an alert". Rules run on every newly received event. Before
 * saving, "Test against recent events" shows how often a rule would have fired,
 * so a rule that is too noisy or matches nothing is caught before it matters.
 */

export const FIELDS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "event_activity", label: "Activity (e.g. GIT_PUSH)" },
  { value: "resource_id", label: "Resource (e.g. repository)" },
  { value: "resource_type", label: "Resource type" },
  { value: "actor_user_id", label: "Actor (user)" },
  { value: "actor_email", label: "Actor email" },
  { value: "outcome", label: "Outcome (SUCCESS / FAILURE)" },
  { value: "event_class", label: "Event class" },
  { value: "event_category", label: "Event category" },
  { value: "action", label: "Action" },
  { value: "source_ip", label: "Source IP" },
  { value: "destination_ip", label: "Destination IP" },
  { value: "severity", label: "Event severity" },
];

export const OPERATORS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "EQUALS", label: "is" },
  { value: "CONTAINS", label: "contains" },
  { value: "IN", label: "is one of (comma separated)" },
];

/** What each "except when" choice is stored as. A saved NOT_* condition maps back the other way. */
export const NEGATION: Readonly<Record<string, string>> = {
  EQUALS: "NOT_EQUALS",
  CONTAINS: "NOT_CONTAINS",
  IN: "NOT_IN",
};
const UNNEGATED: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(NEGATION).map(([k, v]) => [v, k]));
const OPERATOR_LABELS: Record<string, string> = {
  EQUALS: "is",
  NOT_EQUALS: "is not",
  CONTAINS: "contains",
  NOT_CONTAINS: "does not contain",
  IN: "is one of",
  NOT_IN: "is not one of",
};

export const SEVERITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const;
const MAX_CONDITIONS = 10;

export interface Condition {
  field: string;
  operator: string;
  value: string | string[];
}

export interface AlertRule {
  id: string;
  name: string;
  description: string;
  severity: string;
  enabled: boolean;
  conditions: Condition[];
  threshold: number | null;
  windowMinutes: number | null;
  cooldownMinutes?: number | null;
}

type DraftCondition = { field: string; operator: string; value: string };

export interface Draft {
  name: string;
  severity: string;
  /** Every one of these must match. */
  conditions: DraftCondition[];
  /** An event matching any of these is ignored. Stored with the operator's positive form. */
  exceptions: DraftCondition[];
  useThreshold: boolean;
  threshold: string;
  windowMinutes: string;
  useCooldown: boolean;
  cooldown: string;
}

export const emptyDraft = (): Draft => ({
  name: "",
  severity: "HIGH",
  conditions: [{ field: "event_activity", operator: "EQUALS", value: "" }],
  exceptions: [],
  useThreshold: false,
  threshold: "5",
  windowMinutes: "10",
  useCooldown: false,
  cooldown: "30",
});

const asText = (v: string | string[]) => (Array.isArray(v) ? v.join(", ") : String(v ?? ""));

export function draftFromRule(rule: AlertRule): Draft {
  const include: DraftCondition[] = [];
  const except: DraftCondition[] = [];
  for (const c of rule.conditions) {
    const positive = UNNEGATED[c.operator];
    if (positive) except.push({ field: c.field, operator: positive, value: asText(c.value) });
    else include.push({ field: c.field, operator: c.operator, value: asText(c.value) });
  }
  return {
    name: rule.name,
    severity: rule.severity,
    conditions: include,
    exceptions: except,
    useThreshold: rule.threshold !== null,
    threshold: String(rule.threshold ?? 5),
    windowMinutes: String(rule.windowMinutes ?? 10),
    useCooldown: Boolean(rule.cooldownMinutes),
    cooldown: String(rule.cooldownMinutes ?? 30),
  };
}

/** Starting points for a new rule. They only fill in the form; nothing is saved until it is submitted. */
export const TEMPLATES: ReadonlyArray<{ id: string; label: string; make: () => Partial<Draft> }> = [
  {
    id: "push-repos",
    label: "Pushes to specific repositories",
    make: () => ({
      name: "Push to a watched repository",
      conditions: [
        { field: "event_activity", operator: "EQUALS", value: "GIT_PUSH" },
        { field: "resource_id", operator: "IN", value: "" },
      ],
    }),
  },
  {
    id: "push-not-test",
    label: "Pushes, except test repositories",
    make: () => ({
      name: "Push (not a test repository)",
      conditions: [{ field: "event_activity", operator: "EQUALS", value: "GIT_PUSH" }],
      exceptions: [{ field: "resource_id", operator: "CONTAINS", value: "test" }],
      useCooldown: true,
      cooldown: "30",
    }),
  },
  {
    id: "failed",
    label: "Anything that failed",
    make: () => ({ name: "Failed activity", conditions: [{ field: "outcome", operator: "EQUALS", value: "FAILURE" }] }),
  },
  {
    id: "person",
    label: "Activity by a specific person",
    make: () => ({ name: "Activity by a specific person", conditions: [{ field: "actor_user_id", operator: "EQUALS", value: "" }] }),
  },
];

/** What the person typed, as the API wants it: IN becomes a list, blanks are dropped, exceptions use their NOT_ form. */
export function conditionsForApi(draft: Draft): Condition[] {
  const convert = (c: DraftCondition, negate: boolean): Condition => {
    const operator = negate ? NEGATION[c.operator] : c.operator;
    const list = c.operator === "IN";
    return {
      field: c.field,
      operator,
      value: list ? c.value.split(",").map((v) => v.trim()).filter(Boolean) : c.value.trim(),
    };
  };
  return [...draft.conditions.map((c) => convert(c, false)), ...draft.exceptions.map((c) => convert(c, true))];
}

const isBlank = (c: Condition) => (Array.isArray(c.value) ? c.value.length === 0 : c.value === "");

/** The first thing wrong with a draft, in plain words, or null when it can be saved. */
export function problemWith(draft: Draft, needName = true): string | null {
  if (needName && draft.name.trim().length < 3) return "Give the rule a name (at least 3 characters).";
  if (draft.conditions.length === 0) return "Add at least one condition. A rule with only exceptions would match everything.";
  if (conditionsForApi(draft).some(isBlank)) return "Every condition needs a value.";
  if (draft.useThreshold) {
    const t = Number(draft.threshold);
    const w = Number(draft.windowMinutes);
    if (!Number.isInteger(t) || t < 2 || t > 1000) return "The number of events must be between 2 and 1000.";
    if (!Number.isInteger(w) || w < 1 || w > 1440) return "The time window must be between 1 and 1440 minutes.";
  } else if (draft.useCooldown) {
    const c = Number(draft.cooldown);
    if (!Number.isInteger(c) || c < 1 || c > 1440) return "The quiet period must be between 1 and 1440 minutes.";
  }
  return null;
}

/**
 * `editing` sends explicit nulls for what is switched off, because an edit keeps whatever
 * it does not mention: without them a threshold or cooldown could never be removed.
 */
export function payloadFromDraft(draft: Draft, editing = false) {
  const cooldown = draft.useCooldown && !draft.useThreshold ? Number(draft.cooldown) : undefined;
  return {
    name: draft.name.trim(),
    severity: draft.severity,
    conditions: conditionsForApi(draft),
    ...(draft.useThreshold
      ? { threshold: Number(draft.threshold), windowMinutes: Number(draft.windowMinutes) }
      : editing
        ? { threshold: null, windowMinutes: null }
        : {}),
    ...(cooldown !== undefined ? { cooldownMinutes: cooldown } : editing ? { cooldownMinutes: null } : {}),
  };
}

/** One line a person can read: "Activity is GIT_PUSH, except Resource contains test". */
export function describeRule(
  rule: Pick<AlertRule, "conditions" | "threshold" | "windowMinutes"> & { cooldownMinutes?: number | null },
): string {
  const label = (f: string) => (FIELDS.find((x) => x.value === f)?.label ?? f).replace(/ \(.*\)$/, "");
  const part = (c: Condition) =>
    `${label(c.field)} ${OPERATOR_LABELS[c.operator] ?? c.operator} ${Array.isArray(c.value) ? c.value.join(" / ") : c.value}`;
  const include = rule.conditions.filter((c) => !UNNEGATED[c.operator]).map(part).join(" and ");
  const except = rule.conditions.filter((c) => UNNEGATED[c.operator]).map(part).join(" or ");
  const text = except ? `${include}, except ${except}` : include;
  if (rule.threshold) return `${rule.threshold}+ times in ${rule.windowMinutes} min when ${text}`;
  const quiet = rule.cooldownMinutes ? ` (at most once every ${rule.cooldownMinutes} min)` : "";
  return `Every time ${text}${quiet}`;
}

interface PreviewResult {
  evaluated: number;
  matched: number;
  samples: Array<{ id: string; activity?: string; resource?: string; actor?: string; outcome?: string; at?: string }>;
}

const CARD = "rounded-2xl bg-[#0a1628]/95 border border-slate-800/90 p-5 shadow-xl";
const INPUT =
  "px-3 py-1.5 rounded-xl bg-[#07101e] border border-slate-700 text-xs text-white placeholder:text-slate-500";
const SELECT = "bg-[#0c1829] border border-slate-700/80 rounded-xl px-3 py-1.5 text-xs text-slate-200";
const BTN =
  "px-3.5 py-1.5 rounded-xl bg-[#0c1829] hover:bg-[#12243d] border border-slate-700/80 text-xs font-semibold text-slate-100 disabled:opacity-50";
const PRIMARY =
  "px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-[#dc2626] to-[#b91c1c] text-xs font-semibold text-white disabled:opacity-50";
const SEV_CLASS: Record<string, string> = {
  CRITICAL: "bg-red-500/20 text-red-300",
  HIGH: "bg-orange-500/20 text-orange-300",
  MEDIUM: "bg-amber-500/20 text-amber-200",
  LOW: "bg-sky-500/20 text-sky-300",
};

const messageOf = (e: unknown) => (e instanceof Error ? e.message : "The request failed.");

function RuleForm({
  draft,
  setDraft,
  editing,
  onSaved,
  onCancel,
}: {
  draft: Draft;
  setDraft: (d: Draft) => void;
  editing: AlertRule | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(null);

  const change = (patch: Partial<Draft>) => {
    setPreview(null);
    setDraft({ ...draft, ...patch });
  };
  type Group = "conditions" | "exceptions";
  const setCondition = (group: Group, i: number, patch: Partial<DraftCondition>) =>
    change({ [group]: draft[group].map((c, j) => (j === i ? { ...c, ...patch } : c)) } as Partial<Draft>);
  const removeCondition = (group: Group, i: number) =>
    change({ [group]: draft[group].filter((_, j) => j !== i) } as Partial<Draft>);
  const addCondition = (group: Group) =>
    change({
      [group]: [...draft[group], { field: group === "conditions" ? "outcome" : "resource_id", operator: "EQUALS", value: "" }],
    } as Partial<Draft>);

  /** One editable condition. Conditions and exceptions look the same; only the heading and what they mean differ. */
  const row = (group: Group, c: DraftCondition, i: number) => {
    const name = group === "conditions" ? "Condition" : "Exception";
    return (
      <div key={`${group}-${i}`} className="flex flex-wrap gap-2">
        <select aria-label={`${name} ${i + 1} field`} value={c.field} onChange={(e) => setCondition(group, i, { field: e.target.value })} className={SELECT}>
          {FIELDS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
        <select aria-label={`${name} ${i + 1} operator`} value={c.operator} onChange={(e) => setCondition(group, i, { operator: e.target.value })} className={SELECT}>
          {OPERATORS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <input
          aria-label={`${name} ${i + 1} value`}
          placeholder={c.operator === "IN" ? "alice, bob" : "value"}
          maxLength={c.operator === "IN" ? 2000 : 200}
          value={c.value}
          onChange={(e) => setCondition(group, i, { value: e.target.value })}
          className={`${INPUT} flex-1 min-w-[10rem]`}
        />
        {(group === "exceptions" || draft.conditions.length > 1) && (
          <button type="button" aria-label={`Remove ${name.toLowerCase()} ${i + 1}`} onClick={() => removeCondition(group, i)} className={BTN}>
            ✕
          </button>
        )}
      </div>
    );
  };

  const test = async () => {
    const problem = problemWith(draft, false);
    if (problem) return setError(problem);
    setBusy("test");
    setError(null);
    try {
      // backend.post already unwraps the { data } envelope.
      setPreview(
        await backend.post<PreviewResult>("/api/v1/alert-rules/preview", {
          conditions: conditionsForApi(draft),
        }),
      );
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    const problem = problemWith(draft);
    if (problem) return setError(problem);
    setBusy("save");
    setError(null);
    try {
      if (editing) await backend.patch(`/api/v1/alert-rules/${editing.id}`, payloadFromDraft(draft, true));
      else await backend.post("/api/v1/alert-rules", payloadFromDraft(draft));
      onSaved();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="rounded-xl border border-slate-700/80 bg-[#07101e] p-4 space-y-3 text-xs">
      {!editing && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-slate-400">Start from:</span>
          {TEMPLATES.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setPreview(null);
                setError(null);
                setDraft({ ...emptyDraft(), ...t.make() });
              }}
              className={BTN}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <input
          aria-label="Rule name"
          placeholder="Rule name, e.g. Push to payments repo"
          maxLength={120}
          value={draft.name}
          onChange={(e) => change({ name: e.target.value })}
          className={`${INPUT} flex-1 min-w-[14rem]`}
        />
        <select aria-label="Severity" value={draft.severity} onChange={(e) => change({ severity: e.target.value })} className={SELECT}>
          {SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {s[0] + s.slice(1).toLowerCase()} severity
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-2">
        <div className="text-slate-400">Raise an alert when an event matches all of these:</div>
        {draft.conditions.map((c, i) => row("conditions", c, i))}
        {draft.conditions.length < MAX_CONDITIONS && (
          <button type="button" onClick={() => addCondition("conditions")} className={BTN}>
            + Add condition
          </button>
        )}
        <p className="text-slate-500">Matching ignores upper/lower case.</p>
      </div>

      <div className="space-y-2">
        <div className="text-slate-400">Except when the event matches any of these (it is then ignored):</div>
        {draft.exceptions.map((c, i) => row("exceptions", c, i))}
        {draft.conditions.length + draft.exceptions.length < MAX_CONDITIONS && (
          <button type="button" onClick={() => addCondition("exceptions")} className={BTN}>
            + Add an exception
          </button>
        )}
      </div>

      <label className="flex items-center gap-2 text-slate-300">
        <input type="checkbox" checked={draft.useThreshold} onChange={(e) => change({ useThreshold: e.target.checked })} />
        Only alert when it happens several times
      </label>
      {!draft.useThreshold && (
        <>
          <label className="flex items-center gap-2 text-slate-300">
            <input type="checkbox" checked={draft.useCooldown} onChange={(e) => change({ useCooldown: e.target.checked })} />
            After it fires, don’t alert again for a while
          </label>
          {draft.useCooldown && (
            <div className="flex flex-wrap items-center gap-2 text-slate-300">
              Stay quiet for
              <input aria-label="Quiet period in minutes" inputMode="numeric" value={draft.cooldown} onChange={(e) => change({ cooldown: e.target.value })} className={`${INPUT} w-20`} />
              minutes after each alert, so one busy source doesn’t create an incident per event
            </div>
          )}
        </>
      )}
      {draft.useThreshold && (
        <div className="flex flex-wrap items-center gap-2 text-slate-300">
          Alert after
          <input aria-label="Number of events" inputMode="numeric" value={draft.threshold} onChange={(e) => change({ threshold: e.target.value })} className={`${INPUT} w-20`} />
          matching events within
          <input aria-label="Window in minutes" inputMode="numeric" value={draft.windowMinutes} onChange={(e) => change({ windowMinutes: e.target.value })} className={`${INPUT} w-20`} />
          minutes (then stays quiet for the rest of that window)
        </div>
      )}

      {preview && (
        <div role="status" className="rounded-lg border border-slate-700 bg-[#0c1829] p-3 space-y-1">
          <div className="text-slate-100 font-semibold">
            {preview.evaluated === 0
              ? "No events have been received yet, so there is nothing to test against."
              : `Would have matched ${preview.matched} of your last ${preview.evaluated} events.`}
          </div>
          {preview.evaluated > 0 && preview.matched === 0 && (
            <div className="text-amber-300">Nothing matched. Check the spelling of the values.</div>
          )}
          {preview.samples.map((s) => (
            <div key={s.id} className="text-slate-400 font-mono">
              {[s.activity, s.resource, s.actor, s.outcome].filter(Boolean).join(" · ")}
            </div>
          ))}
        </div>
      )}
      {error && <p role="alert" className="text-red-300">{error}</p>}

      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy !== null} onClick={test} className={BTN}>
          {busy === "test" ? "Testing…" : "Test against recent events"}
        </button>
        <button type="button" disabled={busy !== null} onClick={save} className={PRIMARY}>
          {busy === "save" ? "Saving…" : editing ? "Save changes" : "Create rule"}
        </button>
        <button type="button" disabled={busy !== null} onClick={onCancel} className={BTN}>
          Cancel
        </button>
      </div>
    </div>
  );
}


interface HistoryResult {
  evaluated: number;
  matched: number;
  alertsRaised: number;
  alreadyAlerted: number;
  notAlerted: number;
  newest: string | null;
  oldest: string | null;
  samples: PreviewResult["samples"];
}

export const HISTORY_LIMITS = [100, 500, 1000] as const;
export const HISTORY_RANGES: ReadonlyArray<{ label: string; hours: number | undefined }> = [
  { label: "any time", hours: undefined },
  { label: "the last 24 hours", hours: 24 },
  { label: "the last 7 days", hours: 168 },
  { label: "the last 30 days", hours: 720 },
];

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "");

/**
 * Run one rule over events that were received before it existed (or while it was off).
 * "Check" only reports; nothing is created. Alerts are raised only by the second,
 * explicit step, for at most the 25 newest matches, and never twice for the same event.
 */
function RunOnPastEvents({ rule, onClose }: { rule: AlertRule; onClose: () => void }) {
  const [limit, setLimit] = useState<number>(500);
  const [range, setRange] = useState(0);
  const [busy, setBusy] = useState<"check" | "raise" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<HistoryResult | null>(null);
  const [raised, setRaised] = useState(false);

  const run = async (raiseAlerts: boolean) => {
    setBusy(raiseAlerts ? "raise" : "check");
    setError(null);
    try {
      const r = await backend.post<HistoryResult>(`/api/v1/alert-rules/${rule.id}/run-history`, {
        limit,
        ...(HISTORY_RANGES[range].hours ? { sinceHours: HISTORY_RANGES[range].hours } : {}),
        raiseAlerts,
      });
      setResult(r);
      setRaised(raiseAlerts);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(null);
    }
  };

  const edited = (fn: () => void) => {
    setResult(null);
    setRaised(false);
    fn();
  };

  return (
    <div className="w-full rounded-xl border border-slate-700/80 bg-[#07101e] p-3 space-y-3 text-xs">
      <div className="flex flex-wrap items-center gap-2 text-slate-300">
        Check the last
        <select aria-label="How many past events" value={limit} onChange={(e) => edited(() => setLimit(Number(e.target.value)))} className={SELECT}>
          {HISTORY_LIMITS.map((n) => (
            <option key={n} value={n}>
              {n} events
            </option>
          ))}
        </select>
        received in
        <select aria-label="Time range" value={range} onChange={(e) => edited(() => setRange(Number(e.target.value)))} className={SELECT}>
          {HISTORY_RANGES.map((r, i) => (
            <option key={r.label} value={i}>
              {r.label}
            </option>
          ))}
        </select>
      </div>

      {result && (
        <div role="status" className="rounded-lg border border-slate-700 bg-[#0c1829] p-3 space-y-1">
          <div className="text-slate-100 font-semibold">
            {result.evaluated === 0
              ? "No events were found in that range."
              : `${result.matched} of ${result.evaluated} past events match this rule.`}
          </div>
          {result.evaluated > 0 && (
            <div className="text-slate-400">
              Events from {day(result.oldest)} to {day(result.newest)}.
            </div>
          )}
          {raised && (
            <div className="text-emerald-300">
              {result.alertsRaised} new alert{result.alertsRaised === 1 ? "" : "s"} raised
              {result.alreadyAlerted > 0 && `, ${result.alreadyAlerted} already had one`}
              {result.notAlerted > 0 && `, ${result.notAlerted} older match${result.notAlerted === 1 ? "" : "es"} left out (25 alerts at most per run)`}.
            </div>
          )}
          {result.samples.map((x) => (
            <div key={x.id} className="text-slate-400 font-mono">
              {[x.activity, x.resource, x.actor, x.outcome].filter(Boolean).join(" · ")}
            </div>
          ))}
        </div>
      )}
      {error && <p role="alert" className="text-red-300">{error}</p>}

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy !== null} onClick={() => run(false)} className={BTN}>
          {busy === "check" ? "Checking…" : "Check (changes nothing)"}
        </button>
        {result && result.matched > 0 && !raised && (
          <button type="button" disabled={busy !== null} onClick={() => run(true)} className={PRIMARY}>
            {busy === "raise" ? "Raising…" : `Raise alerts for ${Math.min(result.matched, 25)} of these`}
          </button>
        )}
        <button type="button" disabled={busy !== null} onClick={onClose} className={BTN}>
          Close
        </button>
      </div>
      <p className="text-slate-500">
        Alerts are raised for the newest matches only (25 at most), and never twice for the same event. Rules that
        count events over time can’t be run on past events yet.
      </p>
    </div>
  );
}

export default function AlertRulesPanel() {
  const [rules, setRules] = useState<AlertRule[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<{ draft: Draft; editing: AlertRule | null } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [historyFor, setHistoryFor] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      // backend.get already unwraps the { data } envelope; asList copes with either shape.
      setRules(asList<AlertRule>(await backend.get("/api/v1/alert-rules")));
      setLoadError(null);
    } catch (e) {
      setLoadError(messageOf(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (rule: AlertRule) => {
    setBusyId(rule.id);
    setNotice(null);
    try {
      await backend.post(`/api/v1/alert-rules/${rule.id}/enabled`, { enabled: !rule.enabled });
      await load();
    } catch (e) {
      setNotice(messageOf(e));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className={`${CARD} space-y-3`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-white">My alert rules</h2>
          <p className="text-xs text-slate-400">
            Alerts you define yourself. Each rule is checked against every new event your connectors send.
          </p>
        </div>
        {!form && (
          <button type="button" onClick={() => setForm({ draft: emptyDraft(), editing: null })} className={PRIMARY}>
            + New alert rule
          </button>
        )}
      </div>

      {form && (
        <RuleForm
          draft={form.draft}
          setDraft={(draft) => setForm({ ...form, draft })}
          editing={form.editing}
          onCancel={() => setForm(null)}
          onSaved={() => {
            setForm(null);
            setNotice(form.editing ? "Rule updated." : "Rule created. It applies to events received from now on.");
            void load();
          }}
        />
      )}

      {notice && <p role="status" className="text-xs text-emerald-300">{notice}</p>}
      {loadError && <p role="alert" className="text-xs text-red-300">Could not load your alert rules: {loadError}</p>}
      {!loadError && rules === null && <p className="text-xs text-slate-400">Loading…</p>}
      {rules && rules.length === 0 && !form && (
        <p className="text-xs text-slate-400">
          You have not created any alert rules yet. Try one such as “Activity is GIT_PUSH and Resource is your-org/your-repo”.
        </p>
      )}

      <ul className="space-y-2">
        {(rules ?? []).map((rule) => (
          <li key={rule.id} className="rounded-xl border border-slate-800 bg-[#0d1c33]/90 p-3 flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-white">{rule.name}</span>
                <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${SEV_CLASS[rule.severity] ?? ""}`}>{rule.severity}</span>
                {!rule.enabled && <span className="text-[11px] text-slate-400">Off</span>}
              </div>
              <div className="text-xs text-slate-400 break-words">{describeRule(rule)}</div>
            </div>
            <div className="flex gap-2">
              <button type="button" className={BTN} onClick={() => setForm({ draft: draftFromRule(rule), editing: rule })}>
                Edit
              </button>
              <button type="button" disabled={busyId === rule.id} className={BTN} onClick={() => toggle(rule)}>
                {rule.enabled ? "Turn off" : "Turn on"}
              </button>
              {rule.threshold === null && (
                <button type="button" className={BTN} onClick={() => setHistoryFor(historyFor === rule.id ? null : rule.id)}>
                  Run on past events
                </button>
              )}
            </div>
            {historyFor === rule.id && <RunOnPastEvents rule={rule} onClose={() => setHistoryFor(null)} />}
          </li>
        ))}
      </ul>
    </div>
  );
}
