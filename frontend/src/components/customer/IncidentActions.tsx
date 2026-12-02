"use client";

import React, { useCallback, useEffect, useState } from "react";
import { asList, backend } from "@/lib/backend";
import { customerApi, type Case, type SessionContext } from "@/lib/customer-api";
import type { TenantMember } from "@/lib/types";
import { holdsTenantOwnerRole } from "./useIsTenantOwner";

/**
 * What a person can do with an incident: give it an owner, move it along, answer a
 * second-person review, and keep notes. The server decides what is allowed (including
 * the rule that closing a High or Critical incident needs another member's approval);
 * this panel only offers the sensible next steps and shows the server's reason when it
 * refuses.
 */

/** The next steps the server accepts from each state (server-enforced; mirrored for the menu). */
export const NEXT_STATES: Record<string, string[]> = {
  NEW: ["TRIAGED", "CLOSED"],
  TRIAGED: ["INVESTIGATING", "CLOSED"],
  INVESTIGATING: ["CONTAINMENT_PENDING", "RESOLVED", "CLOSED"],
  CONTAINMENT_PENDING: ["CONTAINED", "CLOSED"],
  CONTAINED: ["REMEDIATING", "CLOSED"],
  REMEDIATING: ["MONITORING", "CLOSED"],
  MONITORING: ["RESOLVED", "CLOSED"],
  RESOLVED: ["CLOSED"],
  CLOSED: [],
};

export const DISPOSITIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "", label: "No reason category" },
  { value: "FALSE_POSITIVE", label: "False positive (not a real problem)" },
  { value: "DUPLICATE", label: "Duplicate of another incident" },
  { value: "ACCEPTED_RISK", label: "Accepted risk" },
  { value: "CUSTOMER_ACTION_REQUIRED", label: "Customer action required" },
  { value: "THIRD_PARTY_DEPENDENCY", label: "Waiting on a third party" },
];

interface Note {
  id: string;
  author_id: string;
  content: string;
  created_at: string;
}

interface Review {
  id: string;
  review_type: string;
  trigger: string;
  requested_by: string;
  status: string;
  comments: string | null;
}

const label = (s: string) => s.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase());
const short = (id: string) => id.slice(0, 8);
const messageOf = (e: unknown) => (e instanceof Error ? e.message : "The request failed.");

const BTN =
  "px-3 py-1.5 rounded-xl bg-[#0c1829] hover:bg-[#12243d] border border-slate-700/80 text-xs font-semibold text-slate-100 disabled:opacity-50";
const PRIMARY =
  "px-3 py-1.5 rounded-xl bg-gradient-to-r from-[#dc2626] to-[#b91c1c] text-xs font-semibold text-white disabled:opacity-50";
const FIELD = "bg-[#0c1829] border border-slate-700/80 rounded-xl px-3 py-1.5 text-xs text-slate-200 w-full";

/** How a member is shown: their id is all the server returns, so call out the signed-in user. */
export function memberLabel(m: TenantMember, me: SessionContext | null): string {
  const roles = m.roles?.map((r) => r.name).join(", ");
  const who = me && m.principalId === me.id ? "You" : `Member ${short(m.principalId)}`;
  return roles ? `${who} (${roles})` : who;
}

