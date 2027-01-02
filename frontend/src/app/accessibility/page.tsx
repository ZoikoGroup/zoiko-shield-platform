import React from "react";
import Link from "next/link";
import { Accessibility, ArrowLeft, Keyboard, Eye, Monitor, MessageSquare } from "lucide-react";

export const metadata = {
  title: "Accessibility Statement",
  description: "Zoiko Shield's commitment to digital accessibility, keyboard navigation, and inclusive design.",
};

const FEATURES = [
  {
    icon: Keyboard,
    title: "Keyboard Navigation",
    body: "Primary navigation, modals, dropdown menus, authentication tabs, and assistant controls support keyboard traversal with visible focus indicators and Escape-key dismissal.",
  },
  {
    icon: Eye,
    title: "Color Contrast & Themes",
    body: "Zoiko Shield provides Dark, Light, and Cyber display themes backed by semantic contrast tokens so headings, labels, alerts, and controls remain legible across lighting preferences.",
  },
  {
    icon: Monitor,
    title: "Responsive & Assistive Tech Support",
    body: "Layouts adapt across desktop and mobile viewports using semantic HTML landmarks, labeled form inputs, ARIA roles/states for dynamic menus and dialogs, and live status regions.",
  },
  {
    icon: MessageSquare,
    title: "Feedback & Barrier Reporting",
    body: "If you encounter an accessibility barrier in any workflow, contact your workspace administrator or visit Help & Documentation to report the affected page, browser, and assistive technology.",
  },
];

export default function AccessibilityPage() {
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
            <Accessibility className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-slate-100">
              Accessibility Statement
            </h1>
            <p className="mt-1 text-sm text-slate-400">
              Our ongoing commitment to accessible security operations aligned with WCAG 2.1 AA goals.
            </p>
          </div>
        </div>
      </div>

      <section className="rounded-2xl border border-line bg-surface p-5 space-y-2 text-sm leading-relaxed text-slate-300">
        <h2 className="text-base font-semibold text-slate-100">Conformance Status</h2>
        <p>
          Zoiko Shield strives to conform to the Web Content Accessibility Guidelines (WCAG) 2.1
          Level AA. We continuously audit interactive security consoles, color contrast in Dark and
          Light modes, keyboard workflows, and screen-reader semantics as features evolve.
        </p>
      </section>

      <div className="grid gap-4 md:grid-cols-2">
        {FEATURES.map(({ icon: Icon, title, body }) => (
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
        <h2 className="text-base font-semibold text-slate-100">Need Help or Found a Barrier?</h2>
        <div className="flex flex-wrap gap-4 pt-1 text-xs font-medium text-cyan-400">
          <Link href="/help" className="hover:underline">Help &amp; Documentation</Link>
          <Link href="/privacy" className="hover:underline">Privacy Policy</Link>
          <Link href="/terms" className="hover:underline">Terms of Service</Link>
          <Link href="/security" className="hover:underline">Security Overview</Link>
        </div>
      </section>
    </main>
  );
}
