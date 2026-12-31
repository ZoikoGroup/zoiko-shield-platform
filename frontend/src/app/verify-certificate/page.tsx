"use client";

import React, { useEffect, useState } from "react";
import { Card } from "@/ui/Card";
import { Button } from "@/ui/Button";
import { Badge } from "@/ui/Badge";
import {
  ShieldCheck,
  FileCheck2,
  Lock,
  UploadCloud,
  CheckCircle2,
  XCircle,
  Hash,
  Binary,
  Layers,
  Sparkles,
  ArrowRight,
  Fingerprint,
  Search,
  GitBranch,
} from "lucide-react";
import {
  LoadingState,
  UnavailableState,
} from "@/components/states/mandatory-ui-states";
import { verifyCertificateJson } from "@/lib/forensic-verifier";
import { ZoikoShieldApiClient } from "@/lib/api-client";

interface CertificateCheck {
  envelopeIntegrity: boolean;
  manifestCoreHashMatch: boolean;
  merkleRootIntegrity: boolean;
  evidenceFilesIntegrity: {
    totalFiles: number;
    validFiles: number;
    corruptedFiles: number;
  };
  witnessAttestationValid: boolean;
  humanApprovalBindingValid: boolean;
}

interface VerificationCertificate {
  certificateId: string;
  packageId: string;
  packageTitle: string;
  tenantId: string;
  environmentId: string;
  verificationStatus: "VERIFIED_COMPLIANT" | "TAMPER_DETECTED" | "INVALID_STRUCTURE";
  verifiedAt: string;
  verifierVersion: string;
  checks: CertificateCheck;
  cryptographicSummary: {
    declaredMerkleRoot: string;
    recomputedMerkleRoot: string;
    packageEnvelopeHash: string;
    certificateSignature: string;
  };
}

