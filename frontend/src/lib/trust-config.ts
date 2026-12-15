/**
 * Config-driven Public Trust helpers (W05, W07, W08).
 * Ensures no hosting subprocessor, deferred framework, or connector count is hardcoded
 * without an explicit configuration or registry source.
 */

export interface ConfiguredSubprocessor {
  name: string;
  role: string;
  region: string;
  source: string;
}

/**
 * W05: Builds the hosting & subprocessor list strictly from configuration
 * (`NEXT_PUBLIC_HOSTING_SUBPROCESSORS_JSON`). Returns an empty array when
 * unconfigured so no hardcoded AWS/Okta/CrowdStrike processor is ever shown.
 */
export function getConfiguredSubprocessors(): ConfiguredSubprocessor[] {
  const raw = process.env.NEXT_PUBLIC_HOSTING_SUBPROCESSORS_JSON;
  if (!raw || !raw.trim()) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is ConfiguredSubprocessor =>
          Boolean(item) &&
          typeof item.name === "string" &&
          typeof item.role === "string" &&
          typeof item.region === "string",
      )
      .map((item) => ({
        name: item.name,
        role: item.role,
        region: item.region,
        source: typeof item.source === "string" ? item.source : "Configured DPA",
      }));
  } catch {
    return [];
  }
}

export type ReleaseFrameworkCode =
  | "SOC2"
  | "ISO27001"
  | "DORA"
  | "NIS2"
  | "PCI_DSS"
  | "HIPAA";

const DEFAULT_ENABLED_FRAMEWORKS: ReleaseFrameworkCode[] = ["SOC2", "ISO27001"];

/**
 * W07: Returns only the frameworks enabled for the current release scope.
 * DORA, NIS2, PCI_DSS, and HIPAA are disabled by default unless explicitly
 * enabled via `NEXT_PUBLIC_ENABLED_FRAMEWORKS`.
 */
export function getEnabledFrameworks(): ReleaseFrameworkCode[] {
  const raw = process.env.NEXT_PUBLIC_ENABLED_FRAMEWORKS;
  if (!raw || !raw.trim()) {
    return [...DEFAULT_ENABLED_FRAMEWORKS];
  }
  const allowed = new Set<ReleaseFrameworkCode>([
    "SOC2",
    "ISO27001",
    "DORA",
    "NIS2",
    "PCI_DSS",
    "HIPAA",
  ]);
  const parsed = raw
    .split(",")
    .map((s) => s.trim().toUpperCase() as ReleaseFrameworkCode)
    .filter((s) => allowed.has(s));
  return parsed.length > 0 ? parsed : [...DEFAULT_ENABLED_FRAMEWORKS];
}

export function isFrameworkEnabled(code: ReleaseFrameworkCode): boolean {
  return getEnabledFrameworks().includes(code);
}

export interface ConnectorCatalogueMeta {
  code: string;
  name: string;
  availability: "SUPPORTED_READ_ONLY" | "GOVERNED_APPROVAL_REQUIRED" | "BETA";
  permissionMode: "READ_ONLY" | "READ_ONLY_PLUS_GOVERNED_ACTION";
  version: string;
  testedDate: string;
}

/**
 * W08: Canonical connector metadata exposing availability, permission mode,
 * version, and tested date per connector. All UI counts must derive from `.length`.
 */
export const CONNECTOR_CATALOGUE_METADATA: ConnectorCatalogueMeta[] = [
  {
    code: "Az",
    name: "Azure Monitor",
    availability: "SUPPORTED_READ_ONLY",
    permissionMode: "READ_ONLY",
    version: "1.0.0",
    testedDate: "2026-12-14",
  },
  {
    code: "GH",
    name: "GitHub",
    availability: "SUPPORTED_READ_ONLY",
    permissionMode: "READ_ONLY",
    version: "1.0.0",
    testedDate: "2026-12-14",
  },
  {
    code: "WH",
    name: "Generic Webhook",
    availability: "SUPPORTED_READ_ONLY",
    permissionMode: "READ_ONLY",
    version: "1.0.0",
    testedDate: "2026-12-14",
  },
  {
    code: "CL",
    name: "Cloud Logs",
    availability: "BETA",
    permissionMode: "READ_ONLY",
    version: "0.9.0",
    testedDate: "2026-12-14",
  },
  {
    code: "OK",
    name: "Okta Identity",
    availability: "SUPPORTED_READ_ONLY",
    permissionMode: "READ_ONLY",
    version: "1.0.0",
    testedDate: "2026-12-14",
  },
];

export function getConnectorCatalogueMetadata(): ConnectorCatalogueMeta[] {
  return CONNECTOR_CATALOGUE_METADATA;
}
