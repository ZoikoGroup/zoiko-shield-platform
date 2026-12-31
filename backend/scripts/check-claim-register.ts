import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';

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
  w_ref?: string;
  exact_copy: string;
  approved_surface: string;
  source_file?: string;
  forbidden_patterns?: string[];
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

const SHA256_HASH_RE = /^sha256:[0-9a-f]{64}$/;

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === 'node_modules' ||
      entry.name === '.next' ||
      entry.name === 'dist' ||
      entry.name === 'coverage' ||
      entry.name === '__tests__'
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(full, out);
    } else if (
      /\.(tsx?|jsx?)$/.test(entry.name) &&
      !entry.name.endsWith('.spec.ts') &&
      !entry.name.endsWith('.spec.tsx') &&
      !entry.name.endsWith('.test.ts')
    ) {
      out.push(full);
    }
  }
  return out;
}

function main() {
  const repoRoot = path.resolve(__dirname, '../..');
  const registerPath = path.resolve(
    repoRoot,
    'docs/reconciliation/claim-register.json',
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
  const forbiddenChecks: Array<{ claimId: string; pattern: string }> = [];

  for (const c of claims) {
    if (!c.claim_id || seenIds.has(c.claim_id)) {
      errors.push(`Duplicate or missing claim_id: '${c.claim_id}'`);
    }
    seenIds.add(c.claim_id);

    if (!ALLOWED_STATES.has(c.publication_state)) {
      errors.push(`${c.claim_id}: invalid publication_state '${c.publication_state}'`);
    }

    if (
      !c.exact_copy ||
      !c.approved_surface ||
      !c.owner ||
      !c.independent_reviewer ||
      !c.entity ||
      !c.region ||
      !c.product_release_scope
    ) {
      errors.push(
        `${c.claim_id}: missing required metadata (exact_copy/approved_surface/owner/independent_reviewer/entity/region/product_release_scope)`,
      );
    }

    if (c.publication_state === 'published') {
      if (
        !c.evidence_id ||
        c.evidence_id === 'NONE' ||
        c.evidence_id.startsWith('PENDING')
      ) {
        errors.push(`${c.claim_id}: published claim must have a verified evidence_id`);
      }
      if (!c.evidence_hash || !SHA256_HASH_RE.test(c.evidence_hash)) {
        errors.push(
          `${c.claim_id}: published claim must have a real sha256:<64-hex> evidence_hash (got '${c.evidence_hash}')`,
        );
      }
      const eff = new Date(c.effective_date);
      const exp = new Date(c.expires_at);
      if (Number.isNaN(eff.getTime())) {
        errors.push(`${c.claim_id}: invalid effective_date (${c.effective_date})`);
      }
      if (Number.isNaN(exp.getTime()) || exp < now) {
        errors.push(
          `${c.claim_id}: published claim is expired (${c.expires_at}) — expiry must suppress claim`,
        );
      }
      if (!c.rollback_target) {
        errors.push(`${c.claim_id}: published claim requires a rollback_target`);
      }
      // Verify published claim copy matches its in-repo source_file verbatim
      if (c.source_file) {
        const absFile = path.resolve(repoRoot, c.source_file);
        if (!fs.existsSync(absFile)) {
          errors.push(
            `${c.claim_id}: declared source_file '${c.source_file}' does not exist`,
          );
        } else {
          const content = fs.readFileSync(absFile, 'utf8');
          if (!content.includes(c.exact_copy)) {
            errors.push(
              `${c.claim_id}: published exact_copy not found in '${c.source_file}' — claim register is out of sync with code`,
            );
          }
          const expectedCopyHash = `sha256:${crypto.createHash('sha256').update(c.exact_copy).digest('hex')}`;
          if (c.evidence_hash !== expectedCopyHash) {
            errors.push(
              `${c.claim_id}: evidence_hash mismatch for exact_copy (expected ${expectedCopyHash}, got ${c.evidence_hash})`,
            );
          }
        }
      }
    }

    if (
      (c.publication_state === 'withdrawn' || c.publication_state === 'expired') &&
      Array.isArray(c.forbidden_patterns)
    ) {
      for (const pat of c.forbidden_patterns) {
        forbiddenChecks.push({ claimId: c.claim_id, pattern: pat });
      }
    }
  }

  // Phase 5 Publication Blocking: ensure no withdrawn/expired claim text exists in live frontend/backend code
  if (forbiddenChecks.length > 0) {
    const filesToScan = [
      ...collectSourceFiles(path.resolve(repoRoot, 'frontend/src/app')),
      ...collectSourceFiles(path.resolve(repoRoot, 'frontend/src/components')),
      // Fallback catalogue and demo data rendered when the backend is unreachable.
      ...collectSourceFiles(path.resolve(repoRoot, 'frontend/src/lib')),
      ...collectSourceFiles(path.resolve(repoRoot, 'backend/apps/shield-core/src')),
      ...collectSourceFiles(path.resolve(repoRoot, 'backend/apps/shield-ai/src')),
    ];
    for (const file of filesToScan) {
      const content = fs.readFileSync(file, 'utf8');
      for (const { claimId, pattern } of forbiddenChecks) {
        if (content.includes(pattern)) {
          const rel = path.relative(repoRoot, file).replace(/\\/g, '/');
          errors.push(
            `${claimId}: withdrawn/expired claim pattern "${pattern}" found in live source '${rel}'`,
          );
        }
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
  const withdrawnCount = claims.filter((c) => c.publication_state === 'withdrawn').length;
  console.log(
    `SUCCESS: Claim Register CI Publish Gate passed (${claims.length} claims validated, ${publishedCount} published & verified in source, ${withdrawnCount} withdrawn patterns blocked across live codebase, 0 violations).`,
  );
}

main();
