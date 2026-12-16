'use client';

import React from 'react';
import {
  Loader2,
  AlertTriangle,
  Clock,
  ShieldAlert,
  Lock,
  ServerCrash,
  RotateCcw,
  RefreshCw,
  CheckCircle2,
  Info,
} from 'lucide-react';
import type { DataProvenanceState } from '@/lib/assurance-primitives';

export type MandatoryUIStateType =
  | 'LOADING'
  | 'PARTIAL'
  | 'STALE'
  | 'DEGRADED'
  | 'UNAUTHORIZED'
  | 'UNAVAILABLE'
  | 'RECOVERY';

interface StateProps {
  title?: string;
  message?: string;
  timestamp?: string;
  retryAction?: () => void;
  regionalCell?: string;
}

/**
 * G11 Data Provenance Badge — Enforces honest disclosure of backend vs demo fixture vs stale data
 */
export const DataProvenanceBadge: React.FC<{
  provenance?: DataProvenanceState;
  asOf?: string;
  sourceService?: string;
}> = ({
  provenance = 'VERIFIED_BACKEND',
  asOf = 'Oct 31, 2026 14:32 UTC',
  sourceService = 'shield-core',
}) => {
  const styles: Record<
    DataProvenanceState,
    { dot: string; label: string; badge: string }
  > = {
    VERIFIED_BACKEND: {
      dot: 'bg-emerald-400',
      label: 'Live Data',
      badge: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
    },
    DEMO_FIXTURE: {
      dot: 'bg-amber-400',
      label: 'Demo Fixture',
      badge: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
    },
    STALE_SNAPSHOT: {
      dot: 'bg-amber-400',
      label: 'Stale Snapshot',
      badge: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
    },
    UNAVAILABLE: {
      dot: 'bg-rose-400',
      label: 'Source Unavailable',
      badge: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
    },
  };

  const current = styles[provenance];

  return (
    <div
      className="flex flex-col items-end text-right"
      title={`Provenance: ${provenance} | Source: ${sourceService} | As of: ${asOf}`}
    >
      <span className="text-[11px] text-slate-400 leading-tight">Last updated</span>
      <span className="text-xs font-medium text-slate-200 leading-tight">{asOf}</span>
      <div className="mt-1 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400">
        <span className={`w-2 h-2 rounded-full ${current.dot} animate-pulse`} />
        <span>{current.label}</span>
        <Info className="w-3.5 h-3.5 text-slate-400" />
      </div>
    </div>
  );
};

/**
 * 1. Loading State: Skeleton shimmer & regional latency indicator (WCAG aria-live, role="status")
 */
export const LoadingState: React.FC<StateProps> = ({
  title = 'Loading Sovereign Telemetry...',
  message = 'Fetching authenticated records from regional cell.',
  regionalCell = 'eu-west-1',
}) => (
  <div
    role="status"
    aria-live="polite"
    aria-busy="true"
    className="flex flex-col items-center justify-center p-12 rounded-xl border border-line bg-raised/90 backdrop-blur-md text-center space-y-4 shadow-xl"
  >
    <div className="relative">
      <div className="w-12 h-12 rounded-full border-2 border-cyan-500/20 border-t-cyan-400 animate-spin flex items-center justify-center shadow-[0_0_15px_rgba(6,182,212,0.2)]" />
      <Loader2 className="w-6 h-6 text-cyan-400 absolute inset-0 m-auto animate-pulse" />
    </div>
    <div className="space-y-1">
      <h3 className="text-sm font-semibold text-slate-100">{title}</h3>
      <p className="text-xs text-slate-400 max-w-sm">{message}</p>
    </div>
    <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-mono font-medium bg-surface border border-line text-slate-400">
      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
      Cell: {regionalCell} [residency-scoped]
    </div>
  </div>
);

/**
 * 2. Partial State: Multi-connector ingestion completeness indicators
 */
export const PartialState: React.FC<
  StateProps & { connectorsActive?: number; connectorsTotal?: number }
