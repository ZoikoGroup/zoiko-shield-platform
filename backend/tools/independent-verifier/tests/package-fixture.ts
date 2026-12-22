import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { createHash, generateKeyPairSync, sign } from 'crypto';
import { hashCanonicalJson } from '../src/hashing/hash';

const sha256 = (buf: Buffer) => createHash('sha256').update(buf).digest();
const leaf = (value: string) =>
  sha256(Buffer.concat([Buffer.from([0]), Buffer.from(value)]));

export function newKey(id: string) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  return {
    id,
    pem,
    sign: (value: string) =>
      sign(null, Buffer.from(value), privateKey).toString('hex'),
    trusted: () => ({
      keyId: id,
      publicKey: pem,
      algorithm: 'Ed25519',
      status: 'ACTIVE',
    }),
    witnessTrusted: () => ({
      witnessId: id,
      publicKey: pem,
      algorithm: 'Ed25519',
      status: 'ACTIVE',
    }),
  };
}

type Key = ReturnType<typeof newKey>;

/** A complete, self-consistent package: what an honest export or a forger produces. */
export function writePackage(
  dir: string,
  { signer, witnesses }: { signer: Key; witnesses: Key[] },
) {
  const bytes = JSON.stringify({ mfaEnforced: true });
  const contentHash = createHash('sha256').update(bytes).digest('hex');
  const entry = {
    tenantId: 't1',
    sequence: 1,
    evidenceId: 'e1',
    previousEntryHash: null,
    evidenceMetadata: { contentHash },
  };
  const ledgerHeadHash = hashCanonicalJson(entry).contentHash;
  const core = {
    tenantId: 't1',
    scope: {},
    period: {},
    schemaBundle: { id: 'zs-audit-package-manifest-v1', hash: 'x' },
    frameworkVersions: [],
    mappingVersions: [],
    evidenceIndex: [
      { evidenceId: 'e1', contentHash, integrityState: 'VERIFIED' },
    ],
    ledgerEntries: [{ ...entry, entryHash: ledgerHeadHash }],
    evaluationIndex: [],
    assessmentIndex: [],
    riskIndex: [],
    exceptionIndex: [],
    knownGaps: [],
    limitations: [],
    verifierProfile: { treeProfile: 'ZS-MERKLE-V1' },
    exportMetadata: {},
  };
  const manifestCoreHash = hashCanonicalJson(core).contentHash;
  const leaves = [leaf(ledgerHeadHash), leaf(manifestCoreHash)];
  const merkleRoot = sha256(
    Buffer.concat([Buffer.from([1]), ...leaves]),
  ).toString('hex');

  const manifest = {
    ...core,
    proofEnvelope: {
      checkpoint: {
        ledgerHeadHash,
        manifestCoreHash,
        merkleRoot,
        treeProfile: 'ZS-MERKLE-V1',
      },
      merkleRoot,
      proofsByLeafIndex: {
        '0': [{ siblingHash: leaves[1].toString('hex'), position: 'RIGHT' }],
        '1': [{ siblingHash: leaves[0].toString('hex'), position: 'LEFT' }],
      },
      signature: signer.sign(merkleRoot),
      signingKey: {
        keyId: signer.id,
        publicKey: signer.pem,
        algorithm: 'Ed25519',
        status: 'ACTIVE',
      },
      witnessReceipts: witnesses.map((witness) => {
        const receiptHash = createHash('sha256')
          .update(`${witness.id}.${merkleRoot}`)
          .digest('hex');
        return {
          witnessId: witness.id,
          witnessType: 'HTTP',
          receiptHash,
          signature: witness.sign(receiptHash),
          publicKey: witness.pem,
          algorithm: 'Ed25519',
          status: 'RECEIVED',
        };
      }),
    },
    auditPackageApproval: { approverId: 'approver-1', manifestCoreHash },
  };

  mkdirSync(join(dir, 'evidence'), { recursive: true });
  writeFileSync(join(dir, 'evidence', 'e1.json'), bytes);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
  writeFileSync(
    join(dir, 'envelope.json'),
    JSON.stringify({
      packageId: 'pkg-1',
      packageVersion: 1,
      packageEnvelopeHash: hashCanonicalJson(manifest).contentHash,
    }),
  );
}
