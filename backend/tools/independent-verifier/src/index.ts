#!/usr/bin/env node
import { verifyPackageDirectory } from './verify';
import { printReport } from './report/report';
import { loadTrustStore } from './trust/trust-store';

function main() {
  const args = process.argv.slice(2);
  const flag = args.indexOf('--trust-store');
  const trustStorePath = flag >= 0 ? args[flag + 1] : process.env.ZOIKOSHIELD_TRUST_STORE;
  if (args[0] !== 'verify' || !args[1] || (flag >= 0 && !trustStorePath)) {
    console.error('Usage: zoikoshield-verifier verify <path-to-exported-package-directory> --trust-store <file>');
    process.exit(2);
  }

  const dirPath = args[1];
  try {
    const trustStore = trustStorePath ? loadTrustStore(trustStorePath, dirPath) : undefined;
    const result = verifyPackageDirectory(dirPath, { trustStore });
    printReport(result);
    if (result.overallResult === 'FAILED' || result.overallResult === 'UNSUPPORTED_VERSION') process.exit(1);
    process.exit(result.overallResult === 'INCOMPLETE' ? 3 : 0);
  } catch (err) {
    console.error(`Verification could not run: ${(err as Error).message}`);
    process.exit(1);
  }
}

main();
