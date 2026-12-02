"use client";

import React, { useState } from "react";
import { backend } from "@/lib/backend";
import type { Case } from "@/lib/customer-api";

/**
 * Ask for a response action on an incident. This only RECORDS a proposal: a different
 * member must approve it before anything further happens, and the person who proposes it
 * can never approve it. The action types are the ones the platform has adapters for.
 */

export interface ActionChoice {
  value: string;
  label: string;
  targetType: string;
  targetHint: string;
  /** The action that undoes this one, when there is one. */
  rollback?: string;
  /** What the target must look like, checked before anything is sent. */
  kind: "text" | "ip";
}

export const ACTIONS: ReadonlyArray<ActionChoice> = [
  { value: "ISOLATE_ENDPOINT", label: "Isolate a device from the network", targetType: "HOST", targetHint: "Device name or ID", rollback: "UNISOLATE_ENDPOINT", kind: "text" },
  { value: "QUARANTINE_FILE", label: "Quarantine a file on a device", targetType: "HOST", targetHint: "Device name or ID", kind: "text" },
  { value: "DISABLE_USER_ACCOUNT", label: "Disable a user account", targetType: "USER", targetHint: "User email or ID", rollback: "ENABLE_USER_ACCOUNT", kind: "text" },
  { value: "REVOKE_USER_SESSIONS", label: "Sign a user out everywhere", targetType: "USER", targetHint: "User email or ID", kind: "text" },
  { value: "FORCE_PASSWORD_RESET", label: "Force a password reset", targetType: "USER", targetHint: "User email or ID", kind: "text" },
  { value: "REVOKE_IAM_SESSION", label: "Revoke a cloud identity's sessions", targetType: "IDENTITY", targetHint: "Cloud user or role name", kind: "text" },
  { value: "DEACTIVATE_ACCESS_KEYS", label: "Deactivate a cloud identity's access keys", targetType: "IDENTITY", targetHint: "Cloud user name", kind: "text" },
  { value: "ATTACH_DENY_ALL_POLICY", label: "Block a cloud identity (deny-all policy)", targetType: "IDENTITY", targetHint: "Cloud user or role name", rollback: "DETACH_DENY_ALL_POLICY", kind: "text" },
  { value: "APPLY_WAF_BLOCK", label: "Block an IP address at the firewall", targetType: "IP_ADDRESS", targetHint: "IP address or range, e.g. 203.0.113.7", rollback: "REMOVE_WAF_BLOCK", kind: "ip" },
  { value: "QUARANTINE_IP_CIDR", label: "Quarantine an IP range", targetType: "IP_ADDRESS", targetHint: "IP range, e.g. 203.0.113.0/24", rollback: "RESTORE_IP_ACCESS", kind: "ip" },
];

/** Not a platform action: the person names the action and what it applies to themselves. */
export const CUSTOM_VALUE = "__CUSTOM__";
export const CUSTOM_ACTION: ActionChoice = {
  value: CUSTOM_VALUE,
  label: "Other — enter your own action",
  targetType: "OTHER",
  targetHint: "Value, e.g. jane@example.com or 203.0.113.7",
  kind: "text",
};

/** The action and field a person typed for a custom response. */
export interface CustomEntry {
  name: string;
  field: string;
}

const IPV4 = /^(\d{1,3})(\.\d{1,3}){3}(\/(\d|[12]\d|3[0-2]))?$/;
const IPV6 = /^[0-9a-f:]+(\/\d{1,3})?$/i;
const MIN_REASON = 12;

export function looksLikeIp(value: string): boolean {
  const v = value.trim();
  if (IPV4.test(v)) return v.split("/")[0].split(".").every((o) => Number(o) <= 255);
  return v.includes(":") && IPV6.test(v);
}

const label = (s: string) => s.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase());

/** The first thing wrong with the request, in plain words, or null when it can be sent. */
export function problemWith(
  action: ActionChoice | undefined,
  target: string,
  reason: string,
  custom?: CustomEntry,
): string | null {
  if (!action) return "Choose an action.";
  if (action.value === CUSTOM_VALUE) {
    const name = custom?.name.trim() ?? "";
    const field = custom?.field.trim() ?? "";
    if (!name) return "Name the action you want taken.";
    if (name.length > 128) return "The action name is too long.";
    if (!field) return "Say what the value is (the field, e.g. “Email address”).";
    if (field.length > 128) return "The field name is too long.";
  }
  const t = target.trim();
  if (!t) return `Say what it applies to (${action.targetHint.toLowerCase()}).`;
  if (t.length > 512) return "The target is too long.";
  if (action.kind === "ip" && !looksLikeIp(t)) return "That doesn’t look like an IP address or range.";
  if (reason.trim().length < MIN_REASON) return `Explain why, in at least ${MIN_REASON} characters, so the approver can decide.`;
  return null;
}

