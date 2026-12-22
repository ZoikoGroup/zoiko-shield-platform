import { mkdtempSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { loadTrustStore } from '../src/trust/trust-store';
import { verifyPackageDirectory } from '../src/verify';
import { newKey, writePackage } from './package-fixture';

/**
 * A package carries its own public keys, so checking a signature against them
 * only shows the package agrees with itself. Origin needs keys the verifier
 * was given separately.
 */
describe('verification is anchored in keys supplied outside the package', () => {
  const signer = newKey('zoiko-signing-1');
  const witnessA = newKey('witness-a');
  const witnessB = newKey('witness-b');
  const trustStore = {
    signingKeys: [signer.trusted()],
    witnessKeys: [witnessA.witnessTrusted(), witnessB.witnessTrusted()],
  };
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'zs-trust-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('verifies a package signed and witnessed by trusted keys', () => {
    writePackage(dir, { signer, witnesses: [witnessA, witnessB] });
    const result = verifyPackageDirectory(dir, { trustStore });
    expect(result.overallResult).toBe('VERIFIED');
    expect(result.signerTrusted).toBe(true);
  });

  it('never reports a package as verified without a trust store', () => {
    writePackage(dir, { signer, witnesses: [witnessA, witnessB] });
    const result = verifyPackageDirectory(dir);
    expect(result.overallResult).toBe('INCOMPLETE');
    expect(result.signerTrusted).toBe(false);
  });

  it('fails a forgery signed with keys the forger generated', () => {
    const forger = newKey('zoiko-signing-1'); // claims the real key id
    writePackage(dir, { signer: forger, witnesses: [witnessA, witnessB] });
    const result = verifyPackageDirectory(dir, { trustStore });
    expect(result.overallResult).toBe('FAILED');
    expect(result.signatureValid).toBe(false);
  });

  it('fails when a witness is not trusted', () => {
    writePackage(dir, { signer, witnesses: [witnessA, newKey('witness-b')] });
    const result = verifyPackageDirectory(dir, { trustStore });
    expect(result.overallResult).toBe('FAILED');
    expect(result.witnessesValid).toBe(false);
  });

  it('does not count one witness twice', () => {
    writePackage(dir, { signer, witnesses: [witnessA, witnessA] });
    const result = verifyPackageDirectory(dir, { trustStore });
    expect(result.witnessAssuranceState).toBe('WITNESS_PARTIAL');
  });

  it('honours revocation in the trust store over the status in the package', () => {
    writePackage(dir, { signer, witnesses: [witnessA, witnessB] });
    const result = verifyPackageDirectory(dir, {
      trustStore: {
        ...trustStore,
        signingKeys: [{ ...signer.trusted(), status: 'REVOKED' }],
      },
    });
    expect(result.overallResult).toBe('FAILED');
  });

  it('refuses a trust store that sits inside the package it verifies', () => {
    const path = join(dir, 'trust.json');
    writeFileSync(path, JSON.stringify(trustStore));
    expect(() => loadTrustStore(path, dir)).toThrow(/inside the package/);
  });
});