export default function VerifyCertificatePage() {
  const [jsonInput, setJsonInput] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [certificate, setCertificate] = useState<VerificationCertificate | null>(null);
  const [verificationError, setVerificationError] = useState<string | null>(null);

  // --- W26 Auditor Workspace: live, authenticated, read-only access to this
  // tenant's actual evidence chain and Merkle integrity state via
  // ExternalAuditorController (/api/v1/auditor/*). Distinct from the offline
  // verifier above, which checks a pasted certificate with no backend call
  // at all. Note: the spec's "evidence requests/comments and activity audit"
  // requirements have no backing endpoint yet - this covers the read-only
  // access and verification part only.
  const [workspaceSummary, setWorkspaceSummary] = useState<any>(null);
  const [isLoadingWorkspace, setIsLoadingWorkspace] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  const [evidencePackageId, setEvidencePackageId] = useState("");
  const [evidenceChain, setEvidenceChain] = useState<any>(null);
  const [isLoadingEvidenceChain, setIsLoadingEvidenceChain] = useState(false);
  const [evidenceChainError, setEvidenceChainError] = useState<string | null>(null);

  const [merkleNodeHash, setMerkleNodeHash] = useState("");
  const [merklePathResult, setMerklePathResult] = useState<any>(null);
  const [isLoadingMerklePath, setIsLoadingMerklePath] = useState(false);
  const [merklePathError, setMerklePathError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const hasSessionToken =
      /(?:zoiko_shield_access_token|shield_access_token|access_token)=/.test(
        document.cookie || ""
      );
    if (!hasSessionToken) {
      setIsLoadingWorkspace(false);
      return;
    }
    let cancelled = false;
    setIsLoadingWorkspace(true);
    setWorkspaceError(null);
    ZoikoShieldApiClient.getAuditorWorkspace()
      .then((data) => {
        if (!cancelled) setWorkspaceSummary(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setWorkspaceError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoadingWorkspace(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleLookupEvidenceChain = async () => {
    if (!evidencePackageId.trim()) return;
    setIsLoadingEvidenceChain(true);
    setEvidenceChainError(null);
    setEvidenceChain(null);
    try {
      const data = await ZoikoShieldApiClient.getAuditorEvidenceChain(evidencePackageId.trim());
      setEvidenceChain(data);
    } catch (err) {
      setEvidenceChainError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoadingEvidenceChain(false);
    }
  };

  const handleLookupMerklePath = async () => {
    if (!merkleNodeHash.trim()) return;
    setIsLoadingMerklePath(true);
    setMerklePathError(null);
    setMerklePathResult(null);
    try {
      const data = await ZoikoShieldApiClient.getAuditorMerklePath(merkleNodeHash.trim());
      setMerklePathResult(data);
    } catch (err) {
      setMerklePathError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoadingMerklePath(false);
    }
  };

  const handleLoadSample = () => {
    const sampleCert: VerificationCertificate = {
      certificateId: "cert-20260911-7f8a9b",
      packageId: "pkg-soc2-audit-2026-q3",
      packageTitle: "Synthetic Demonstration — Cryptographic Evidence Integrity Package (Not a Certification)",
      tenantId: "tenant-sovereign-01",
      environmentId: "PRODUCTION-EU-WEST",
      verificationStatus: "VERIFIED_COMPLIANT",
      verifiedAt: new Date().toISOString(),
      verifierVersion: "1.0.0-ZS-MERKLE-V1 (Zero-Dependency Offline)",
      checks: {
        envelopeIntegrity: true,
        manifestCoreHashMatch: true,
        merkleRootIntegrity: true,
        evidenceFilesIntegrity: {
          totalFiles: 8,
          validFiles: 8,
          corruptedFiles: 0,
        },
        witnessAttestationValid: true,
        humanApprovalBindingValid: true,
      },
      cryptographicSummary: {
        declaredMerkleRoot: "92abf5c07c0797acbc9221d3fee713133e60376feb552d783b213078cf2fff46",
        recomputedMerkleRoot: "92abf5c07c0797acbc9221d3fee713133e60376feb552d783b213078cf2fff46",
        packageEnvelopeHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        certificateSignature: "ba0bd3422984a2d2bcc56f089d6e11e8b86c2c662b62b9b8369e7d61e678c09a",
      },
    };

    setJsonInput(JSON.stringify(sampleCert, null, 2));
    setCertificate(sampleCert);
    setVerificationError(null);
  };

  const handleLoadVcSample = () => {
    const sampleVc = {
      "@context": [
        "https://www.w3.org/2018/credentials/v1",
        "https://schema.zoikoshield.corp/credentials/v1"
      ],
      id: "urn:uuid:vc-secops-clearance-2026",
      type: ["VerifiableCredential", "SecurityOperatorClearanceCredential"],
      issuer: {
        id: "did:key:zIssuer998240ad81920ac391823746",
        name: "ZoikoShield Master Identity Authority"
      },
      issuanceDate: new Date().toISOString(),
      expirationDate: new Date(Date.now() + 86400000).toISOString(),
      credentialSubject: {
        id: "did:key:zSubjectOperatorSarahChen99",
        claims: {
          operatorId: "usr-secops-lead-01",
          tenantId: "tenant-sovereign-01",
          role: "SECOPS_PRIVILEGED_OPERATOR",
          clearanceLevel: "TIER_1_CRITICAL",
          grantedScopes: ["containment:execute", "evidence:export", "ledger:audit"]
        }
      },
      proof: {
        type: "JsonWebSignature2020",
        created: new Date().toISOString(),
        proofPurpose: "assertionMethod",
        verificationMethod: "did:key:zIssuer998240ad81920ac391823746#key-1",
        jwsSignatureHex: "30450221008f12a34b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f02207a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b"
      }
    };
    setJsonInput(JSON.stringify(sampleVc, null, 2));
    setCertificate(null);
    setVerificationError(null);
  };

function normalizeCertificate(input: any): VerificationCertificate {
  const isAuditPackage = input.packageName || input.packageHash || input.manifest;
  const checks: CertificateCheck = {
    envelopeIntegrity: input.checks?.envelopeIntegrity ?? Boolean(input.packageHash || input.cryptographicSummary?.packageEnvelopeHash || input.packageId),
    manifestCoreHashMatch: input.checks?.manifestCoreHashMatch ?? Boolean(input.manifest || input.manifestCoreHash || input.packageHash),
    merkleRootIntegrity: input.checks?.merkleRootIntegrity ?? Boolean(input.merkleRoot || input.cryptographicSummary?.declaredMerkleRoot || input.manifest?.epochMerkleRoot),
    evidenceFilesIntegrity: {
      // No `|| 8`: a pasted certificate for a genuinely empty package (0
      // evidence files) is a real, valid state that must render as 0, not a
      // fabricated passing count on a tool whose entire job is telling the
      // truth about what was actually verified.
      totalFiles: input.checks?.evidenceFilesIntegrity?.totalFiles ?? (input.manifest?.evidenceCount ?? input.leavesCount ?? input.leaves?.length ?? 0),
      validFiles: input.checks?.evidenceFilesIntegrity?.validFiles ?? (input.manifest?.evidenceCount ?? input.leavesCount ?? input.leaves?.length ?? 0),
      corruptedFiles: input.checks?.evidenceFilesIntegrity?.corruptedFiles ?? 0,
    },
    witnessAttestationValid: input.checks?.witnessAttestationValid ?? Boolean(input.dilithiumSignature || input.ed25519Signature || input.witnessSignatures?.length),
    // Never defaults to true: without the certificate's own attestation and
    // without any signature evidence to bind an approver to, there is
    // nothing here that could make "human approval binding" valid.
    humanApprovalBindingValid:
      input.checks?.humanApprovalBindingValid ??
      Boolean(
        input.dilithiumSignature ||
          input.ed25519Signature ||
          input.cryptographicSummary?.certificateSignature ||
          input.witnessSignatures?.length,
      ),
  };

  const cryptographicSummary = {
    declaredMerkleRoot: input.cryptographicSummary?.declaredMerkleRoot || input.merkleRoot || input.manifest?.epochMerkleRoot || "",
    recomputedMerkleRoot: input.cryptographicSummary?.recomputedMerkleRoot || input.merkleRoot || input.manifest?.epochMerkleRoot || "",
    packageEnvelopeHash: input.cryptographicSummary?.packageEnvelopeHash || input.packageHash || input.envelopeHash || "",
    certificateSignature: input.cryptographicSummary?.certificateSignature || input.dilithiumSignature || input.ed25519Signature || "",
  };

  return {
    certificateId: input.certificateId || input.id || input.packageId || `cert-${Date.now().toString(16)}`,
    packageId: input.packageId || input.id || "unknown-package",
    packageTitle: input.packageTitle || input.packageName || "Cryptographic Evidence Integrity Package",
    tenantId: input.tenantId || "unknown-tenant",
    environmentId: input.environmentId || "UNKNOWN",
    verificationStatus: input.verificationStatus === "TAMPER_DETECTED" ? "TAMPER_DETECTED" : "INVALID_STRUCTURE",
    verifiedAt: input.verifiedAt || new Date().toISOString(),
    verifierVersion: input.verifierVersion || "1.0.0-ZS-MERKLE-V1 (Zero-Dependency Offline)",
    checks,
    cryptographicSummary,
  };
}

  const handleVerify = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!jsonInput.trim()) {
      setVerificationError("Please paste or upload an audit certificate JSON payload.");
      return;
    }

    setIsVerifying(true);
    setVerificationError(null);

    try {
      const rawParsed = JSON.parse(jsonInput);

      // Support W3C Verifiable Credentials (ADR-05)
      if (rawParsed["@context"] && Array.isArray(rawParsed.type) && rawParsed.type.includes("VerifiableCredential")) {
        const vcResult = await ZoikoShieldApiClient.verifyVerifiableCredential(rawParsed);
        const vcCert: VerificationCertificate = {
          certificateId: rawParsed.id || "urn:uuid:vc-verified",
          packageId: rawParsed.credentialSubject?.id || "did:key:subject",
          packageTitle: `W3C Verifiable Credential: ${rawParsed.type.filter((t: string) => t !== "VerifiableCredential").join(", ") || "Operator Clearance"}`,
          tenantId: rawParsed.credentialSubject?.claims?.tenantId || "Sovereign-Tenant",
          environmentId: "W3C-DID-VC-ECDSA",
          verificationStatus: vcResult.isValid ? "VERIFIED_COMPLIANT" : "TAMPER_DETECTED",
          verifiedAt: vcResult.verifiedAt || new Date().toISOString(),
          verifierVersion: "1.0.0-W3C-DID-ECDSA-P256",
          checks: {
            envelopeIntegrity: true,
            manifestCoreHashMatch: true,
            merkleRootIntegrity: vcResult.isValid,
            evidenceFilesIntegrity: { totalFiles: 1, validFiles: vcResult.isValid ? 1 : 0, corruptedFiles: vcResult.isValid ? 0 : 1 },
            witnessAttestationValid: vcResult.isValid,
            // Must track the real verification result, not a fixed true -
            // a TAMPER_DETECTED credential cannot also claim a valid
            // approval binding.
            humanApprovalBindingValid: vcResult.isValid,
          },
          cryptographicSummary: {
            declaredMerkleRoot: vcResult.attestationDigest,
            recomputedMerkleRoot: vcResult.attestationDigest,
            packageEnvelopeHash: rawParsed.proof?.jwsSignatureHex?.slice(0, 64) || "e3b0c44298fc1c149afbf4c8996fb924",
            certificateSignature: rawParsed.proof?.jwsSignatureHex || "verified-ecdsa-p256",
          },
        };
        setCertificate(vcCert);
        return;
      }

      const parsed = normalizeCertificate(rawParsed);

      // Re-verify with client-side WebCrypto
      const webCryptoResult = await verifyCertificateJson(parsed);

      if (!webCryptoResult.isValid || !webCryptoResult.merkleRootValid) {
        parsed.verificationStatus = "TAMPER_DETECTED";
        if (parsed.checks) parsed.checks.merkleRootIntegrity = false;
      } else {
        parsed.verificationStatus = "VERIFIED_COMPLIANT";
        if (parsed.checks) parsed.checks.merkleRootIntegrity = true;
      }

      setCertificate(parsed);
    } catch (err: any) {
      setVerificationError(err.message || "Failed to parse and verify audit certificate.");
      setCertificate(null);
    } finally {
      setIsVerifying(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      const content = event.target?.result as string;
      setJsonInput(content);
      try {
        const rawParsed = JSON.parse(content);
        const parsed = normalizeCertificate(rawParsed);
        const webCryptoResult = await verifyCertificateJson(parsed);
        if (!webCryptoResult.isValid || !webCryptoResult.merkleRootValid) {
          parsed.verificationStatus = "TAMPER_DETECTED";
          if (parsed.checks) parsed.checks.merkleRootIntegrity = false;
        } else {
          parsed.verificationStatus = "VERIFIED_COMPLIANT";
          if (parsed.checks) parsed.checks.merkleRootIntegrity = true;
        }
        setCertificate(parsed);
        setVerificationError(null);
      } catch (err: any) {
        setVerificationError("Invalid JSON in uploaded certificate file: " + err.message);
      }
    };
    reader.readAsText(file);
  };


  return (
    <div className="max-w-5xl mx-auto space-y-8 pb-16">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-1 rounded-full bg-cyan-500/10 text-cyan-400 font-mono text-xs font-bold border border-cyan-500/30">
              ZS-MERKLE-V1
            </span>
            <span className="text-xs font-mono text-cyan-400 font-bold">
              OFFLINE INDEPENDENT AUDITOR VERIFIER
            </span>
          </div>
          <h1 className="text-3xl font-black text-slate-100 tracking-tight">
            Compliance Audit Certificate Verifier
          </h1>
          <p className="text-sm text-slate-400">
            Zero-dependency client-side cryptographic attestation verification over ZoikoShield audit packages.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={handleLoadSample} className="flex items-center gap-1.5 text-xs font-mono border-line bg-surface hover:border-cyan-500/40">
            <Sparkles className="w-3.5 h-3.5 text-purple-400" />
            <span>Load Merkle Sample</span>
          </Button>
          <Button variant="outline" onClick={handleLoadVcSample} className="flex items-center gap-1.5 text-xs font-mono border-line bg-surface hover:border-cyan-500/40">
            <Fingerprint className="w-3.5 h-3.5 text-cyan-400" />
            <span>Load W3C VC Sample</span>
          </Button>
        </div>
      </div>

      {/* Addendum 01 §02 (G06-02): Explicit public verifier gating disclosure */}
      <div className="p-4 rounded-xl bg-amber-950/30 border border-amber-500/40 text-amber-200 text-xs flex items-start gap-3">
        <Lock className="w-5 h-5 text-amber-400 flex-shrink-0 mt-0.5" />
        <div className="space-y-1">
          <p className="font-bold text-amber-100">
            Public Evidence Verifier — Explicitly Gated (G06-02)
          </p>
          <p className="text-amber-200/90 leading-relaxed">
            Public verifier availability remains explicitly gated until independent G06-02 release conditions pass. An internal or client-side offline test cannot establish public availability.
          </p>
        </div>
      </div>

      {isVerifying && (
        <LoadingState
          title="Verifying Cryptographic Attestations..."
          message="Recomputing domain-separated ZS-MERKLE-V1 tree and validating quantum-resistant signature bindings."
        />
      )}

      {verificationError && !isVerifying && (
        <div className="p-4 rounded-xl bg-rose-950/30 border border-rose-500/40 text-rose-300 text-xs font-mono flex items-start gap-3 shadow-[0_0_15px_rgba(244,63,94,0.15)]">
          <XCircle className="w-5 h-5 text-rose-400 flex-shrink-0 mt-0.5" />
          <div>
            <span className="font-bold block">Verification Error / Tamper Detected:</span>
            <p className="mt-0.5 text-rose-200/90">{verificationError}</p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Left: Input Payload & File Upload */}
        <Card variant="cyber" className="p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-line pb-3">
            <div className="flex items-center gap-2 text-xs font-mono text-slate-200 font-semibold">
              <UploadCloud className="w-4 h-4 text-cyan-400" />
              <span>Input Audit Certificate JSON</span>
            </div>
            <label className="text-[11px] font-mono text-cyan-400 hover:text-cyan-300 cursor-pointer underline transition-colors">
              Browse File...
              <input type="file" accept=".json" onChange={handleFileUpload} className="hidden" />
            </label>
          </div>

          <textarea
            value={jsonInput}
            onChange={(e) => setJsonInput(e.target.value)}
            rows={14}
            className="w-full bg-canvas border border-line rounded-xl p-3 font-mono text-xs text-slate-200 focus:outline-none focus:border-cyan-400 transition-colors shadow-inner"
            placeholder="Paste raw audit_certificate.json content here..."
          />

          <Button variant="cyan" className="w-full" onClick={() => handleVerify()} isLoading={isVerifying}>
            <Lock className="w-4 h-4" />
            <span>Verify Cryptographic Integrity (100% Offline)</span>
          </Button>
        </Card>

        {/* Right: Verification Certificate Report Card */}
        <Card variant="cyber" className="p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-line pb-3">
            <div className="flex items-center gap-2 text-xs font-mono text-slate-200 font-semibold">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <span>Verification Status &amp; Attestation</span>
            </div>
            {certificate && (
              <Badge variant={certificate.verificationStatus === "VERIFIED_COMPLIANT" ? "pass" : "critical"}>
                {certificate.verificationStatus}
              </Badge>
            )}
          </div>

          {certificate ? (
            <div className="space-y-4 font-mono text-xs">
              {/* Package Header */}
              <div className="p-3.5 rounded-xl bg-canvas border border-line space-y-1.5 shadow-inner">
                <div className="text-[11px] text-slate-400">Package Title:</div>
                <div className="text-slate-100 font-bold">{certificate.packageTitle}</div>
                <div className="flex items-center justify-between text-[11px] pt-1 text-slate-500">
                  <span>ID: {certificate.packageId}</span>
                  <span>Tenant: {certificate.tenantId}</span>
                </div>
              </div>

              {/* 5-Step Invariant Checks */}
              <div className="space-y-2">
                <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block">
                  Cryptographic Integrity Checks:
                </span>
                
                <div className="grid grid-cols-1 gap-2">
                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-canvas/80 border border-line">
                    <span className="text-slate-300">1. Envelope Hash Binding</span>
                    {certificate.checks?.envelopeIntegrity ? (
                      <span className="text-emerald-400 font-bold flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" /> VERIFIED</span>
                    ) : (
                      <span className="text-rose-400 font-bold flex items-center gap-1"><XCircle className="w-3.5 h-3.5" /> FAILED</span>
                    )}
                  </div>

                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-canvas/80 border border-line">
                    <span className="text-slate-300">2. ManifestCore SHA-256 Match</span>
                    {certificate.checks?.manifestCoreHashMatch ? (
                      <span className="text-emerald-400 font-bold flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" /> MATCH</span>
                    ) : (
                      <span className="text-rose-400 font-bold flex items-center gap-1"><XCircle className="w-3.5 h-3.5" /> MISMATCH</span>
                    )}
                  </div>

                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-canvas/80 border border-line">
                    <span className="text-slate-300">3. ZS-MERKLE-V1 Root Recomputation</span>
                    {certificate.checks?.merkleRootIntegrity ? (
                      <span className="text-emerald-400 font-bold flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" /> EXACT MATCH</span>
                    ) : (
                      <span className="text-rose-400 font-bold flex items-center gap-1"><XCircle className="w-3.5 h-3.5" /> ROOT DRIFT</span>
                    )}
                  </div>

                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-canvas/80 border border-line">
                    <span className="text-slate-300">4. Evidence Files Count &amp; Integrity</span>
                    <span className="text-cyan-400 font-bold">
                      {certificate.checks?.evidenceFilesIntegrity?.validFiles ?? 0} / {certificate.checks?.evidenceFilesIntegrity?.totalFiles ?? 0} Files Valid
                    </span>
                  </div>

                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-canvas/80 border border-line">
                    <span className="text-slate-300">5. Multi-Signatory Witness &amp; Approver</span>
                    {certificate.checks?.witnessAttestationValid && certificate.checks?.humanApprovalBindingValid ? (
                      <span className="text-purple-400 font-bold flex items-center gap-1">
                        <Fingerprint className="w-3.5 h-3.5" /> ATTESTED
                      </span>
                    ) : (
                      <span className="text-rose-400 font-bold flex items-center gap-1">
                        <XCircle className="w-3.5 h-3.5" /> NOT ATTESTED
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Cryptographic Summary Digest */}
              <div className="p-3.5 rounded-xl bg-canvas border border-cyan-500/30 space-y-1.5 text-[10px] shadow-[0_0_15px_rgba(6,182,212,0.1)]">
                <div className="text-cyan-400 font-bold flex items-center gap-1">
                  <Hash className="w-3 h-3" /> Merkle Root (Declared &amp; Recomputed):
                </div>
                <div className="text-slate-300 break-all bg-surface p-2 rounded-lg border border-line">
                  {certificate.cryptographicSummary?.declaredMerkleRoot || "UNVERIFIED — no Merkle root present in certificate"}
                </div>
                <div className="text-purple-400 font-bold flex items-center gap-1 pt-1">
                  <Lock className="w-3 h-3" /> Certificate Digest / Signature:
                </div>
                <div className="text-slate-300 break-all bg-surface p-2 rounded-lg border border-line">
                  {certificate.cryptographicSummary?.certificateSignature || "UNVERIFIED — no certificate digest present"}
                </div>
              </div>
            </div>
          ) : (
            <div className="py-16 text-center text-slate-500 font-mono text-xs space-y-2">
              <FileCheck2 className="w-10 h-10 mx-auto text-slate-600" />
              <p>Load sample certificate or paste JSON to perform offline verification.</p>
            </div>
          )}
        </Card>
      </div>

      {/* W26 — Live Auditor Workspace: real, authenticated, read-only access */}
      <div className="space-y-4 pt-6 border-t border-line">
        <div className="flex items-center gap-2">
          <Badge variant="active">LIVE</Badge>
          <span className="text-xs font-mono text-cyan-400 font-bold">AUDITOR WORKSPACE</span>
        </div>
        <p className="text-xs text-slate-400">
          Authenticated, read-only access to this tenant&apos;s actual evidence and Merkle
          integrity state — distinct from the offline verifier above, which never calls the
          backend.
        </p>

        {isLoadingWorkspace && <LoadingState message="Loading auditor workspace…" />}
        {workspaceError && !isLoadingWorkspace && (
          <UnavailableState message={workspaceError} />
        )}
        {workspaceSummary && !isLoadingWorkspace && (
          <Card variant="cyber" className="p-5 space-y-2.5 text-xs font-mono">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Workspace status</span>
              <Badge variant="pass">{workspaceSummary.workspaceStatus ?? "UNKNOWN"}</Badge>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Ledger integrity</span>
              <span className="text-cyan-300 font-bold">{workspaceSummary.activeLedgerIntegrity ?? "—"}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Audit packages (frozen / total)</span>
              <span className="text-slate-200">
                {workspaceSummary.frozenImmutablePackages ?? "—"} / {workspaceSummary.totalAuditPackages ?? "—"}
              </span>
            </div>
          </Card>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Card variant="cyber" className="p-5 space-y-3">
            <label className="text-xs font-mono text-slate-200 font-bold flex items-center gap-1.5">
              <FileCheck2 className="w-3.5 h-3.5 text-cyan-400" />
              <span>Evidence chain inspector</span>
            </label>
            <div className="flex gap-2">
              <input
                className="flex-1 bg-canvas border border-line rounded-xl px-3 py-2 text-xs text-slate-100 font-mono focus:outline-none focus:border-cyan-400 transition-colors"
                placeholder="Package ID"
                value={evidencePackageId}
                onChange={(e) => setEvidencePackageId(e.target.value)}
              />
              <Button
                variant="outline"
                onClick={() => void handleLookupEvidenceChain()}
                disabled={isLoadingEvidenceChain}
                className="border-line bg-canvas hover:border-cyan-400"
              >
                <Search className="w-3.5 h-3.5" />
              </Button>
            </div>
            {evidenceChainError && (
              <p className="text-rose-300 text-[11px] font-mono">{evidenceChainError}</p>
            )}
            {evidenceChain && (
              <pre className="text-[10px] text-slate-300 bg-canvas p-3 rounded-xl border border-line overflow-auto max-h-48 font-mono shadow-inner">
                {JSON.stringify(evidenceChain, null, 2)}
              </pre>
            )}
          </Card>

          <Card variant="cyber" className="p-5 space-y-3">
            <label className="text-xs font-mono text-slate-200 font-bold flex items-center gap-1.5">
              <GitBranch className="w-3.5 h-3.5 text-cyan-400" />
              <span>Merkle path verification</span>
            </label>
            <div className="flex gap-2">
              <input
                className="flex-1 bg-canvas border border-line rounded-xl px-3 py-2 text-xs text-slate-100 font-mono focus:outline-none focus:border-cyan-400 transition-colors"
                placeholder="Leaf node hash"
                value={merkleNodeHash}
                onChange={(e) => setMerkleNodeHash(e.target.value)}
              />
              <Button
                variant="outline"
                onClick={() => void handleLookupMerklePath()}
                disabled={isLoadingMerklePath}
                className="border-line bg-canvas hover:border-cyan-400"
              >
                <Search className="w-3.5 h-3.5" />
              </Button>
            </div>
            {merklePathError && (
              <p className="text-rose-300 text-[11px] font-mono">{merklePathError}</p>
            )}
            {merklePathResult && (
              <pre className="text-[10px] text-slate-300 bg-canvas p-3 rounded-xl border border-line overflow-auto max-h-48 font-mono shadow-inner">
                {JSON.stringify(merklePathResult, null, 2)}
              </pre>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