const FIELD = "bg-[#0c1829] border border-slate-700/80 rounded-xl px-3 py-1.5 text-xs text-slate-200 w-full";
const BTN =
  "px-3 py-1.5 rounded-xl bg-[#0c1829] hover:bg-[#12243d] border border-slate-700/80 text-xs font-semibold text-slate-100 disabled:opacity-50";
const PRIMARY =
  "px-3 py-1.5 rounded-xl bg-gradient-to-r from-[#dc2626] to-[#b91c1c] text-xs font-semibold text-white disabled:opacity-50";

export default function ProposeActionForm({
  incident,
  onProposed,
}: {
  incident: Case;
  onProposed: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [actionValue, setActionValue] = useState("");
  const [target, setTarget] = useState("");
  const [customName, setCustomName] = useState("");
  const [customField, setCustomField] = useState("");
  const [reason, setReason] = useState("");
  const [risk, setRisk] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isCustom = actionValue === CUSTOM_VALUE;
  const action = isCustom ? CUSTOM_ACTION : ACTIONS.find((a) => a.value === actionValue);
  const closed = incident.status === "CLOSED";

  const reset = () => {
    setOpen(false);
    setActionValue("");
    setTarget("");
    setCustomName("");
    setCustomField("");
    setReason("");
    setRisk("");
    setError(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const problem = problemWith(action, target, reason, { name: customName, field: customField });
    if (problem || !action) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      const actionType = isCustom ? customName.trim() : action.value;
      await backend.post(`/api/v1/cases/${encodeURIComponent(incident.id)}/response-proposals`, {
        targetType: isCustom ? customField.trim() : action.targetType,
        targetId: target.trim(),
        actionType,
        reason: reason.trim(),
        recommendationSource: "HUMAN",
        reversible: Boolean(action.rollback),
        ...(action.rollback ? { rollbackActionType: action.rollback } : {}),
        ...(risk.trim() ? { residualRisk: risk.trim() } : {}),
      });
      onProposed(`Proposed: ${isCustom ? actionType : label(action.value)}. It now needs approval from another member.`);
      reset();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The request failed.");
    } finally {
      setBusy(false);
    }
  };

  if (closed) return null;
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={`${BTN} w-full`}>
        + Propose a response action
      </button>
    );
  }

  return (
    <form onSubmit={submit} aria-label="Propose a response action" className="space-y-2 rounded-xl border border-slate-700/80 bg-[#07101e] p-3 text-xs">
      <select aria-label="Action" value={actionValue} onChange={(e) => setActionValue(e.target.value)} className={FIELD}>
        <option value="">Choose an action…</option>
        {ACTIONS.map((a) => (
          <option key={a.value} value={a.value}>
            {a.label}
          </option>
        ))}
        <option value={CUSTOM_VALUE}>{CUSTOM_ACTION.label}</option>
      </select>
      {isCustom && (
        <>
          <input
            aria-label="Action name"
            placeholder="Action name, e.g. Block account"
            maxLength={128}
            value={customName}
            onChange={(e) => setCustomName(e.target.value)}
            className={FIELD}
          />
          <input
            aria-label="Field"
            placeholder="Field, e.g. Email address, Username, IP address"
            maxLength={128}
            value={customField}
            onChange={(e) => setCustomField(e.target.value)}
            className={FIELD}
          />
        </>
      )}
      {action && (
        <>
          <input
            aria-label={isCustom ? "Value" : "Target"}
            placeholder={action.targetHint}
            maxLength={512}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            className={FIELD}
          />
          <textarea
            aria-label="Why"
            placeholder="Why should this be done? The approver will read this."
            maxLength={4000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className={`${FIELD} min-h-[3.5rem]`}
          />
          <input
            aria-label="Risk if it goes wrong"
            placeholder="Risk if this is wrong (optional)"
            maxLength={4000}
            value={risk}
            onChange={(e) => setRisk(e.target.value)}
            className={FIELD}
          />
          <p className="text-slate-500">
            {isCustom
              ? "A custom action isn’t automated. Approval records it, and your team carries it out by hand."
              : action.rollback
                ? `Can be undone with “${label(action.rollback)}”.`
                : "This can’t be undone automatically."}
          </p>
        </>
      )}
      <p className="text-slate-500">
        This only records a proposal. A different member must approve it (tenant owners can approve their own). At the
        current authority level, approval triggers a simulation, not a live change.
      </p>
      {error && <p role="alert" className="text-red-300">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy || !action} className={PRIMARY}>
          {busy ? "Proposing…" : "Propose action"}
        </button>
        <button type="button" disabled={busy} onClick={reset} className={BTN}>
          Cancel
        </button>
      </div>
    </form>
  );
}