> = ({
  title = 'Partial Telemetry Stream Active',
  message = 'Some connector feeds are still synchronizing. Ingestion data shown is partial.',
  connectorsActive = 5,
  connectorsTotal = 7,
  retryAction,
}) => (
  <div
    role="status"
    aria-live="polite"
    className="flex flex-col sm:flex-row items-start sm:items-center justify-between p-4 rounded-lg border border-amber-500/30 bg-amber-500/10 text-amber-200 gap-4"
  >
    <div className="flex items-start gap-3">
      <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
      <div>
        <h4 className="text-xs font-semibold">{title}</h4>
        <p className="text-[11px] text-amber-300/80">{message}</p>
        <span className="text-[10px] font-mono text-amber-400">
          Sync Status: {connectorsActive}/{connectorsTotal} P0 Connectors Connected
        </span>
      </div>
    </div>
    {retryAction && (
      <button
        onClick={() => retryAction()}
        className="px-3 py-1.5 rounded text-xs font-medium bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 flex items-center gap-1.5 transition-colors shrink-0"
      >
        <RefreshCw className="w-3.5 h-3.5" /> Sync Feeds
      </button>
    )}
  </div>
);

/**
 * 3. Stale State: Cache age banner with manual sync trigger
 */
export const StaleState: React.FC<StateProps> = ({
  title = 'Cached View (Stale Data)',
  message = 'Showing last verified snapshot. Network latency or background re-indexing in progress.',
  timestamp = '2026-10-31T08:00:00.000Z',
  retryAction,
}) => (
  <div
    role="status"
    aria-live="polite"
    className="flex items-center justify-between p-3 rounded-lg border border-slate-700/50 bg-slate-900/80 text-slate-300"
  >
    <div className="flex items-center gap-2.5">
      <Clock className="w-4 h-4 text-slate-400 shrink-0" />
      <div>
        <span className="text-xs font-medium text-slate-200">{title} — </span>
        <span className="text-[11px] text-slate-400">Last Verified: {timestamp}</span>
      </div>
    </div>
    {retryAction && (
      <button
        onClick={() => retryAction()}
        className="text-xs text-cyan-400 hover:text-cyan-300 flex items-center gap-1 font-mono font-medium transition-colors"
      >
        <RefreshCw className="w-3 h-3 text-cyan-400" /> Refresh
      </button>
    )}
  </div>
);

/**
 * 4. Degraded State: Controlled deterministic fallback (SafeDegradationService)
 */
export const DegradedState: React.FC<StateProps & { fallbackReason?: string }> = ({
  title = 'Operating in Deterministic Fallback Mode',
  message = 'AI Copilot / Advanced enrichment temporarily degraded. Deterministic rule evaluation active.',
  fallbackReason = 'UPSTREAM_AI_SAFETY_GATEWAY_THROTTLED',
}) => (
  <div
    role="alert"
    aria-live="polite"
    className="p-4 rounded-lg border border-yellow-500/30 bg-yellow-950/30 text-yellow-200 space-y-1.5"
  >
    <div className="flex items-center gap-2">
      <ShieldAlert className="w-4 h-4 text-yellow-400 shrink-0" />
      <h4 className="text-xs font-semibold">{title}</h4>
    </div>
    <p className="text-[11px] text-yellow-300/80">{message}</p>
    <div className="text-[10px] font-mono text-yellow-400/90">
      Degradation Guardrail: {fallbackReason} [SafeDegradationService Active]
    </div>
  </div>
);

/**
 * 5. Unauthorized State: FIDO2 step-up challenge / Cedar rejection alert
 */
export const UnauthorizedState: React.FC<
  StateProps & {
    cedarPolicyDenialReason?: string;
    stepupChallengeRequired?: boolean;
    onStepUpAuth?: () => void;
  }
> = ({
  title = 'Access Denied',
  message = 'You do not have permission to perform this action or your session requires re-authentication.',
  cedarPolicyDenialReason,
  stepupChallengeRequired = false,
  onStepUpAuth,
  retryAction,
}) => (
  <div
    role="alert"
    aria-live="polite"
    className="flex flex-col items-center justify-center p-8 rounded-xl border border-rose-900/40 bg-rose-950/20 text-center space-y-3"
  >
    <div className="p-3 rounded-full bg-rose-500/10 border border-rose-500/20 text-rose-400">
      <Lock className="w-6 h-6" />
    </div>
    <div className="space-y-1">
      <h3 className="text-sm font-semibold text-rose-200">{title}</h3>
      <p className="text-xs text-rose-300/70 max-w-md">{message}</p>
      {cedarPolicyDenialReason && (
        <div className="text-[10px] font-mono text-rose-400/80 pt-1">
          Policy Evaluation: {cedarPolicyDenialReason}
        </div>
      )}
    </div>
    <div className="flex items-center gap-2">
      {stepupChallengeRequired && onStepUpAuth && (
        <button
          onClick={() => onStepUpAuth()}
          className="px-4 py-2 rounded-lg text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white shadow-lg shadow-rose-950/50 transition-all flex items-center gap-2"
        >
          <Lock className="w-3.5 h-3.5" /> Authenticate with Hardware Security Key
        </button>
      )}
      {retryAction && (
        <button
          type="button"
          onClick={() => retryAction()}
          className="px-3 py-2 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-all"
        >
          Dismiss & Retry
        </button>
      )}
    </div>
  </div>
);

