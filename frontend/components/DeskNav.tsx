"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/", label: "Daily Recommendations", hint: "What to trade today" },
  { href: "/seasonality", label: "Best Months", hint: "When each sector tends to rise" },
  { href: "/history", label: "Past Results", hint: "How past calls turned out" },
] as const;

type Theme = "light" | "dark";
const STORAGE_KEY = "psx-theme";

export default function DeskNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const [theme, setTheme] = useState<Theme>("light");

  // The inline script in the layout already stamped the theme; mirror it.
  useEffect(() => {
    const current = document.documentElement.getAttribute("data-theme");
    setTheme(current === "dark" ? "dark" : "light");
  }, []);

  const chooseTheme = (next: Theme) => {
    setTheme(next);
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Private mode: the choice lasts for this visit only.
    }
  };

  return (
    <nav className="flex-1 space-y-1 px-3 py-4">
      {LINKS.map((link) => {
        const active = link.href === "/" ? pathname === "/" : pathname.startsWith(link.href);
        return (
          <Link
            key={link.href}
            href={link.href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={`block rounded-lg border px-3 py-2.5 transition-colors ${
              active ? "psx-edge-up psx-up-soft" : "psx-hair-soft psx-row"
            }`}
          >
            <span
              className={`block text-[15px] font-semibold tracking-tight ${
                active ? "psx-up" : "psx-ink"
              }`}
            >
              {link.label}
            </span>
            <span className={`mt-0.5 block text-[13px] ${active ? "psx-up" : "psx-muted"}`}>
              {link.hint}
            </span>
          </Link>
        );
      })}

                <div className="mt-5 border-t psx-hair-strong px-1 pt-3">
        <p className="px-2 pb-2 font-mono text-[12px] font-semibold uppercase tracking-[0.14em] psx-muted">
          Theme
        </p>
        <div
          role="group"
          aria-label="Colour theme"
          className="grid grid-cols-2 gap-1 rounded-lg border psx-hair-strong p-1"
        >
          {(["light", "dark"] as const).map((option) => {
            const selected = theme === option;
            return (
              <button
                key={option}
                type="button"
                onClick={() => chooseTheme(option)}
                aria-pressed={selected}
                className={`rounded-md px-2 py-1.5 text-[13px] font-semibold capitalize transition-colors ${
                  selected ? "psx-active psx-ink" : "psx-muted psx-row psx-hover-ink"
                }`}
              >
                {option === "light" ? "Light" : "Dark"}
              </button>
            );
          })}
        </div>
      </div>
    </nav>
  );
}
