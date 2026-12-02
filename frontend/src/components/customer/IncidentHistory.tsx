"use client";

import React, { useEffect, useMemo, useState } from "react";
import { asList, backend } from "@/lib/backend";

/**
 * The full record of an incident: every step taken on it (assignment, status changes with
 * their reasons, reviews), every note in full, and every response action with what was
 * asked, why, and where it stands. Newest first. Nothing here changes anything.
 */

interface TimelineRow {
  id: string;
  entry_type?: string;
  actor_id?: string | null;
  title: string;
  summary: string | null;
  occurred_at: string;
}
interface NoteRow {
  id: string;
  author_id: string;
  content: string;
  classification?: string;
  created_at: string;
}
interface ProposalRow {
  id: string;
  action_type: string;
  target_type: string;
  target_id: string;
  reason: string;
  status: string;
  requested_by: string;
  created_at: string;
  /** Who decided it and when (shield-core returns these with each proposal). */
  approvals?: Array<{ approver_id: string; decision: string; reason: string | null; approved_at: string }>;
}

export type HistoryKind = "Step" | "Note" | "Response action";

export interface HistoryItem {
  key: string;
  kind: HistoryKind;
  at: string;
  actor: string | null;
  title: string;
  detail: string | null;
  /** Small facts shown under the detail, e.g. "Status: Approved". */
  facts: string[];
}

const label = (s: string) => s.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase());

/** "You" for the signed-in user, otherwise the short id (the server returns only ids). */
export function actorLabel(actorId: string | null | undefined, meId: string | null | undefined): string | null {
  if (!actorId) return null;
  return meId && actorId === meId ? "You" : actorId.slice(0, 8);
}

/** One chronological list, newest first, out of the three places an incident's record lives. */
export function buildHistory(
  timeline: TimelineRow[],
  notes: NoteRow[],
  proposals: ProposalRow[],
  meId?: string | null,
): HistoryItem[] {
  const items: HistoryItem[] = [
    ...timeline.map((t): HistoryItem => ({
      key: `t-${t.id}`,
      kind: "Step",
      at: t.occurred_at,
      actor: actorLabel(t.actor_id, meId),
      title: t.title,
      detail: t.summary,
      facts: t.entry_type ? [label(t.entry_type)] : [],
    })),
    ...notes.map((n): HistoryItem => ({
      key: `n-${n.id}`,
      kind: "Note",
      at: n.created_at,
      actor: actorLabel(n.author_id, meId),
      title: "Note added",
      detail: n.content,
      facts: n.classification ? [label(n.classification)] : [],
    })),
    ...proposals.map((p): HistoryItem => ({
      key: `p-${p.id}`,
      kind: "Response action",
      at: p.created_at,
      actor: actorLabel(p.requested_by, meId),
      title: `Proposed: ${label(p.action_type)}`,
      detail: p.reason,
      facts: [`Status: ${label(p.status)}`, `Applies to: ${label(p.target_type)} ${p.target_id}`],
    })),
    // Each decision is its own step, at the moment it was made, by the person who made it.
    ...proposals.flatMap((p) =>
      (p.approvals ?? []).map((a, n): HistoryItem => ({
        key: `a-${p.id}-${n}`,
        kind: "Response action",
        at: a.approved_at,
        actor: actorLabel(a.approver_id, meId),
        title: `${label(a.decision)}: ${label(p.action_type)}`,
        detail: a.reason,
        facts: [`Applies to: ${label(p.target_type)} ${p.target_id}`],
      })),
    ),
  ];
  return items.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
}

const KIND_STYLE: Record<HistoryKind, string> = {
  Step: "border-slate-600/60 text-slate-300",
  Note: "border-sky-500/50 text-sky-300",
  "Response action": "border-amber-500/50 text-amber-300",
};

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString();
}

export default function IncidentHistory({
  incidentId,
  meId,
  version = 0,
}: {
  incidentId: string;
  meId?: string | null;
  /** Bump it to reload after something was changed elsewhere on the page. */
  version?: number;
}) {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [open, setOpen] = useState(true);

  useEffect(() => {
    let live = true;
    const base = `/api/v1/cases/${encodeURIComponent(incidentId)}`;
    (async () => {
      const [t, n, p] = await Promise.allSettled([
        backend.get(`${base}/timeline`),
        backend.get(`${base}/notes`),
        backend.get<{ proposals?: ProposalRow[] }>(`${base}/response-proposals`),
      ]);
      if (!live) return;
      const fails: string[] = [];
      const rows = <T,>(r: PromiseSettledResult<unknown>, name: string): T[] => {
        if (r.status === "rejected") {
          fails.push(name);
          return [];
        }
        const v = r.value as { proposals?: T[] } | T[];
        return !Array.isArray(v) && Array.isArray(v?.proposals) ? v.proposals : asList<T>(v);
      };
      setItems(buildHistory(rows<TimelineRow>(t, "steps"), rows<NoteRow>(n, "notes"), rows<ProposalRow>(p, "response actions"), meId));
      setProblems(fails);
    })();
    return () => {
      live = false;
    };
  }, [incidentId, version, meId]);

  const count = items?.length ?? 0;
  const shown = useMemo(() => items ?? [], [items]);

  return (
    <section aria-label="Incident history" className="space-y-2 text-xs">
      <div className="flex items-center justify-between">
        <div className="font-bold text-white">Incident history</div>
        <button type="button" onClick={() => setOpen((o) => !o)} className="text-slate-400 hover:text-white">
          {open ? "Hide" : `Show (${count})`}
        </button>
      </div>
      {problems.length > 0 && (
        <p role="alert" className="text-red-300">
          Couldn’t load the {problems.join(" and ")}. What’s shown may be incomplete.
        </p>
      )}
      {open && items === null && <div className="text-slate-400">Loading…</div>}
      {open && items !== null && shown.length === 0 && problems.length === 0 && (
        <div className="text-slate-400">Nothing has been recorded on this incident yet.</div>
      )}
      {open && shown.length > 0 && (
        <ol className="max-h-96 space-y-2 overflow-y-auto pr-1">
          {shown.map((i) => (
            <li key={i.key} className="rounded-xl border border-slate-700/60 bg-[#07101e] p-2.5 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${KIND_STYLE[i.kind]}`}>{i.kind}</span>
                <span className="text-slate-500">{when(i.at)}</span>
              </div>
              <div className="font-semibold text-slate-100">{i.title}</div>
              {i.detail && <p className="whitespace-pre-wrap break-words text-slate-300">{i.detail}</p>}
              {(i.actor || i.facts.length > 0) && (
                <p className="text-slate-500">{[i.actor ? `By ${i.actor}` : null, ...i.facts].filter(Boolean).join(" · ")}</p>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