/**
 * 6. Unavailable State: Regional partition / failover status display (G05 & C18 compliant)
 */
export const UnavailableState: React.FC<
  StateProps & {
    rtoTargetMinutes?: number;
    rpoTargetMinutes?: number;
    lastVerifiedDrillAt?: string;
    failoverRegion?: string;
  }
> = ({
  title = 'Regional Ingestion Partition Detected',
  message = 'Primary regional cell unavailable. Controlled failover to regional standby cell in progress.',
  rtoTargetMinutes = 60,
  rpoTargetMinutes = 15,
  lastVerifiedDrillAt = '2026-10-31T08:00:00Z',
  failoverRegion = 'eu-west-1b (In-Region Multi-AZ Standby)',
  retryAction,
}) => (
  <div
    role="alert"
    aria-live="polite"
    className="flex flex-col items-center justify-center p-8 rounded-xl border border-red-900/50 bg-red-950/30 text-center space-y-3"
  >
    <div className="p-3 rounded-full bg-red-500/10 border border-red-500/20 text-red-400">
      <ServerCrash className="w-6 h-6" />
    </div>
    <div className="space-y-1">
      <h3 className="text-sm font-semibold text-red-200">{title}</h3>
      <p className="text-xs text-red-300/80 max-w-md">{message}</p>
    </div>
    <div className="flex flex-wrap items-center justify-center gap-3 text-[11px] font-mono text-slate-400">
      <span>
        {rtoTargetMinutes < 1
          ? `RTO Target: < ${rtoTargetMinutes * 60}s`
          : `RTO Target: <= ${rtoTargetMinutes}m`}
      </span>
      <span>•</span>
      <span>
        {rpoTargetMinutes === 0
          ? `RPO Target: ${rpoTargetMinutes}s (Zero Data Loss)`
          : `RPO Target: <= ${rpoTargetMinutes}m`}
      </span>
      <span>•</span>
      <span>Last Drill Verified: {lastVerifiedDrillAt}</span>
      <span>•</span>
      <span>Standby Cell: {failoverRegion}</span>
    </div>
    {retryAction && (
      <button
        onClick={() => retryAction()}
        className="px-3 py-1.5 rounded text-xs font-medium bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 text-red-200 flex items-center gap-1.5 transition-colors"
      >
        <RefreshCw className="w-3.5 h-3.5" /> Check Standby Status
      </button>
    )}
  </div>
);

/**
 * 7. Recovery State: In-flight compensation action & rollback progression
 */
export const RecoveryState: React.FC<
  StateProps & {
    rollbackStage?: string;
    progressPercent?: number;
    rollbackToken?: string;
    isReverted?: boolean;
  }
> = ({
  title = 'Automated Rollback Orchestration in Progress',
  message = 'Executing compensating action across certified provider adapters.',
  rollbackStage = 'Reverting modified OAuth credentials & unfreezing tenant partition',
  progressPercent = 65,
  rollbackToken,
  isReverted = false,
}) => (
  <div
    role="status"
    aria-live="polite"
    className="p-4 rounded-xl border border-blue-500/30 bg-blue-950/30 text-blue-200 space-y-3"
  >
    <div className="flex items-center justify-between">
      <div className="flex items-center gap-2">
        {isReverted ? (
          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
        ) : (
          <RotateCcw className="w-4 h-4 text-blue-400 animate-spin" />
        )}
        <h4 className="text-xs font-semibold">{title}</h4>
      </div>
      <span className="text-[10px] font-mono text-blue-400">{progressPercent}%</span>
    </div>
    <p className="text-[11px] text-blue-300/80">{message}</p>
    <div className="w-full bg-slate-900 rounded-full h-1.5 overflow-hidden">
      <div
        className="bg-blue-500 h-full rounded-full transition-all duration-500"
        style={{ width: `${progressPercent}%` }}
      />
    </div>
    <div className="flex items-center justify-between text-[10px] font-mono text-blue-400/80">
      <span>Stage: {rollbackStage}</span>
      {rollbackToken && <span>Token: {rollbackToken}</span>}
    </div>
  </div>
);
