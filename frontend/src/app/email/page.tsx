"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Download, RefreshCw } from "lucide-react";
import { ZoikoShieldApiClient } from "@/lib/api-client";
import type { EmailOverviewResponse } from "@/lib/types";
import { EMAIL_COPY, EMAIL_STATE_COPY } from "@/lib/email-copy";
import { Button } from "@/components/ui/Button";
import {
  ConnectorStatusBadge,
  EmailErrorNotice,
  EmailLoadingNotice,
  EmailTime,
  EmailTruthBanner,
  EmailWorkspaceHeader,
  ProtectionStateBadge,
  ProviderBadge,
  classifyEmailError,
  type ClassifiedEmailError,
} from "@/components/email/EmailSecurityUi";

export default function EmailOverviewPage() {
  const [overview, setOverview] = useState<EmailOverviewResponse | null>(null);
  const [windowHours, setWindowHours] = useState<number>(24);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ClassifiedEmailError | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await ZoikoShieldApiClient.getEmailOverview({ windowHours });
      setOverview(data);
    } catch (err) {
      setOverview(null);
      setError(
        classifyEmailError(
          err,
          "Unable to load email security posture from ZoikoShield backend.",
        ),
      );
    } finally {
      setLoading(false);
    }
  }, [windowHours]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const handleExportSummary = useCallback(() => {
    if (!overview) return;
    const payload = {
      exportedAt: new Date().toISOString(),
      windowHours,
      protectionState: overview.protectionState,
      truthBanner: overview.truthBanner,
      phase2ActionsLocked: overview.phase2ActionsLocked,
      activePolicyVersion: overview.activePolicyVersion,
      connectorsSummary: overview.connectorsSummary,
      coverageDenominator: overview.coverageDenominator,
      openFindingsCount: overview.openFindingsCount,
      criticalFindingsCount: overview.criticalFindingsCount,
      pendingActionsCount: overview.pendingActionsCount,
      providers: overview.providers,
      recentThreats: overview.recentThreats,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `zoikoshield-email-summary-${windowHours}h.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, [overview, windowHours]);

  return (
    <div className="space-y-6">
      <EmailWorkspaceHeader
        title="Email Threat Intelligence Overview"
        subtitle="Bounded read-only email threat visibility across Microsoft 365 Defender and Google Workspace Alert Center. Coverage reflects verified telemetry windows only."
        activeHref="/email"
        actions={
          <>
            <select
              aria-label="Telemetry window"
              value={windowHours}
              onChange={(e) => setWindowHours(Number(e.target.value))}
              className="min-h-[40px] px-3 py-1.5 rounded-lg bg-raised border border-line text-xs font-mono text-slate-200"
            >
              <option value={24}>Last 24 hours</option>
              <option value={168}>Last 7 days</option>
              <option value={720}>Last 30 days</option>
            </select>
            <Button variant="secondary" onClick={loadOverview} disabled={loading}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>Refresh</span>
            </Button>
            <Button
              variant="secondary"
              onClick={handleExportSummary}
              disabled={loading || !overview}
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export summary</span>
            </Button>
            <Link
              href="/email/connectors/setup"
              className="min-h-[40px] inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-bold"
            >
              <span>Connect Email Source</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </>
        }
      />

      <EmailErrorNotice
        error={error}
        onRetry={error?.kind === "DENIED" ? undefined : loadOverview}
      />

      {loading && !overview && !error && (
        <EmailLoadingNotice label="Loading email security posture…" />
      )}

      {overview && (
        <>
          <EmailTruthBanner
            state={overview.protectionState}
            message={overview.truthBanner}
            phase2Locked={overview.phase2ActionsLocked}
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-4 rounded-xl bg-raised border border-line space-y-2">
              <div className="text-[11px] font-mono text-slate-400 uppercase">
                Protection State
              </div>
              <ProtectionStateBadge state={overview.protectionState} />
              <div className="text-[11px] text-slate-400 font-mono">
                Active policy: {overview.activePolicyVersion || "None activated"}
              </div>
            </div>

            <div className="p-4 rounded-xl bg-raised border border-line space-y-1">
              <div className="text-[11px] font-mono text-slate-400 uppercase">
                Connected Sources
              </div>
              <div className="text-2xl font-black text-slate-100 tabular-nums">
                {overview.connectorsSummary.active} / {overview.connectorsSummary.total}
              </div>
              <div className="text-[11px] text-slate-400 font-mono">
                Degraded: {overview.connectorsSummary.degraded} · Revoked:{" "}
                {overview.connectorsSummary.revoked}
              </div>
            </div>

            <div className="p-4 rounded-xl bg-raised border border-line space-y-1">
              <div className="text-[11px] font-mono text-slate-400 uppercase">
                Coverage Denominator
              </div>
              <div className="text-2xl font-black text-cyan-300 tabular-nums">
                {overview.coverageDenominator.ingestedEvents} /{" "}
                {overview.coverageDenominator.eligibleEvents}
              </div>
              <div className="text-[11px] text-slate-400 font-mono">
                Grade: {overview.coverageDenominator.completenessGrade} · Gaps:{" "}
                {overview.coverageDenominator.missingEvents}
              </div>
            </div>

            <div className="p-4 rounded-xl bg-raised border border-line space-y-1">
              <div className="text-[11px] font-mono text-slate-400 uppercase">
                Open Email Findings
              </div>
              <div className="text-2xl font-black text-slate-100 tabular-nums">
                {overview.openFindingsCount}
              </div>
              <div className="text-[11px] text-slate-400 font-mono">
                Critical: {overview.criticalFindingsCount} · Pending actions:{" "}
                {overview.pendingActionsCount}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="rounded-xl bg-raised border border-line p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-100">
                  Configured Email Telemetry Sources
                </h2>
                <Link
                  href="/email/connectors"
                  className="text-xs font-mono text-cyan-400 hover:underline"
                >
                  Manage all →
                </Link>
              </div>
              {overview.providers.length === 0 ? (
                <div className="p-6 rounded-lg bg-surface border border-line text-center space-y-2">
                  <p className="text-xs text-slate-300">
                    {EMAIL_COPY.NO_CONNECTED_SOURCE}
                  </p>
                  <Link
                    href="/email/connectors/setup"
                    className="inline-flex items-center gap-1.5 text-xs font-mono font-bold text-cyan-400 hover:underline"
                  >
                    <span>Start read-only onboarding wizard</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </div>
              ) : (
                <ul className="space-y-2">
                  {overview.providers.map((p) => (
                    <li
                      key={p.id}
                      className="p-3 rounded-lg bg-surface border border-line flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-100">
                            {p.displayName}
                          </span>
                          <ProviderBadge provider={p.provider} />
                        </div>
                        <div className="text-[11px] font-mono text-slate-400">
                          Residency: {p.residencyCode} · Last sync:{" "}
                          <EmailTime iso={p.lastSyncAt} />
                        </div>
                      </div>
                      <ConnectorStatusBadge
                        status={p.status}
                        statusReason={(p as { statusReason?: string | null }).statusReason}
                        consentExpiresAt={
                          (p as { consentExpiresAt?: string | null }).consentExpiresAt
                        }
                      />
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="rounded-xl bg-raised border border-line p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-100">
                  Recent Email Threats
                </h2>
                <Link
                  href="/email/threats"
                  className="text-xs font-mono text-cyan-400 hover:underline"
                >
                  Open queue →
                </Link>
              </div>
              {overview.recentThreats.length === 0 ? (
                <div
                  role="status"
                  className="p-6 rounded-lg bg-surface border border-line text-center text-xs text-slate-300"
                >
                  {overview.protectionState === "NO_COVERAGE" ||
                  overview.providers.length === 0
                    ? EMAIL_COPY.NO_CONNECTED_SOURCE
                    : overview.protectionState === "HEALTHY_SYNCED"
                      ? EMAIL_STATE_COPY.NO_DATA_FOR_WINDOW
                      : EMAIL_COPY.SOURCE_LAG}
                </div>
              ) : (
                <ul className="space-y-2">
                  {overview.recentThreats.map((t) => (
                    <li
                      key={t.id}
                      className="p-3 rounded-lg bg-surface border border-line flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <Link
                          href={`/email/threats/${t.id}`}
                          className="font-semibold text-cyan-300 hover:underline truncate block"
                        >
                          {t.threatClass} ({t.providerVerdict})
                        </Link>
                        <div className="text-[11px] font-mono text-slate-400">
                          {t.severity} · {t.status} · <EmailTime iso={t.observedAt} />
                        </div>
                      </div>
                      <ProviderBadge provider={t.provider} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
