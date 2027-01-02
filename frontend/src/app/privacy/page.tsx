import React from "react";
import Link from "next/link";
import { ShieldCheck, ArrowLeft, Database, Globe, Lock, FileText } from "lucide-react";

export const metadata = {
  title: "Privacy Policy",
  description: "How Zoiko Shield collects, processes, protects, and retains personal and tenant data.",
};

const SECTIONS = [
  {
    icon: Database,
    title: "Data We Collect",
    body: "Zoiko Shield processes account identity records (name, work email, authentication factors), tenant-scoped security telemetry submitted through authorized connectors, audit trail entries, and operational metadata required to deliver governed security operations.",
  },
  {
    icon: Lock,
    title: "Purpose & Tenant Isolation",
    body: "Data is processed strictly within each tenant boundary to authenticate users, detect threats, evaluate continuous compliance controls, and generate verifiable audit evidence. Customer telemetry is never shared across tenants or used to train shared models.",
  },
  {
    icon: Globe,
    title: "Data Residency & Subprocessors",
    body: "Workspaces are pinned to their configured home region (for example, eu-west-2 or eu-west-1). Final contracting entity and approved hosting subprocessor schedules are published on the Trust Center once confirmed by Legal and SRE.",
  },
  {
    icon: FileText,
    title: "Retention & Your Rights",
    body: "Retention windows follow each workspace's recorded retention policy and applicable legal obligations (such as UK GDPR / EU GDPR). Depending on jurisdiction, you may request access, correction, export, restriction, or deletion through your Tenant Administrator or verified support channels.",
  },
];

export default function PrivacyPolicyPage() {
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
            <ShieldCheck className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-slate-100">Privacy Policy</h1>
            <p className="mt-1 text-sm text-slate-400">
              How Zoiko Shield protects personal data, tenant telemetry, and regional privacy rights.
            </p>
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-amber-500/30 bg-amber-950/15 px-4 py-3 text-xs leading-relaxed text-amber-200">
        Legal notice: This summary describes Zoiko Shield&apos;s implemented privacy controls. Final
        contracting entity, DPO contact details, and formal privacy notice effective dates are
        subject to Legal confirmation prior to commercial release.
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {SECTIONS.map(({ icon: Icon, title, body }) => (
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
          <Link href="/terms" className="hover:underline">Terms of Service</Link>
          <Link href="/security" className="hover:underline">Security Overview</Link>
          <Link href="/accessibility" className="hover:underline">Accessibility Statement</Link>
          <Link href="/trust" className="hover:underline">Service Status &amp; Trust Center</Link>
          <Link href="/help" className="hover:underline">Help &amp; Documentation</Link>
        </div>
      </section>
    </main>
  );
}
