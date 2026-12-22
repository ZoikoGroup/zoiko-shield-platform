import { readFileSync, realpathSync } from 'fs';
import { isAbsolute, relative, sep } from 'path';

/**
 * Public keys the auditor obtained from ZoikoShield and its witnesses through a
 * channel other than the package being verified. A package's own copies prove
 * only that it agrees with itself.
 */
export interface TrustedKey {
  publicKey: string;
  algorithm: string;
  /** ACTIVE or RETIRED keys verify; anything else is refused. */
  status?: string;
}

export interface TrustStore {
  signingKeys: Array<TrustedKey & { keyId: string }>;
  witnessKeys: Array<TrustedKey & { witnessId: string }>;
}

export function isUsable(key: TrustedKey): boolean {
  return ['ACTIVE', 'RETIRED'].includes((key.status ?? 'ACTIVE').toUpperCase());
}

export function loadTrustStore(path: string, packageDir: string): TrustStore {
  const fromPackage = relative(realpathSync(packageDir), realpathSync(path));
  if (fromPackage !== '..' && !fromPackage.startsWith(`..${sep}`) && !isAbsolute(fromPackage)) {
    throw new Error('Refusing a trust store that sits inside the package it is meant to verify');
  }
  const store = JSON.parse(readFileSync(path, 'utf-8')) as Partial<TrustStore>;
  const complete = (key: Partial<TrustedKey> | undefined, id: unknown) =>
    typeof id === 'string' && typeof key?.publicKey === 'string' && typeof key.algorithm === 'string';
  if (
    !Array.isArray(store.signingKeys) ||
    !Array.isArray(store.witnessKeys) ||
    !store.signingKeys.every((k) => complete(k, k?.keyId)) ||
    !store.witnessKeys.every((k) => complete(k, k?.witnessId))
  ) {
    throw new Error('Trust store needs signingKeys[{keyId,publicKey,algorithm}] and witnessKeys[{witnessId,publicKey,algorithm}]');
  }
  return store as TrustStore;
}
