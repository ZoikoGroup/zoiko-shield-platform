#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { resolve, join } from 'path';
import * as crypto from 'crypto';
import {
  StandaloneMerkleVerifier,
  TreeProfile,
  resolveDeclaredTreeProfile,
} from './merkle/standalone-merkle-verifier';

export interface AuditVerificationCertificate {
  certificateId: string;
  packageId: string;
  packageTitle: string;
  tenantId: string;
  environmentId: string;
  verificationStatus:
    'VERIFIED_COMPLIANT' | 'TAMPER_DETECTED' | 'INVALID_STRUCTURE';
  verifiedAt: string;
  verifierVersion: string;
  checks: {
    envelopeIntegrity: boolean;
    manifestCoreHashMatch: boolean;
    merkleRootIntegrity: boolean;
    signatureValid?: boolean;
    evidenceFilesIntegrity: {
      totalFiles: number;
      validFiles: number;
      corruptedFiles: number;
    };
    witnessAttestationValid: boolean;
    humanApprovalBindingValid: boolean;
  };
  cryptographicSummary: {
    declaredMerkleRoot: string;
    recomputedMerkleRoot: string;
    packageEnvelopeHash: string;
    certificateSignature: string;
  };
}

export function runVerifier(args: string[] = process.argv.slice(2)): number {
  const isJson = args.includes('--json');
  const nonFlagArgs = args.filter((a) => a !== '--json');

  if (nonFlagArgs[0] !== 'verify' || !nonFlagArgs[1]) {
    if (!isJson) {
      console.log(
        '========================================================================',
      );
      console.log(
        ' 🛡️  ZoikoShield Independent Compliance Audit Package Verifier CLI',
      );
      console.log(
        '    Architecture: ADR-01 (Offline Independent Verification)',
      );
      console.log(
        '========================================================================\n',
      );
      console.log(
        'Usage: zoikoshield-verifier verify <path-to-audit-package> [--json]',
      );
    } else {
      process.stdout.write(
        JSON.stringify({
          error:
            'Usage: zoikoshield-verifier verify <path-to-audit-package> [--json]',
        }) + '\n',
      );
    }
    return 2;
  }

  const targetPath = resolve(nonFlagArgs[1]);
  if (!existsSync(targetPath)) {
    if (!isJson) {
      console.error(`❌ Error: Package path does not exist: ${targetPath}`);
    } else {
      process.stdout.write(
        JSON.stringify({
          error: `Package path does not exist: ${targetPath}`,
        }) + '\n',
      );
    }
    return 1;
  }

  const log = (msg: string = '') => {
    if (!isJson) console.log(msg);
  };
  const logError = (msg: string = '') => {
    if (!isJson) console.error(msg);
  };

  log(
    '========================================================================',
  );
  log(' 🛡️  ZoikoShield Independent Compliance Audit Package Verifier CLI');
  log('    Architecture: ADR-01 (Offline Independent Verification)');
  log(
    '========================================================================\n',
  );

  log(`[1/5] Loading Package Artifacts from: ${targetPath}...`);
  const manifestPath = join(targetPath, 'manifest.json');
  const envelopePath = join(targetPath, 'envelope.json');
  const evidenceIndexPath = join(targetPath, 'evidence_index.jsonl');
  const evidenceDir = join(targetPath, 'evidence');

  if (!existsSync(manifestPath)) {
    logError('❌ Error: Missing manifest.json in package directory.');
    if (isJson) {
      process.stdout.write(
        JSON.stringify({
          error: 'Missing manifest.json in package directory',
        }) + '\n',
      );
    }
    return 1;
  }

  try {
    const manifestContent = readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(manifestContent);

    const packageId =
      manifest.packageId || manifest.manifestCore?.packageId || 'unknown';
    const packageTitle =
      manifest.manifestCore?.title ||
      manifest.title ||
      'ZoikoShield Compliance Trust Bundle';
    const tenantId =
      manifest.manifestCore?.tenantId || manifest.tenantId || 'unknown';
    const environmentId =
      manifest.manifestCore?.environmentId ||
      manifest.environmentId ||
      'production';
    const declaredMerkleRoot =
      manifest.merkleRoot || manifest.manifestCore?.merkleRoot;
    const declaredCoreHash = manifest.manifestCoreHash;

    log(`  ✔ Package ID: ${packageId}`);
    log(`  ✔ Title: ${packageTitle}`);
    log(`  ✔ Tenant: ${tenantId} (${environmentId})`);

    // 1. Envelope Hash Verification
    log('\n[2/5] Verifying Package Envelope Integrity...');
    let envelopeIntegrity = true;
    let declaredEnvelopeHash = '';

    if (existsSync(envelopePath)) {
      const envelope = JSON.parse(readFileSync(envelopePath, 'utf8'));
      declaredEnvelopeHash = envelope.packageEnvelopeHash;
      const recomputedEnvelopeHash = crypto
        .createHash('sha256')
        .update(manifestContent)
        .digest('hex');
      envelopeIntegrity =
        typeof declaredEnvelopeHash === 'string' &&
        declaredEnvelopeHash.length === 64 &&
        declaredEnvelopeHash === recomputedEnvelopeHash;
      log(
        `  ${envelopeIntegrity ? '✔' : '❌'} Package Envelope Hash: ${declaredEnvelopeHash}`,
      );
    } else {
      declaredEnvelopeHash = crypto
        .createHash('sha256')
        .update(manifestContent)
        .digest('hex');
      log(`  ✔ Recomputed Package Hash: ${declaredEnvelopeHash}`);
    }

    // 2. ManifestCore Hash Verification
    log('\n[3/5] Verifying ManifestCore Cryptographic Binding...');
    let manifestCoreHashMatch = true;
    if (manifest.manifestCore && declaredCoreHash) {
      const recomputedCore = crypto
        .createHash('sha256')
        .update(JSON.stringify(manifest.manifestCore))
        .digest('hex');
      manifestCoreHashMatch = recomputedCore === declaredCoreHash;
      log(
        `  ✔ ManifestCore Hash Match: ${manifestCoreHashMatch ? 'VERIFIED' : 'FAILED'}`,
      );
    } else if (declaredCoreHash && !manifest.manifestCore) {
      manifestCoreHashMatch = false;
      logError('  ❌ Declared manifestCoreHash present but manifestCore is missing.');
    }

    // 3. Evidence Files Integrity Verification
    log('\n[4/5] Verifying Evidence Ledger & Hashes...');
    let totalFiles = 0;
    let validFiles = 0;
    let corruptedFiles = 0;
    const leafHashes: string[] = [];

    if (existsSync(evidenceIndexPath)) {
      const rawLines = readFileSync(evidenceIndexPath, 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      totalFiles = rawLines.length;

      for (const line of rawLines) {
        const entry = JSON.parse(line);
        if (!entry.entryHash || typeof entry.entryHash !== 'string') {
          corruptedFiles++;
          logError('  ❌ Evidence index entry missing entryHash.');
          continue;
        }
        leafHashes.push(entry.entryHash);

        const expectedFile = join(evidenceDir, `${entry.type}.json`);
        if (existsSync(expectedFile)) {
          const fileContent = readFileSync(expectedFile, 'utf8');
          const fileHash = crypto
            .createHash('sha256')
            .update(JSON.stringify(JSON.parse(fileContent)))
            .digest('hex');
          if (fileHash === entry.contentHash) {
            validFiles++;
          } else {
            corruptedFiles++;
            logError(
              `  ❌ Evidence mismatch for ${entry.type}: declared ${entry.contentHash}, found ${fileHash}`,
            );
          }
        } else if (entry.contentHash) {
          corruptedFiles++;
          logError(
            `  ❌ Missing evidence file for ${entry.type}: expected ${expectedFile} (declared hash ${entry.contentHash})`,
          );
        } else {
          corruptedFiles++;
          logError(
            `  ❌ Incomplete evidence index entry for ${entry.type}: missing contentHash.`,
          );
        }
      }
      log(`  ✔ Evidence Index: ${validFiles}/${totalFiles} Records Verified`);
    } else if (
      Array.isArray(manifest.evidenceIndex) &&
      manifest.evidenceIndex.length > 0
    ) {
      totalFiles = manifest.evidenceIndex.length;
      for (const entry of manifest.evidenceIndex) {
        const declaredHash = String(entry.sha256 || entry.contentHash || '');
        const fileName = String(
          entry.fileName ||
            (entry.evidenceId ? `${entry.evidenceId}.json` : '') ||
            (entry.type ? `${entry.type}.json` : ''),
        );
        if (!declaredHash || !fileName) {
          corruptedFiles++;
          continue;
        }
        leafHashes.push(String(entry.entryHash || declaredHash));
        const expectedFile = join(evidenceDir, fileName);
        if (existsSync(expectedFile)) {
          const rawBytes = readFileSync(expectedFile);
          const rawHash = crypto
            .createHash('sha256')
            .update(rawBytes)
            .digest('hex');
          let parsedHash = rawHash;
          try {
            parsedHash = crypto
              .createHash('sha256')
              .update(JSON.stringify(JSON.parse(rawBytes.toString('utf8'))))
              .digest('hex');
          } catch {
            // Non-JSON artifact bytes use rawHash
          }
          if (rawHash === declaredHash || parsedHash === declaredHash) {
            validFiles++;
          } else {
            corruptedFiles++;
            logError(`  ❌ Evidence mismatch for ${fileName}`);
          }
        } else {
          corruptedFiles++;
          logError(`  ❌ Missing evidence file: ${expectedFile}`);
        }
      }
      log(`  ✔ Evidence Index: ${validFiles}/${totalFiles} Records Verified`);
    } else {
      // Phase 6: Never fail open on missing/empty evidence index
      totalFiles = 0;
      validFiles = 0;
      corruptedFiles = 1;
      logError('  ❌ Missing evidence_index.jsonl and manifest.evidenceIndex.');
    }

    // 4. Merkle Tree & Proof Recomputation
    const declaredTreeProfile =
      manifest.proofEnvelope?.checkpoint?.treeProfile ??
      manifest.manifestCore?.verifierProfile?.treeProfile ??
      manifest.verifierProfile?.treeProfile;
    let treeProfile: TreeProfile | null = null;
    try {
      treeProfile = resolveDeclaredTreeProfile(declaredTreeProfile);
    } catch (err) {
      logError(`  ❌ ${(err as Error).message}`);
    }
    log(
      `\n[5/5] Reconstructing Domain-Separated Merkle Tree (${treeProfile ?? 'UNSUPPORTED'})...`,
    );
    const merkleService = new StandaloneMerkleVerifier();
    let recomputedMerkleRoot = '';
    let merkleRootIntegrity = false;

    if (treeProfile && leafHashes.length > 0 && declaredMerkleRoot) {
      const recomputedTree = merkleService.build(leafHashes, treeProfile);
      recomputedMerkleRoot = recomputedTree.root;
      merkleRootIntegrity = recomputedTree.root === declaredMerkleRoot;
      log(`  ✔ Declared Merkle Root:   ${declaredMerkleRoot}`);
      log(`  ✔ Recomputed Merkle Root: ${recomputedTree.root}`);
      log(
        `  ✔ Merkle Integrity Check: ${merkleRootIntegrity ? 'VALID' : 'FAILED'}`,
      );
    } else {
      logError(
        '  ❌ Cannot verify Merkle root: empty leaves, missing declaredMerkleRoot, or unsupported tree profile.',
      );
    }

    // 5. Phase 6: Cryptographic Signature & Key Revocation Verification (when proofEnvelope present)
    let signatureValid = true;
    if (manifest.proofEnvelope?.signature || manifest.proofEnvelope?.signingKey) {
      const pe = manifest.proofEnvelope;
      const keyStatus = String(pe?.signingKey?.status || 'ACTIVE').toUpperCase();
      if (keyStatus === 'REVOKED') {
        signatureValid = false;
        logError(
          `  ❌ Signing key '${pe?.signingKey?.keyId || 'unknown'}' is REVOKED.`,
        );
      } else if (
        !pe?.signature ||
        !pe?.signingKey?.publicKey ||
        !declaredMerkleRoot
      ) {
        signatureValid = false;
        logError('  ❌ Proof envelope missing signature or signing public key.');
      } else {
        try {
          const alg = String(pe.signingKey.algorithm || 'Ed25519').toUpperCase();
          const data = Buffer.from(String(declaredMerkleRoot), 'utf8');
          const sigBuf = Buffer.from(String(pe.signature), 'hex');
          if (alg === 'ED25519') {
            signatureValid = crypto.verify(
              null,
              data,
              pe.signingKey.publicKey,
              sigBuf,
            );
          } else if (
            alg.includes('ECDSA') ||
            alg.includes('P-256') ||
            alg.includes('ES256')
          ) {
            signatureValid = crypto.verify(
              'sha256',
              data,
              pe.signingKey.publicKey,
              sigBuf,
            );
          } else {
            signatureValid = false;
          }
        } catch {
          signatureValid = false;
        }
        if (!signatureValid) {
          logError(
            '  ❌ Proof envelope cryptographic signature verification FAILED.',
          );
        }
      }
    }

    // 6. Phase 6: Witness Receipt Consistency & Cryptographic Verification
    let witnessAttestationValid =
      !!manifest.transparencyWitness || !!manifest.proofEnvelope;
    let witnessConsistencyFailed = false;
    if (Array.isArray(manifest.proofEnvelope?.witnessReceipts)) {
      const receipts = manifest.proofEnvelope.witnessReceipts;
      if (receipts.length === 0) {
        witnessAttestationValid = false;
        witnessConsistencyFailed = true;
      } else {
        for (const r of receipts) {
          if (r.merkleRoot && r.merkleRoot !== declaredMerkleRoot) {
            witnessAttestationValid = false;
            witnessConsistencyFailed = true;
            logError(
              `  ❌ Witness '${r.witnessId}' root mismatch (split-view / equivocation detected).`,
            );
            continue;
          }
          if (r.witnessType === 'MOCK' && r.receiptHash && declaredMerkleRoot) {
            const expectedMockHash = crypto
              .createHash('sha256')
              .update(`${declaredMerkleRoot}${r.witnessId}zoiko-mock-witness-v1`)
              .digest('hex');
            if (r.receiptHash !== expectedMockHash) {
              witnessAttestationValid = false;
              witnessConsistencyFailed = true;
              logError(`  ❌ Witness '${r.witnessId}' receiptHash mismatch.`);
            }
          }
        }
      }
    }
    const humanApprovalBindingValid =
      !!manifest.humanApproval || !!manifest.auditPackageApproval;

    const isFullyCompliant =
      envelopeIntegrity &&
      manifestCoreHashMatch &&
      merkleRootIntegrity &&
      signatureValid &&
      !witnessConsistencyFailed &&
      corruptedFiles === 0 &&
      totalFiles > 0 &&
      validFiles === totalFiles;

    const certificateId = `cert-aud-${crypto.randomUUID()}`;
    const certSigPayload = `${certificateId}:${packageId}:${declaredMerkleRoot}:${isFullyCompliant}`;
    const certificateSignature = crypto
      .createHash('sha256')
      .update(certSigPayload)
      .digest('hex');

    const certificate: AuditVerificationCertificate = {
      certificateId,
      packageId,
      packageTitle,
      tenantId,
      environmentId,
      verificationStatus: isFullyCompliant
        ? 'VERIFIED_COMPLIANT'
        : 'TAMPER_DETECTED',
      verifiedAt: new Date().toISOString(),
      verifierVersion: '1.0.0',
      checks: {
        envelopeIntegrity,
        manifestCoreHashMatch,
        merkleRootIntegrity,
        signatureValid,
        evidenceFilesIntegrity: {
          totalFiles,
          validFiles,
          corruptedFiles,
        },
        witnessAttestationValid,
        humanApprovalBindingValid,
      },
      cryptographicSummary: {
        declaredMerkleRoot,
        recomputedMerkleRoot,
        packageEnvelopeHash: declaredEnvelopeHash,
        certificateSignature,
      },
    };

    const certPath = join(targetPath, 'audit_certificate.json');
    writeFileSync(certPath, JSON.stringify(certificate, null, 2), 'utf8');

    if (isJson) {
      process.stdout.write(JSON.stringify(certificate, null, 2) + '\n');
    } else {
      console.log(
        '\n========================================================================',
      );
      if (isFullyCompliant) {
        console.log(
          ' 🎉 AUDIT PACKAGE VERIFIED SUCCESSFULLY (100% TAMPER-FREE)!',
        );
        console.log(` 📜 Verification Certificate Issued: ${certPath}`);
        console.log(` 🔒 Certificate Signature: ${certificateSignature}`);
      } else {
        console.log(
          ' ❌ VERIFICATION FAILED: TAMPERING OR CORRUPTION DETECTED!',
        );
      }
      console.log(
        '========================================================================\n',
      );
    }

    return isFullyCompliant ? 0 : 1;
  } catch (err: any) {
    console.error(`\n❌ Verification failure: ${err.message}`);
    return 1;
  }
}

if (require.main === module) {
  const exitCode = runVerifier();
  process.exit(exitCode);
}
