import React from "react";
import Link from "next/link";
import { Shield, ArrowLeft, Lock, KeyRound, Eye, Bug } from "lucide-react";

export const metadata = {
  title: "Security",
  description: "Zoiko Shield security architecture, tenant isolation, cryptographic evidence, and vulnerability disclosure.",
};

const PILLARS = [
  {
    icon: Lock,
    title: "Tenant Isolation & Residency",
    body: "Workspaces enforce strict tenant scoping across API authorization guards, database row-level security policies, and regional storage boundaries so data remains isolated to its provisioned home region.",
  },
  {
    icon: KeyRound,
    title: "Authentication & Least Privilege",
    body: "Supports password + MFA, WebAuthn/FIDO2 passkeys, OIDC/SAML enterprise SSO, role-based access control (RBAC), and time-bound just-in-time privilege elevation with audit trails.",
  },
  {
    icon: Eye,
    title: "Verifiable Evidence & Human Governance",
    body: "Security actions, approvals, and compliance evaluations are recorded in tamper-evident audit logs. High-impact response proposals require dual-control or authorized human approval prior to execution.",
  },
  {
    icon: Bug,
    title: "Coordinated Vulnerability Disclosure",
    body: "Researchers and customers may report suspected vulnerabilities following the coordinated disclosure instructions published at /.well-known/security.txt and the Trust Center disclosure section.",
  },
];

export default function SecurityPage() {
  return (
    <main className="mx-auto max-w-4xl px-6 py-10 space-y-8 text-slate-100">
      <div className="space-y-4">
        <Link
          href="/login"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-cyan-400 hover:underline"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to Sign In
        </Link>
        <div className="flex items-start gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-cyan-500/30 bg-cyan-500/10 text-cyan-400">
            <Shield className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-slate-100">Security Overview</h1>
            <p className="mt-1 text-sm text-slate-400">
              Platform security controls, cryptographic assurance practices, and responsible disclosure.
            </p>
          </div>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {PILLARS.map(({ icon: Icon, title, body }) => (
          <section
            key={title}
            className="rounded-2xl border border-line bg-raised p-5 space-y-2.5"
          >
            <div className="flex items-center gap-2 text-cyan-400">
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <h2 className="text-base font-semibold text-slate-100">{title}</h2>
            </div>
            <p className="text-sm leading-relaxed text-slate-300">{body}</p>
          </section>
        ))}
      </div>

      <section className="rounded-2xl border border-line bg-surface p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-100">Live Service Status &amp; Trust Artifacts</h2>
          <p className="text-xs text-slate-400">
            Check current component health, approved assurance claims, and disclosure policies on the Trust Center.
          </p>
        </div>
        <Link
          href="/trust"
          className="inline-flex shrink-0 items-center justify-center rounded-lg border border-cyan-500/40 bg-cyan-950/40 px-4 py-2 text-xs font-semibold text-cyan-300 hover:bg-cyan-950/70"
        >
          Open Trust Center
        </Link>
      </section>

      <section className="rounded-2xl border border-line bg-surface p-5 space-y-2 text-sm text-slate-300">
        <h2 className="text-base font-semibold text-slate-100">Related Resources</h2>
        <div className="flex flex-wrap gap-4 pt-1 text-xs font-medium text-cyan-400">
          <Link href="/privacy" className="hover:underline">Privacy Policy</Link>
          <Link href="/terms" className="hover:underline">Terms of Service</Link>
          <Link href="/accessibility" className="hover:underline">Accessibility Statement</Link>
          <Link href="/trust#vulnerability-disclosure" className="hover:underline">Vulnerability Disclosure</Link>
          <Link href="/help" className="hover:underline">Help &amp; Documentation</Link>
        </div>
      </section>
    </main>
  );
}