export default function IncidentActions({
  incident,
  onChanged,
}: {
  incident: Case;
  onChanged: (message: string) => void;
}) {
  const [me, setMe] = useState<SessionContext | null>(null);
  const [members, setMembers] = useState<TenantMember[]>([]);
  const [membersLoaded, setMembersLoaded] = useState(false);
  const [notes, setNotes] = useState<Note[]>([]);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [owner, setOwner] = useState("");
  const [toState, setToState] = useState("");
  const [reason, setReason] = useState("");
  const [disposition, setDisposition] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const base = `/api/v1/cases/${encodeURIComponent(incident.id)}`;

  const load = useCallback(async () => {
    try {
      const session = await customerApi.session();
      setMe(session);
      const [m, n, r] = await Promise.all([
        backend.get(`/api/v1/tenants/${encodeURIComponent(session.tenantId)}/members`),
        backend.get(`${base}/notes`),
        backend.get(`${base}/quality-reviews`),
      ]);
      setMembers(asList<TenantMember>(m).filter((x) => x.status === "ACTIVE"));
      setMembersLoaded(true);
      setNotes(asList<Note>(n));
      setReviews(asList<Review>(r));
      setLoadError(null);
    } catch (e) {
      setLoadError(messageOf(e));
    }
  }, [base]);

  // A different incident must never inherit the previous one's half-typed form.
  useEffect(() => {
    setOwner("");
    setToState("");
    setReason("");
    setDisposition("");
    setNote("");
    setError(null);
    setNotice(null);
    void load();
  }, [incident.id, load]);

  const act = async (name: string, run: () => Promise<unknown>, done: string, after?: () => void) => {
    setBusy(name);
    setError(null);
    setNotice(null);
    try {
      await run();
      setNotice(done);
      after?.();
      onChanged(done);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      await load();
      setBusy(null);
    }
  };

  const next = NEXT_STATES[incident.status] ?? [];
  const pending = reviews.find((r) => r.status === "PENDING");
  const closing = toState === "CLOSED";
  // A tenant owner holds the tenant's final authority, so closing needs no second person from them.
  const iAmOwner = !!me && holdsTenantOwnerRole(members.find((m) => m.principalId === me.id));
  const needsSecondPerson = !iAmOwner && (incident.severity === "HIGH" || incident.severity === "CRITICAL");
  // Only claim "nobody else can approve" once the member list actually loaded.
  const soleMember = membersLoaded && members.length < 2;
  const blockedForReview = closing && needsSecondPerson && soleMember;

  return (
    <div className="space-y-4 text-xs" aria-label="Incident actions">
      {loadError && <p role="alert" className="text-red-300">Could not load incident actions: {loadError}</p>}

      {/* Owner */}
      <div className="space-y-1.5">
        <div className="font-bold text-white">Owner</div>
        <div className="flex gap-2">
          <select aria-label="Assign to" value={owner} onChange={(e) => setOwner(e.target.value)} className={FIELD}>
            <option value="">Choose an owner…</option>
            {members.map((m) => (
              <option key={m.id} value={m.principalId}>
                {memberLabel(m, me)}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!owner || busy !== null}
            className={BTN}
            onClick={() => act("assign", () => backend.post(`${base}/assign`, { ownerId: owner }), "Owner updated.", () => setOwner(""))}
          >
            {busy === "assign" ? "Assigning…" : "Assign"}
          </button>
        </div>
        {me && incident.owner_id !== me.id && (
          <button
            type="button"
            disabled={busy !== null}
            className={BTN}
            onClick={() => act("assign", () => backend.post(`${base}/assign`, { ownerId: me.id }), "Assigned to you.")}
          >
            Assign to me
          </button>
        )}
      </div>

      {/* Status */}
      <div className="space-y-1.5">
        <div className="font-bold text-white">Move this incident</div>
        {next.length === 0 ? (
          <p className="text-slate-400">This incident is closed.</p>
        ) : (
          <>
            <button
              type="button"
              disabled={busy !== null}
              className={BTN}
              onClick={() => {
                setToState("CLOSED");
                setDisposition("FALSE_POSITIVE");
                setReason((r) => r || "False positive: ");
              }}
            >
              Close as false positive
            </button>
            <select aria-label="Move to" value={toState} onChange={(e) => setToState(e.target.value)} className={FIELD}>
              <option value="">Move to…</option>
              {next.map((s) => (
                <option key={s} value={s}>
                  {label(s)}
                </option>
              ))}
            </select>
            {toState && (
              <>
                <textarea
                  aria-label="Reason"
                  placeholder="Why? (required, kept in the incident record)"
                  maxLength={1000}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className={`${FIELD} min-h-[3.5rem]`}
                />
                {closing && (
                  <select aria-label="Reason category" value={disposition} onChange={(e) => setDisposition(e.target.value)} className={FIELD}>
                    {DISPOSITIONS.map((d) => (
                      <option key={d.value} value={d.value}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  disabled={busy !== null || reason.trim().length === 0 || blockedForReview}
                  className={PRIMARY}
                  onClick={() =>
                    act(
                      "move",
                      () =>
                        backend.post(`${base}/transition`, {
                          toState,
                          reason: reason.trim(),
                          ...(closing && disposition ? { disposition } : {}),
                        }),
                      `Incident moved to ${label(toState)}.`,
                      () => {
                        setToState("");
                        setReason("");
                        setDisposition("");
                      },
                    )
                  }
                >
                  {busy === "move" ? "Moving…" : `Move to ${label(toState)}`}
                </button>
                {closing && needsSecondPerson && !soleMember && (
                  <p className="text-slate-500">
                    Closing a {label(incident.severity).toLowerCase()}-severity incident needs approval from a
                    different member. Submitting asks for that review.
                  </p>
                )}
                {blockedForReview && (
                  <p role="note" className="rounded-lg border border-amber-500/40 bg-[#1a1408] p-2 text-amber-200">
                    You’re the only active member, and closing a {label(incident.severity).toLowerCase()}-severity
                    incident needs approval from someone else. Invite a member under Settings → Members, then
                    submit this again. Nothing has been requested yet.
                  </p>
                )}
              </>
            )}
          </>
        )}
      </div>

      {/* Second-person review */}
      {pending && (
        <div role="region" aria-label="Review" className="rounded-xl border border-amber-500/40 bg-[#1a1408] p-3 space-y-1.5">
          <div className="font-semibold text-amber-200">{label(pending.review_type)} requested</div>
          <div className="text-slate-300">{pending.trigger}</div>
          {me && pending.requested_by === me.id ? (
            <p className="text-slate-400">Waiting for another member to review it. You can’t approve your own request.</p>
          ) : (
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy !== null}
                className={PRIMARY}
                onClick={() =>
                  act("approve", () => backend.post(`${base}/quality-reviews/${pending.id}/decide`, { decision: "APPROVED" }), "Review approved. The incident can now be closed.")
                }
              >
                Approve
              </button>
              <button
                type="button"
                disabled={busy !== null}
                className={BTN}
                onClick={() =>
                  act("reject", () => backend.post(`${base}/quality-reviews/${pending.id}/decide`, { decision: "REJECTED" }), "Review rejected.")
                }
              >
                Reject
              </button>
            </div>
          )}
        </div>
      )}

      {error && <p role="alert" className="text-red-300">{error}</p>}
      {notice && <p role="status" className="text-emerald-300">{notice}</p>}

      {/* Notes */}
      <div className="space-y-1.5">
        <div className="font-bold text-white">Notes</div>
        {notes.length === 0 && <p className="text-slate-400">No notes yet.</p>}
        {notes.map((n) => (
          <div key={n.id} className="rounded-lg bg-[#0d1c33]/90 border border-slate-800 p-2 text-slate-300">
            <div className="whitespace-pre-wrap break-words">{n.content}</div>
            <div className="text-slate-500 mt-1">
              {me && n.author_id === me.id ? "You" : `Member ${short(n.author_id)}`} · {new Date(n.created_at).toLocaleString()}
            </div>
          </div>
        ))}
        <textarea
          aria-label="New note"
          placeholder="Add a note for the team…"
          maxLength={4000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className={`${FIELD} min-h-[3.5rem]`}
        />
        <button
          type="button"
          disabled={busy !== null || note.trim().length === 0}
          className={BTN}
          onClick={() => act("note", () => backend.post(`${base}/notes`, { content: note.trim() }), "Note added.", () => setNote(""))}
        >
          {busy === "note" ? "Adding…" : "Add note"}
        </button>
      </div>
    </div>
  );
}
