"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/", label: "Daily Recommendations", hint: "What to trade today" },
  { href: "/seasonality", label: "Best Months", hint: "When each sector tends to rise" },
  { href: "/history", label: "Past Results", hint: "How past calls turned out" },
] as const;

export default function DeskNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();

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
            className={`block rounded-lg border px-3 py-2 transition-colors ${
              active
                ? "border-emerald-500/40 bg-[#10211B]"
                : "border-transparent hover:bg-[#161F2B]"
            }`}
          >
            <span
              className={`block text-[13px] font-semibold tracking-tight ${
                active ? "text-emerald-300" : "text-[#D6DDE6]"
              }`}
            >
              {link.label}
            </span>
            <span className={`block text-[10px] ${active ? "text-emerald-300/90" : "text-[#A7B1BF]"}`}>
              {link.hint}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
