# Stakeholder Input Requests (ZS-TRUST-001 & ZS-ENG-REC-001)

Send these four short requests today so external blockers do not delay end-of-week closure.

---

## 1. To Legal / Company Secretariat (W05, W06, E12)
**Subject:** Action Needed: ZoikoShield Legal Entity, Subprocessor Schedule & Regulatory Deferral Confirmation

Hi Legal Team,
As part of our `ZS-TRUST-001` / `ZS-ENG-REC-001` reconciliation, we have neutralized conflicting entity references in the application until you confirm:
1. **Contracting & Copyright Entity (W06):** Please confirm the exact legal entity name, registered address, and copyright owner (`Zoiko Tech Inc.` vs `Zoiko Shield Inc.`) for footer, Terms, Privacy Notice, invoices, and DPA.
2. **Hosting & Subprocessors (W05):** Please confirm the approved subprocessor list (distinguishing hosting/AI subprocessors from customer-configured integrations like CrowdStrike/Okta/Entra).
3. **Regulatory Scope ADR (E12):** `docs/g1-gate-signoff-roster.md` cites `ADR-08` for deferring DORA, NIS2, and PCI DSS v4.0.1, but `ADR-08` in the repo is Commercial Authority Consolidation. Please confirm the signed deferral record and jurisdiction scope.

---

## 2. To CISO / Compliance (W03, W04, W09, E07, E08, R14)
**Subject:** Action Needed: ZoikoShield Assurance Artifacts, Status Domain & Security Decisions

Hi CISO & Compliance Team,
To close our remaining P0/P1 compliance and security items:
1. **Assurance Originals (W03):** Please provide original, scoped copies (or confirm removal/hold) for the SOC 2 Type II report, ISO/IEC 27001:2022 certificate, and Bishop Fox Q4 2025 assessment.
2. **Owned Status Domain & VDP (W04, W09):** Please confirm the owned canonical status domain (replacing any external `status.zolko.com` references) and the approved `security@` mailbox + PGP key for `/.well-known/security.txt`.
3. **Password Hashing ADR (R14):** Please confirm whether `shield-core` should stay on `bcrypt` (updating docs) or adopt transparent `Argon2id` upgrade-on-login.
4. **G1 Roster & Live Action Gate (E07/E08):** Live R2+ execution remains fail-closed (`ENABLE_LIVE_ACTIONS=false`). Please confirm target timeline for the 8-role G1 sign-off (`docs/g1-gate-signoff-roster.md`, currently `0/8`).

---

## 3. To SRE / Cloud Infrastructure (E03, E07, E10, E13, E14)
**Subject:** Action Needed: GCP Regional Cell Access, KMS Keys, Admin CIDRs & DR Drills

Hi SRE Team,
We fixed Trivy IaC finding `GCP-0061` in `infrastructure/tofu/regional-cell/{main,variables}.tf` with a parameterized `master_authorized_cidr_blocks` variable. To unblock `E03`, `E07`, `E10`, `E13`, and `E14`:
1. **Admin CIDRs:** Supply the real operator CIDR blocks per environment for `master_authorized_cidr_blocks`.
2. **GCP Provisioning & KMS/HSM Keys:** Provision staging/prod regional cells and Secret Manager / Cloud HSM keys (`DUAL_CUSTODY_SECRET_KEY`, `ANCHOR_KMS_KEY_VERSION`, `ACTION_COMMAND_KMS_KEY_VERSION`).
3. **Resilience & Supply Chain Proof:** Schedule live restore/failover drills, throughput load test on staging (`E03`), and approve `ADR-23` artifact registry/Cosign signing (`supply-chain.yml`).

---

## 4. To Web / Marketing (W01, W02, W04, W13)
**Subject:** Action Needed: External Marketing Site, Parent Site & Directory Listing Corrections

Hi Web & Marketing Team,
In-repo application metadata, `robots.txt`, `sitemap.xml`, and UI claims are now remediated and tracked in `docs/reconciliation/CLAIMS_CHANGELOG.md` and `docs/reconciliation/claim-register.json`. Because the public marketing site lives outside `zoiko-shield-platform`, please action:
1. **Homepage & `/about` (W01, W02):** Remove or substantiate unverified customer logos/counts (`500+`, `40+`, `12M+`), `"zero-latency autonomous defense"`, `50 PB/day`, `18,450 edge nodes`, and `120 Tbps`; confirm canonical About URL for a 301 redirect from `/about`.
2. **Status Page (W04):** Remove stale Jan 2026 fixtures and any `status.zolko.com` references.
3. **Parent Site & Directories (W13):** Align `zoikotech.com` product pages, replace any `"Create Next App"` titles on external sites, and update G2, SourceForge, and Trustpilot listings.

---

## 5. Addendum 01 Closure Actions (`ZS-ENG-REC-001 / ADDENDUM 01`, 28 Dec 2026)
- **Security / Web (`G02 / G11-01`):** Preserve observed external Support Center snapshots, remove anonymous display of tenant profiles/integrations/pending reviews, verify provenance (synthetic vs. real incident), and reconcile external status feed/cache against the elapsed `January 28, 2026` maintenance window (`G01-03 / G05-01`).
- **Legal / Product (`G01-01 / G01-02 / G12-01`):** Verify regional Trust Center assurance scope/issuer/reporting period before cross-market reuse; ratify signed unit-counting rules, 45 CFR § 164.316(b) 6-year documentation scope (not general HIPAA 7-year log retention), and DORA Art. 30 / GDPR Art. 33 / UK ICO contractual schedules.
- **Finance / SRE / Release Authority (`G05-02/03 / G12-02`):** Execute isolated-cell restore drill measurements for Scenario C, independent Finance sign-off on Scenarios E & F credit/margin impact, and complete all `8/8` G1 approvals bound to the release build digest.
