"use client";

import React, { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Sparkles } from "lucide-react";
import { AssistantLauncher } from "./AssistantLauncher";
import { loadConfig } from "./api";

const AssistantPanel = dynamic(
  () => import("./AssistantPanel").then((module) => module.AssistantPanel),
  { ssr: false },
);

const ALLOWED_EXACT = new Set([
  "/",
  "/login",
  "/register",
  "/accept-invite",
  "/verify-certificate",
  "/help",
  "/trust",
  "/pricing",
  "/privacy",
  "/terms",
  "/security",
  "/accessibility",
]);

const ALLOWED_PREFIXES = ["/login/", "/register/", "/accept-invite/", "/verify-certificate/", "/help/", "/trust/", "/pricing/"];

const AUTH_CARD_RIGHT_PATHS = new Set(["/login", "/register", "/accept-invite"]);

function isAllowed(pathname: string | null) {
  if (!pathname) return false;
  if (pathname === "/assistant" || pathname.startsWith("/assistant/")) return false;
  return ALLOWED_EXACT.has(pathname) || ALLOWED_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function isAuthCardRoute(pathname: string | null) {
  if (!pathname) return false;
  return (
    AUTH_CARD_RIGHT_PATHS.has(pathname) ||
    pathname.startsWith("/login/") ||
    pathname.startsWith("/register/") ||
    pathname.startsWith("/accept-invite/")
  );
}

function isCopilotRoute(pathname: string | null) {
  if (!pathname) return false;
  return (
    pathname === "/copilot" ||
    pathname.startsWith("/copilot/") ||
    pathname === "/assistant" ||
    pathname.startsWith("/assistant/")
  );
}

export function PublicAssistantMount() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [available, setAvailable] = useState(true);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const allowed = isAllowed(pathname);
  const dockLeft = isAuthCardRoute(pathname);

  useEffect(() => {
    if (!allowed) return;
    let active = true;
    // Do not put a config request on the critical path. The launcher renders
    // immediately; the flag check happens after the page is interactive.
    const timer = window.setTimeout(() => {
      loadConfig()
        .then((config) => {
          if (!active) return;
          if (!config.flags.assistant_launcher || config.flags.assistant_kill) {
            setAvailable(false);
            setOpen(false);
          }
        })
        .catch(() => {
          // Keep the launcher visible so the panel can show its own fallback.
        });
    }, 1500);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [allowed]);

  // Bug #7: On authenticated workspace pages, keep a persistent ZS shortcut
  // linking directly to the workspace AI Security Copilot instead of removing
  // assistant access entirely after login.
  if (!allowed) {
    if (isCopilotRoute(pathname)) return null;
    return (
      <div className="fixed bottom-6 right-6 z-[70] max-sm:bottom-[max(16px,env(safe-area-inset-bottom))] max-sm:right-4">
        <Link
          href="/copilot"
          aria-label="Open AI Security Copilot"
          title="Open AI Security Copilot"
          className="group inline-flex h-12 items-center gap-2 rounded-full border border-cyan-500/40 bg-[#0b2c44] px-3.5 text-[#ffffff] shadow-[0_10px_28px_rgba(2,6,23,0.45)] transition hover:border-cyan-400 hover:bg-[#103848] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 focus-visible:ring-offset-2"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br from-[#dc2626] to-[#991b1b] text-[11px] font-black tracking-tight text-[#ffffff]">
            ZS
          </span>
          <Sparkles className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
          <span className="hidden text-xs font-semibold sm:inline">AI Copilot</span>
        </Link>
      </div>
    );
  }

  if (!available) return null;

  const close = () => {
    setOpen(false);
    window.setTimeout(() => launcherRef.current?.focus(), 20);
  };

  return (
    <>
      {!open && (
        <div
          className={
            dockLeft
              ? "fixed bottom-6 right-6 z-[80] lg:left-6 lg:right-auto max-sm:bottom-[max(16px,env(safe-area-inset-bottom))] max-sm:right-4"
              : "fixed bottom-6 right-6 z-[80] max-sm:bottom-[max(16px,env(safe-area-inset-bottom))] max-sm:right-4"
          }
        >
          <AssistantLauncher ref={launcherRef} onClick={() => setOpen(true)} expanded={open} />
        </div>
      )}
      {open && (
        <div
          id="zoiko-public-assistant-panel"
          className={
            dockLeft
              ? "fixed bottom-6 right-6 z-[80] lg:left-6 lg:right-auto max-sm:inset-0 max-sm:bottom-0 max-sm:right-0"
              : "fixed bottom-6 right-6 z-[80] max-sm:inset-0 max-sm:bottom-0 max-sm:right-0"
          }
        >
          <AssistantPanel onClose={close} />
        </div>
      )}
    </>
  );
}
