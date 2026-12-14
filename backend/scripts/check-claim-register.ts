import * as fs from 'fs';
import * as path from 'path';

const ALLOWED_STATES = new Set([
  'draft',
  'verified',
  'approved',
  'published',
  'expired',
  'withdrawn',
]);

interface ClaimEntry {
  claim_id: string;
  exact_copy: string;
  approved_surface: string;
  entity: string;
  region: string;
  product_release_scope: string;
  evidence_id: string;
  evidence_hash: string;
  metric_definition: string | null;
  owner: string;
  independent_reviewer: string;
  effective_date: string;
  expires_at: string;
  publication_state: string;
  rollback_target: string;
}

function main() {
  const registerPath = path.resolve(
    __dirname,
    '../../docs/reconciliation/claim-register.json',
  );

  if (!fs.existsSync(registerPath)) {
    console.error(`FAIL: Missing claim register at ${registerPath}`);
    process.exit(1);
  }

  const raw = JSON.parse(fs.readFileSync(registerPath, 'utf8'));
  const claims: ClaimEntry[] = raw.claims;

  if (!Array.isArray(claims) || claims.length === 0) {
    console.error('FAIL: claim-register.json must contain a non-empty claims array.');
    process.exit(1);
  }

  const errors: string[] = [];
  const seenIds = new Set<string>();
  const now = new Date();

  for (const c of claims) {
    if (!c.claim_id || seenIds.has(c.claim_id)) {
      errors.push(`Duplicate or missing claim_id: '${c.claim_id}'`);
    }
    seenIds.add(c.claim_id);

    if (!ALLOWED_STATES.has(c.publication_state)) {
      errors.push(`${c.claim_id}: invalid publication_state '${c.publication_state}'`);
    }

    if (!c.exact_copy || !c.approved_surface || !c.owner || !c.independent_reviewer) {
      errors.push(`${c.claim_id}: missing required metadata (exact_copy/approved_surface/owner/independent_reviewer)`);
    }

    if (c.publication_state === 'published') {
      if (
        !c.evidence_id ||
        c.evidence_id === 'NONE' ||
        c.evidence_id.startsWith('PENDING')
      ) {
        errors.push(`${c.claim_id}: published claim must have a verified evidence_id`);
      }
      if (
        !c.evidence_hash ||
        c.evidence_hash === 'NONE' ||
        c.evidence_hash === 'PENDING'
      ) {
        errors.push(`${c.claim_id}: published claim must have a verified evidence_hash`);
      }
      const exp = new Date(c.expires_at);
      if (Number.isNaN(exp.getTime()) || exp < now) {
        errors.push(`${c.claim_id}: published claim is expired (${c.expires_at}) — expiry must suppress claim`);
      }
      if (!c.rollback_target) {
        errors.push(`${c.claim_id}: published claim requires a rollback_target`);
      }
    }
  }

  if (errors.length > 0) {
    console.error('FAIL: Claim Register CI Publish Gate failed:');
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  const publishedCount = claims.filter((c) => c.publication_state === 'published').length;
  console.log(
    `SUCCESS: Claim Register CI Publish Gate passed (${claims.length} claims validated, ${publishedCount} published, 0 expired/unapproved violations).`,
  );
}

main();
