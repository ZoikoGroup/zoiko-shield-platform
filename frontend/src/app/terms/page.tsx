import React from "react";
import Link from "next/link";
import { FileText, ArrowLeft, CheckCircle2, Scale, ShieldAlert, Ban } from "lucide-react";

export const metadata = {
  title: "Terms of Service",
  description: "Terms governing authorized access to and use of the Zoiko Shield platform.",
};

const CLAUSES = [
  {
    icon: CheckCircle2,
    title: "Authorized Access & Accounts",
    body: "Access to Zoiko Shield is restricted to authorized personnel assigned to a provisioned tenant workspace. Users must safeguard credentials, passkeys, and MFA factors and promptly notify their Tenant Administrator of any suspected compromise.",
  },
  {
    icon: Ban,
    title: "Acceptable Use",
    body: "You may not probe, bypass, or disrupt tenant isolation boundaries, submit malicious payloads outside contracted security testing, attempt unauthorized access to other workspaces, or misuse automated assistants to extract non-public information.",
  },
  {
    icon: ShieldAlert,
    title: "Human-Governed Security Actions",
    body: "AI-assisted recommendations and response proposals are advisory. High-impact containment or remediation actions require explicit human review and authorization in accordance with your workspace governance policies.",
  },
  {
    icon: Scale,
    title: "Compliance Mapping & Disclaimers",
    body: "Automated control mappings (for example, SOC 2 Type II or ISO/IEC 27001:2022) provide continuous internal readiness visibility and do not constitute independent third-party audit certification unless issued by an accredited assessor.",
  },
];

export default function TermsOfServicePage() {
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
            <FileText className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-slate-100">Terms of Service</h1>
            <p className="mt-1 text-sm text-slate-400">
              Platform usage terms, governance responsibilities, and service boundaries for Zoiko Shield.
            </p>
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-amber-500/30 bg-amber-950/15 px-4 py-3 text-xs leading-relaxed text-amber-200">
        Legal notice: Executed enterprise Master Services Agreements (MSAs) supersede this summary.
        Final contracting entity, governing law, and SLA schedules are subject to Legal confirmation.
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {CLAUSES.map(({ icon: Icon, title, body }) => (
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

      <section className="rounded-2xl border border-line bg-surface p-5 space-y-2 text-sm text-slate-300">
        <h2 className="text-base font-semibold text-slate-100">Related Resources</h2>
        <div className="flex flex-wrap gap-4 pt-1 text-xs font-medium text-cyan-400">
          <Link href="/privacy" className="hover:underline">Privacy Policy</Link>
          <Link href="/security" className="hover:underline">Security Overview</Link>
          <Link href="/accessibility" className="hover:underline">Accessibility Statement</Link>
          <Link href="/trust" className="hover:underline">Service Status &amp; Trust Center</Link>
          <Link href="/help" className="hover:underline">Help &amp; Documentation</Link>
        </div>
      </section>
    </main>
  );
}
