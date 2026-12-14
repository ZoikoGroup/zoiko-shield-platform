import type { Metadata } from "next";
import "./globals.css";
import { AppShell } from "@/components/layout/AppShell";
import { PublicAssistantMount } from "@/components/public-assistant/PublicAssistantMount";

export const metadata: Metadata = {
  title: {
    default: "ZoikoShield — Governed Security Operations & Continuous Assurance",
    template: "%s | ZoikoShield",
  },
  description:
    "Evidence-led multi-tenant security operations, continuous assurance, and independently verifiable audit evidence control plane.",
  openGraph: {
    title: "ZoikoShield — Governed Security Operations & Continuous Assurance",
    description:
      "Evidence-led multi-tenant security operations, continuous assurance, and independently verifiable audit evidence control plane.",
    type: "website",
  },
  robots: {
    index: false,
    follow: false,
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        {/* Apply the saved theme before first paint, on every page including /login. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `
              try {
                var t = localStorage.getItem('zoiko_theme');
                if (t === 'light' || t === 'cyber') {
                  document.documentElement.classList.remove('dark');
                  document.documentElement.classList.add(t);
                  document.documentElement.setAttribute('data-theme', t);
                }
              } catch (e) {}
            `,
          }}
        />
        <script
          dangerouslySetInnerHTML={{
            __html: `
              if (typeof window !== 'undefined') {
                window.addEventListener('error', function(e) {
                  var msg = (e && (e.message || (e.error && e.error.message))) || '';
                  if (msg.indexOf('Loading chunk') !== -1 || msg.indexOf('ChunkLoadError') !== -1) {
                    var k = 'zoiko_chunk_retry';
                    var last = sessionStorage.getItem(k);
                    var now = Date.now();
                    if (!last || now - parseInt(last, 10) > 10000) {
                      sessionStorage.setItem(k, now.toString());
                      window.location.reload();
                    }
                  }
                });
              }
            `,
          }}
        />
      </head>
      <body className="min-h-screen bg-canvas text-slate-100 flex flex-col antialiased">
        <AppShell>{children}</AppShell>
        <PublicAssistantMount />
      </body>
    </html>
  );
}
