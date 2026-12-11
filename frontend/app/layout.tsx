import type { Metadata } from "next";
import DeskShell from "@/components/DeskShell";
import "./globals.css";

export const metadata: Metadata = {
  title: "PSX Quant Fund - Institutional Desk",
  description:
    "Today's PSX buy and avoid calls, the seasonal playbook behind them, and the audited performance history.",
};

/**
 * Runs before the first paint: reads the saved choice and stamps
 * data-theme, so a dark-theme user never sees a light flash.
 */
const THEME_INIT = `(function(){try{var stored=localStorage.getItem("psx-theme");document.documentElement.setAttribute("data-theme",stored==="dark"?"dark":"light");}catch(e){document.documentElement.setAttribute("data-theme","light");}})();`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" data-theme="light" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
      </head>
      <body className="min-h-screen antialiased">
        <DeskShell>{children}</DeskShell>
      </body>
    </html>
  );
}
