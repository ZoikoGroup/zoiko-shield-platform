-- Addendum 01 (ZS-ENG-REC-001) scenarios A-E kept their reconciliation state
-- in process memory: credit postings and applied revisions, restore
-- dispositions, breach clocks and notices, coverage gaps, replay dedup keys,
-- export snapshots and provider observation ordering. A restart lost it, and a
-- second replica never saw it, so "replay twice, settle once" and "a late
-- observation cannot re-close" held only inside one process.
--
-- Expand-only: new tables and nullable columns. Tenant-keyed tables get row
-- level security from prisma/access/access-policy.js (NOT NULL tenant_id);
-- BreachIncident and RestoreReconciliationTarget span tenants and are listed
-- there as platform-wide.

-- AlterTable
ALTER TABLE "action"."ActionReconciliation" ADD COLUMN     "matches_expected" BOOLEAN,
ADD COLUMN     "observation_revision" INTEGER,
ADD COLUMN     "observation_seq" INTEGER,
ADD COLUMN     "observed_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "action"."ActionObservationTracker" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "action_command_id" TEXT NOT NULL,
    "highest_revision" INTEGER,
    "latest_observed_at" TIMESTAMP(3) NOT NULL,
    "latest_state_matches_expected" BOOLEAN NOT NULL,
    "reopened_once" BOOLEAN NOT NULL DEFAULT false,
    "provider_write_call_count" INTEGER NOT NULL,
    "observation_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ActionObservationTracker_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ingest"."TelemetryCoverageGap" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "connector_id" TEXT NOT NULL,
    "start_at" TIMESTAMP(3) NOT NULL,
    "end_at" TIMESTAMP(3) NOT NULL,
    "reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TelemetryCoverageGap_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ingest"."TelemetryReplayEvent" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "connector_id" TEXT NOT NULL,
    "source_event_id" TEXT NOT NULL,
    "first_replayed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TelemetryReplayEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ingest"."TelemetryCoverageExport" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "export_id" TEXT NOT NULL,
    "connector_id" TEXT NOT NULL,
    "exported_at" TIMESTAMP(3) NOT NULL,
    "connector_healthy_at_export" BOOLEAN NOT NULL,
    "excluded_intervals" JSONB NOT NULL,
    "supersedes_export_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TelemetryCoverageExport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification"."BreachIncident" (
    "id" TEXT NOT NULL,
    "rehearsal_mode" BOOLEAN NOT NULL DEFAULT false,
    "affected_tenant_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BreachIncident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification"."BreachTenantClock" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "incident_id" TEXT NOT NULL,
    "jurisdiction" TEXT NOT NULL,
    "detected_at" TIMESTAMP(3) NOT NULL,
    "processor_awareness_at" TIMESTAMP(3),
    "customer_notified_at" TIMESTAMP(3),
    "support_escalated_at" TIMESTAMP(3),
    "clock_start_reasoning" TEXT NOT NULL,
    "delay_reasoning" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BreachTenantClock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification"."BreachNoticeDelivery" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "incident_id" TEXT NOT NULL,
    "parent_notice_id" TEXT,
    "revision" INTEGER NOT NULL,
    "channel" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "sent_at" TIMESTAMP(3) NOT NULL,
    "external_send_attempted" BOOLEAN NOT NULL,
    "error_code" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BreachNoticeDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "offboarding"."RestoreReconciliationTarget" (
    "id" TEXT NOT NULL,
    "snapshot_id" TEXT NOT NULL,
    "region" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "blocking_authorities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "signed_off_by" TEXT,
    "reconciled_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RestoreReconciliationTarget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "offboarding"."RestoreTenantAccessState" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "restore_id" TEXT NOT NULL,
    "tenant_terminated" BOOLEAN NOT NULL DEFAULT false,
    "revoked_operator_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RestoreTenantAccessState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "offboarding"."RestoreRecordDisposition" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "restore_id" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "disposition" TEXT NOT NULL,
    "hold_id" TEXT,
    "authorized_hold_reviewer_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RestoreRecordDisposition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sla"."SlaCreditPosting" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "contract_id" TEXT NOT NULL,
    "period_month" TEXT NOT NULL,
    "posted_credit_usd" DECIMAL(14,2) NOT NULL,
    "last_source_revision" TEXT NOT NULL,
    "credit_note_invoice_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SlaCreditPosting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sla"."SlaCreditRevision" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "contract_id" TEXT NOT NULL,
    "period_month" TEXT NOT NULL,
    "source_revision" TEXT NOT NULL,
    "approved_credit_usd" DECIMAL(14,2) NOT NULL,
    "prior_posted_credit_usd" DECIMAL(14,2) NOT NULL,
    "delta_adjustment_usd" DECIMAL(14,2) NOT NULL,
    "original_invoice_id" TEXT,
    "applied_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SlaCreditRevision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ActionObservationTracker_tenant_id_action_command_id_key" ON "action"."ActionObservationTracker"("tenant_id", "action_command_id");

-- CreateIndex
CREATE INDEX "TelemetryCoverageGap_tenant_id_connector_id_start_at_idx" ON "ingest"."TelemetryCoverageGap"("tenant_id", "connector_id", "start_at");

-- CreateIndex
CREATE UNIQUE INDEX "TelemetryReplayEvent_tenant_id_connector_id_source_event_id_key" ON "ingest"."TelemetryReplayEvent"("tenant_id", "connector_id", "source_event_id");

-- CreateIndex
CREATE INDEX "TelemetryCoverageExport_tenant_id_connector_id_idx" ON "ingest"."TelemetryCoverageExport"("tenant_id", "connector_id");

-- CreateIndex
CREATE UNIQUE INDEX "TelemetryCoverageExport_tenant_id_export_id_key" ON "ingest"."TelemetryCoverageExport"("tenant_id", "export_id");

-- CreateIndex
CREATE INDEX "BreachTenantClock_tenant_id_idx" ON "notification"."BreachTenantClock"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "BreachTenantClock_incident_id_tenant_id_key" ON "notification"."BreachTenantClock"("incident_id", "tenant_id");

-- CreateIndex
CREATE INDEX "BreachNoticeDelivery_tenant_id_idx" ON "notification"."BreachNoticeDelivery"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "BreachNoticeDelivery_incident_id_tenant_id_revision_key" ON "notification"."BreachNoticeDelivery"("incident_id", "tenant_id", "revision");

-- CreateIndex
CREATE INDEX "RestoreTenantAccessState_tenant_id_idx" ON "offboarding"."RestoreTenantAccessState"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "RestoreTenantAccessState_restore_id_tenant_id_key" ON "offboarding"."RestoreTenantAccessState"("restore_id", "tenant_id");

-- CreateIndex
CREATE INDEX "RestoreRecordDisposition_tenant_id_restore_id_disposition_idx" ON "offboarding"."RestoreRecordDisposition"("tenant_id", "restore_id", "disposition");

-- CreateIndex
CREATE UNIQUE INDEX "RestoreRecordDisposition_restore_id_tenant_id_record_id_key" ON "offboarding"."RestoreRecordDisposition"("restore_id", "tenant_id", "record_id");

-- CreateIndex
CREATE UNIQUE INDEX "SlaCreditPosting_tenant_id_contract_id_period_month_key" ON "sla"."SlaCreditPosting"("tenant_id", "contract_id", "period_month");

-- CreateIndex
CREATE INDEX "SlaCreditRevision_tenant_id_contract_id_idx" ON "sla"."SlaCreditRevision"("tenant_id", "contract_id");

-- CreateIndex
CREATE UNIQUE INDEX "SlaCreditRevision_tenant_id_contract_id_period_month_source_key" ON "sla"."SlaCreditRevision"("tenant_id", "contract_id", "period_month", "source_revision");

-- CreateIndex
CREATE INDEX "ActionReconciliation_tenant_id_action_command_id_observatio_idx" ON "action"."ActionReconciliation"("tenant_id", "action_command_id", "observation_seq");

-- SlaCreditRevision and TelemetryCoverageExport are ledgers: UPDATE is never
-- allowed. DELETE is allowed only inside the tenant-erasure transaction
-- (offboarding sets zoiko.tenant_erasure = 'on', transaction-local), because
-- ZS-ENG-OFF-DEL-001 requires erasing every tenant_id-keyed row. The same
-- rule as email_security.EmailAccessAuditEvent.
CREATE FUNCTION "sla"."reject_sla_credit_revision_mutation"() RETURNS trigger
  SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND COALESCE(current_setting('zoiko.tenant_erasure', true), '') = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'SlaCreditRevision is append-only (% rejected)', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "SlaCreditRevision_no_update"
  BEFORE UPDATE ON "sla"."SlaCreditRevision"
  FOR EACH ROW EXECUTE FUNCTION "sla"."reject_sla_credit_revision_mutation"();
CREATE TRIGGER "SlaCreditRevision_no_delete"
  BEFORE DELETE ON "sla"."SlaCreditRevision"
  FOR EACH ROW EXECUTE FUNCTION "sla"."reject_sla_credit_revision_mutation"();
CREATE TRIGGER "SlaCreditRevision_no_truncate"
  BEFORE TRUNCATE ON "sla"."SlaCreditRevision"
  FOR EACH STATEMENT EXECUTE FUNCTION "sla"."reject_sla_credit_revision_mutation"();

CREATE FUNCTION "ingest"."reject_coverage_export_mutation"() RETURNS trigger
  SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND COALESCE(current_setting('zoiko.tenant_erasure', true), '') = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'TelemetryCoverageExport is append-only (% rejected)', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "TelemetryCoverageExport_no_update"
  BEFORE UPDATE ON "ingest"."TelemetryCoverageExport"
  FOR EACH ROW EXECUTE FUNCTION "ingest"."reject_coverage_export_mutation"();
CREATE TRIGGER "TelemetryCoverageExport_no_delete"
  BEFORE DELETE ON "ingest"."TelemetryCoverageExport"
  FOR EACH ROW EXECUTE FUNCTION "ingest"."reject_coverage_export_mutation"();
CREATE TRIGGER "TelemetryCoverageExport_no_truncate"
  BEFORE TRUNCATE ON "ingest"."TelemetryCoverageExport"
  FOR EACH STATEMENT EXECUTE FUNCTION "ingest"."reject_coverage_export_mutation"();
