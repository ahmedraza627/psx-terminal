"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import DeskNav from "./DeskNav";

/** App frame: static sidebar on desktop, slide-over drawer with a hamburger below lg. */
export default function DeskShell({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();

  // Route change closes the drawer (covers back/forward as well as taps).
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open]);

  return (
    <div className="psx-page min-h-screen lg:flex">
      {/* Mobile top bar — hidden once the sidebar has room */}
      <header className="psx-surface sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b psx-hair px-4 lg:hidden">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label="Open navigation"
            aria-expanded={open}
            aria-controls="desk-sidebar"
            className="psx-sunken psx-body -ml-1 rounded-lg border psx-hair p-2 transition-colors psx-row"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <div className="min-w-0 leading-tight">
            <span className="psx-ink block truncate text-[16px] font-extrabold tracking-tight">
              PSX Quant Fund
            </span>
            <span className="psx-muted block truncate text-[13px] font-medium">Institutional Desk</span>
          </div>
        </div>
        <span className="psx-sunken psx-muted shrink-0 rounded border psx-hair px-2 py-0.5 text-[12px] font-semibold uppercase tracking-wider">
          EOD
        </span>
      </header>

      {/* Scrim */}
      {open && (
        <button
          type="button"
          aria-label="Close navigation"
          onClick={() => setOpen(false)}
          className="fixed inset-0 z-40 bg-slate-900/50 lg:hidden"
        />
      )}

      <aside
        id="desk-sidebar"
        className={`psx-surface fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col border-r psx-hair transition-transform duration-200 ease-out lg:static lg:z-auto lg:w-64 lg:max-w-none lg:shrink-0 lg:translate-x-0 lg:shadow-none ${
          open ? "translate-x-0 shadow-2xl" : "-translate-x-full"
        }`}
      >
        <div className="flex h-16 items-center justify-between gap-2 border-b psx-hair px-4">
          <div className="flex min-w-0 flex-col justify-center">
            <span className="psx-ink truncate text-[16px] font-extrabold tracking-tight">
              PSX Quant Fund
            </span>
            <span className="psx-muted truncate text-[13px] font-medium">Institutional Desk</span>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Close navigation"
            className="psx-sunken psx-body rounded-lg border psx-hair p-1.5 transition-colors psx-row lg:hidden"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        <DeskNav onNavigate={() => setOpen(false)} />

        <div className="psx-muted space-y-1 border-t psx-hair px-4 py-4 text-[13px] leading-relaxed">
          <div className="flex items-center gap-1.5">
            <span className="psx-dot-up h-1.5 w-1.5 rounded-full" />
            <span className="truncate">Signals computed at close</span>
          </div>
          <div className="truncate pl-3">Spot buys · carry traps</div>
        </div>
      </aside>

      <main className="min-w-0 flex-1">
        <div className="mx-auto w-full max-w-[1480px] px-3.5 py-5 sm:px-6 sm:py-7">{children}</div>
      </main>
    </div>
  );
}
