import * as crypto from 'crypto';

/**
 * ZS-ENG-REC-001 Addendum 01 §08 — Revision and Idempotency Contract.
 *
 * Standardizes revised-decision envelopes across shield-ingest, shield-action,
 * shield-core, shield-anchor, and shield-ai:
 *  - Maps original decision, scope, event time, observation time, source
 *    revision, superseded reference, reason, and reviewer.
 *  - Deterministically rejects conflicting payloads delivered under the same
 *    `(tenantId, originalDecisionId, sourceRevision)`.
 *  - Makes repeated deliveries of the identical revision a safe idempotent no-op.
 */
export interface RevisionScope {
  tenantId: string;
  environmentId?: string;
  entityType: string;
  entityId: string;
}

export interface RevisedDecisionEnvelope<T = Record<string, unknown>> {
  originalDecisionId: string;
  scope: RevisionScope;
  eventTime: string;
  observationTime: string;
  sourceRevision: string;
  supersededRef: string | null;
  reason: string;
  reviewer: string | null;
  payload: T;
  payloadHash: string;
}

export class ConflictingRevisionPayloadError extends Error {
  readonly code = 'CONFLICTING_REVISION_PAYLOAD';
  readonly originalDecisionId: string;
  readonly sourceRevision: string;

  constructor(originalDecisionId: string, sourceRevision: string) {
    super(
      `Conflicting payload rejected for decision '${originalDecisionId}' at revision '${sourceRevision}'`,
    );
    this.name = 'ConflictingRevisionPayloadError';
    this.originalDecisionId = originalDecisionId;
    this.sourceRevision = sourceRevision;
  }
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    if (obj[key] !== undefined) {
      sorted[key] = canonicalizeValue(obj[key]);
    }
  }
  return sorted;
}

export function computeCanonicalPayloadHash(payload: unknown): string {
  const canonical = JSON.stringify(canonicalizeValue(payload));
  return `sha256:${crypto.createHash('sha256').update(canonical).digest('hex')}`;
}

export function createRevisedDecisionEnvelope<T>(params: {
  originalDecisionId: string;
  scope: RevisionScope;
  eventTime: string | Date;
  observationTime: string | Date;
  sourceRevision: string;
  supersededRef?: string | null;
  reason: string;
  reviewer?: string | null;
  payload: T;
}): RevisedDecisionEnvelope<T> {
  if (!params.originalDecisionId?.trim()) {
    throw new Error('originalDecisionId is required');
  }
  if (!params.scope?.tenantId?.trim() || !params.scope?.entityId?.trim()) {
    throw new Error('scope.tenantId and scope.entityId are required');
  }
  if (!params.sourceRevision?.trim()) {
    throw new Error('sourceRevision is required');
  }
  if (!params.reason?.trim()) {
    throw new Error('reason is required');
  }

  const eventIso =
    params.eventTime instanceof Date
      ? params.eventTime.toISOString()
      : new Date(params.eventTime).toISOString();
  const observationIso =
    params.observationTime instanceof Date
      ? params.observationTime.toISOString()
      : new Date(params.observationTime).toISOString();

  return {
    originalDecisionId: params.originalDecisionId,
    scope: { ...params.scope },
    eventTime: eventIso,
    observationTime: observationIso,
    sourceRevision: params.sourceRevision,
    supersededRef: params.supersededRef ?? null,
    reason: params.reason,
    reviewer: params.reviewer ?? null,
    payload: params.payload,
    payloadHash: computeCanonicalPayloadHash(params.payload),
  };
}

export type RevisionAcceptOutcome<T> =
  | { status: 'ACCEPTED'; envelope: RevisedDecisionEnvelope<T> }
  | { status: 'DUPLICATE_IGNORED'; envelope: RevisedDecisionEnvelope<T> };

/**
 * In-process idempotency guard for consumers and transactional orchestrators
 * enforcing Addendum 01 §08 revision rules.
 */
export class RevisionIdempotencyGuard {
  private readonly seen = new Map<string, RevisedDecisionEnvelope<unknown>>();

  private keyFor(
    tenantId: string,
    originalDecisionId: string,
    sourceRevision: string,
  ): string {
    return `${tenantId}::${originalDecisionId}::${sourceRevision}`;
  }

  accept<T>(envelope: RevisedDecisionEnvelope<T>): RevisionAcceptOutcome<T> {
    const key = this.keyFor(
      envelope.scope.tenantId,
      envelope.originalDecisionId,
      envelope.sourceRevision,
    );
    const existing = this.seen.get(key) as
      | RevisedDecisionEnvelope<T>
      | undefined;

    if (existing) {
      if (existing.payloadHash !== envelope.payloadHash) {
        throw new ConflictingRevisionPayloadError(
          envelope.originalDecisionId,
          envelope.sourceRevision,
        );
      }
      return { status: 'DUPLICATE_IGNORED', envelope: existing };
    }

    this.seen.set(key, envelope as RevisedDecisionEnvelope<unknown>);
    return { status: 'ACCEPTED', envelope };
  }

  listForDecision(
    tenantId: string,
    originalDecisionId: string,
  ): RevisedDecisionEnvelope<unknown>[] {
    const prefix = `${tenantId}::${originalDecisionId}::`;
    const out: RevisedDecisionEnvelope<unknown>[] = [];
    for (const [key, value] of this.seen.entries()) {
      if (key.startsWith(prefix)) {
        out.push(value);
      }
    }
    return out;
  }
}
