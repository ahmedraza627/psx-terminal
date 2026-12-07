"use client";

import { useEffect, useMemo, useState } from "react";

type LedgerEntry = {
  date: string;
  session?: string | null;
  ticker: string;
  call: "BUY" | "AVOID";
  label?: string | null;
  entry: number | null;
  entryPrice?: number | null;
  stop: number | null;
  target: number | null;
  latestPrice?: number | null;
  latestClose?: number | null;
  exitPrice?: number | null;
  returnPct?: number | null;
  pnlPct?: number | null;
  maxGainPct?: number | null;
  maxDrawdownPct?: number | null;
  sessionsElapsed?: number | null;
  resolvedOn?: string | null;
  status: string;
  notes: string;
};

type LedgerSummary = {
  total: number;
  buys: number;
  avoids: number;
  open: number;
  buyResolved: number;
  buyWins: number;
  buyLosses: number;
  buyHitRatePct: number | null;
  avoidResolved: number;
  avoidConfirmed: number;
  avoidMissed: number;
  avoidRatePct: number | null;
  avgBuyReturnPct: number | null;
  avgAvoidReturnPct: number | null;
  avgReturnPct: number | null;
  bestBuyReturnPct: number | null;
  worstBuyReturnPct: number | null;
};

type HistoryFile = { sessionDate?: string; summary?: LedgerSummary; entries?: LedgerEntry[] };

const num = (value: number | null | undefined) =>
  value === null || value === undefined || Number.isNaN(value) ? "–" : value.toFixed(2);

const signed = (value: number | null | undefined, digits = 2) =>
  value === null || value === undefined || Number.isNaN(value)
    ? "–"
    : `${value >= 0 ? "+" : ""}${value.toFixed(digits)}%`;

const rate = (value: number | null | undefined) =>
  value === null || value === undefined || Number.isNaN(value) ? "—" : `${value.toFixed(1)}%`;

const entryPrice = (entry: LedgerEntry) => entry.entryPrice ?? entry.entry;
const latestPrice = (entry: LedgerEntry) => entry.latestPrice ?? entry.latestClose;
const returnPct = (entry: LedgerEntry) => entry.returnPct ?? entry.pnlPct ?? 0;

const CLOSED = new Set(["TARGET HIT", "STOPPED / INVALIDATED", "TIME-STOPPED", "AVOID CONFIRMED", "AVOID MISSED"]);

const statusTone = (status: string) => {
  if (status === "TARGET HIT" || status === "AVOID CONFIRMED") {
    return "border-emerald-500/40 bg-emerald-500/10 text-emerald-300";
  }
  if (status === "STOPPED / INVALIDATED" || status === "AVOID MISSED") {
    return "border-rose-500/40 bg-rose-500/10 text-rose-300";
  }
  if (status === "TIME-STOPPED") {
    return "border-amber-500/40 bg-amber-500/10 text-amber-300";
  }
  return "border-slate-800 bg-slate-900/40 text-slate-400";
};

function Card({ label, value, hint, tone }: { label: string; value: string; hint: string; tone: string }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 shadow-sm sm:p-4">
      <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500">{label}</span>
      <span className={`mt-1 block font-mono text-xl font-black sm:text-2xl ${tone}`}>{value}</span>
      <span className="mt-0.5 block text-[10px] text-slate-400">{hint}</span>
    </div>
  );
}

export default function HistoryPage() {
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [summary, setSummary] = useState<LedgerSummary | null>(null);
  const [sessionDate, setSessionDate] = useState<string>("");
  const [filter, setFilter] = useState<"ALL" | "BUY" | "AVOID">("ALL");
  const [query, setQuery] = useState("");
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    fetch("/data/history.json")
      .then((res) => res.json())
      .then((data: HistoryFile | LedgerEntry[]) => {
        if (Array.isArray(data)) {
          setEntries(data);
        } else {
          setEntries(data.entries ?? []);
          setSummary(data.summary ?? null);
          setSessionDate(data.sessionDate ?? "");
        }
      })
      .catch((err) => console.error("Error loading history:", err))
      .finally(() => setLoaded(true));
  }, []);

  const buys = entries.filter((entry) => entry.call === "BUY");
  const avoids = entries.filter((entry) => entry.call === "AVOID");
  const openRows = entries.filter((entry) => !CLOSED.has(entry.status));
  const closedRows = entries.filter((entry) => CLOSED.has(entry.status));

  /** Fallback stats when the file predates the published summary block. */
  const derived = useMemo(() => {
    const closedBuys = buys.filter((entry) => CLOSED.has(entry.status));
    const wins = closedBuys.filter((entry) => entry.status === "TARGET HIT");
    const confirmed = avoids.filter((entry) => entry.status === "AVOID CONFIRMED");
    const resolvedAvoids = avoids.filter(
      (entry) => entry.status === "AVOID CONFIRMED" || entry.status === "AVOID MISSED",
    );
    const avg = (rows: LedgerEntry[]) =>
      rows.length ? rows.reduce((sum, entry) => sum + returnPct(entry), 0) / rows.length : null;
    return {
      total: entries.length,
      buys: buys.length,
      avoids: avoids.length,
      open: openRows.length,
      buyResolved: closedBuys.length,
      buyWins: wins.length,
      buyLosses: closedBuys.length - wins.length,
      buyHitRatePct: closedBuys.length ? (wins.length / closedBuys.length) * 100 : null,
      avoidResolved: resolvedAvoids.length,
      avoidConfirmed: confirmed.length,
      avoidMissed: resolvedAvoids.length - confirmed.length,
      avoidRatePct: resolvedAvoids.length ? (confirmed.length / resolvedAvoids.length) * 100 : null,
      avgBuyReturnPct: avg(buys),
      avgAvoidReturnPct: avg(avoids),
      avgReturnPct: avg(closedRows),
      bestBuyReturnPct: buys.length ? Math.max(...buys.map(returnPct)) : null,
      worstBuyReturnPct: buys.length ? Math.min(...buys.map(returnPct)) : null,
    };
  }, [entries, buys, avoids, openRows, closedRows]);

  const stats = summary ?? derived;

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = entries.filter((entry) => {
      if (filter !== "ALL" && entry.call !== filter) return false;
      if (!needle) return true;
      return [entry.ticker, entry.date, entry.status, entry.label, entry.notes].some((field) =>
        (field ?? "").toLowerCase().includes(needle),
      );
    });
    return [...filtered].sort(
      (a, b) => (b.session ?? "").localeCompare(a.session ?? "") || a.call.localeCompare(b.call) || a.ticker.localeCompare(b.ticker),
    );
  }, [entries, filter, query]);

  const isFiltered = filter !== "ALL" || query.trim().length > 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-xl font-bold tracking-tight text-slate-100">Historical Performance</h1>
          <p className="text-xs text-slate-400">
            Every buy and avoid the desk issued, re-audited against the latest closing tape on each daily run.
            {sessionDate ? ` Audited through ${sessionDate}.` : ""}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          {(["ALL", "BUY", "AVOID"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              aria-pressed={filter === tab}
              className={`flex-1 rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors sm:flex-none ${
                filter === tab
                  ? "border-slate-900 bg-slate-800 text-white"
                  : "border-slate-800 bg-slate-900/60 text-slate-400 hover:bg-slate-800/60"
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {loaded && stats.buyResolved === 0 && stats.avoidResolved === 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-[11px] leading-relaxed text-amber-200">
          <span className="font-bold">No resolved calls yet — every entry is still in play.</span>{" "}
          A BUY settles on its target, its stop or the 30-session clock; an AVOID is confirmed or missed once the
          name moves 1% away from the call close. The rates below stay blank until something settles.
        </div>
      )}

      {/* ---- headline audit metrics ---- */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-3">
        <div className="mb-2 flex flex-wrap gap-x-6 gap-y-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
          <span className="text-slate-400">Settled vs open</span>
          <span className="text-emerald-300">
            {stats.buyWins}W + {stats.buyLosses}L = {stats.buyResolved} BUY settled
          </span>
          <span className="text-amber-300">
            {stats.avoidConfirmed} of {stats.avoidResolved} AVOID calls confirmed · {stats.open} still open
          </span>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Card
            label="Buy Hit Rate"
            value={rate(stats.buyHitRatePct)}
            hint={
              stats.buyResolved
                ? `${stats.buyWins} target hits / ${stats.buyLosses} stopped or timed out`
                : "No BUY settled yet"
            }
            tone={stats.buyHitRatePct === null ? "text-slate-500" : "text-emerald-400"}
          />
          <Card
            label="Avoid Success"
            value={rate(stats.avoidRatePct)}
            hint={
              stats.avoidResolved
                ? `${stats.avoidConfirmed} confirmed / ${stats.avoidMissed} missed`
                : "No AVOID settled yet"
            }
            tone={stats.avoidRatePct === null ? "text-slate-500" : "text-amber-400"}
          />
          <Card
            label="Avg BUY Return"
            value={signed(stats.avgBuyReturnPct)}
            hint={`${stats.buys} buys · ${signed(stats.bestBuyReturnPct, 1)} best / ${signed(stats.worstBuyReturnPct, 1)} worst`}
            tone={(stats.avgBuyReturnPct ?? 0) >= 0 ? "text-emerald-400" : "text-rose-400"}
          />
          <Card
            label="Avg AVOID Saved"
            value={signed(stats.avgAvoidReturnPct)}
            hint={`${stats.avoids} avoids · positive = drop avoided`}
            tone={(stats.avgAvoidReturnPct ?? 0) >= 0 ? "text-amber-400" : "text-rose-400"}
          />
        </div>
      </div>

      {/* ---- outcome breakdown ---- */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-3">
        <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
          Setup Outcome Breakdown — settled calls only
        </h3>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/8 px-3 py-2 text-center">
            <div className="font-mono text-lg font-black text-emerald-300">{stats.buyWins}</div>
            <div className="text-[10px] text-slate-400">BUY target hits</div>
          </div>
          <div className="rounded-lg border border-rose-500/25 bg-rose-500/8 px-3 py-2 text-center">
            <div className="font-mono text-lg font-black text-rose-300">{stats.buyLosses}</div>
            <div className="text-[10px] text-slate-400">BUY stopped / timed out</div>
          </div>
          <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/8 px-3 py-2 text-center">
            <div className="font-mono text-lg font-black text-emerald-300">{stats.avoidConfirmed}</div>
            <div className="text-[10px] text-slate-400">AVOID confirmed</div>
          </div>
          <div className="rounded-lg border border-rose-500/25 bg-rose-500/8 px-3 py-2 text-center">
            <div className="font-mono text-lg font-black text-rose-300">{stats.avoidMissed}</div>
            <div className="text-[10px] text-slate-400">AVOID missed</div>
          </div>
        </div>
        <div className="mt-2 rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-[11px] text-slate-400">
          {stats.total} signals logged · {closedRows.length} settled · {stats.open} open ·{" "}
          {stats.avgReturnPct === null ? "no settled P&L yet" : `${signed(stats.avgReturnPct)} average across settled calls`}.
          Returns are marked from the call session close on every daily pipeline run.
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/60 shadow-sm">
        {/* Search + result count */}
        <div className="flex flex-col gap-2 border-b border-slate-800 p-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div className="relative w-full sm:max-w-xs">
            <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-slate-500">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <circle cx="11" cy="11" r="7" />
                <path d="M20 20l-3.5-3.5" />
              </svg>
            </span>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search ticker, date, status…"
              aria-label="Search the audit ledger"
              className="w-full rounded-lg border border-slate-800 bg-slate-900/60 py-2 pl-9 pr-3 font-sans text-xs text-slate-100 placeholder:text-slate-500 focus:border-slate-600 focus:outline-none focus:ring-1 focus:ring-slate-700"
            />
          </div>
          <div className="flex items-center gap-2 text-[11px] text-slate-400">
            <span className="font-mono font-semibold text-slate-300">
              {rows.length} {rows.length === 1 ? "row" : "rows"}
            </span>
            {isFiltered && (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setFilter("ALL");
                }}
                className="rounded border border-slate-800 px-2 py-0.5 font-semibold text-slate-400 transition-colors hover:bg-slate-800/60"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Horizontal scroll on small screens, full table on desktop */}
        <div className="overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch]">
          <table className="w-full min-w-[1180px] text-left font-mono text-xs">
            <thead className="border-b border-slate-800 bg-slate-900/40 text-[10px] uppercase tracking-wide text-slate-400">
              <tr>
                <th className="px-3 py-3 sm:px-4">Date</th>
                <th className="px-3 py-3 sm:px-4">Ticker</th>
                <th className="px-3 py-3 sm:px-4">Call</th>
                <th className="px-3 py-3 text-right sm:px-4">Entry</th>
                <th className="px-3 py-3 text-right sm:px-4">Stop</th>
                <th className="px-3 py-3 text-right sm:px-4">Target</th>
                <th className="px-3 py-3 text-right sm:px-4">Exit</th>
                <th className="px-3 py-3 text-right sm:px-4">Latest</th>
                <th className="px-3 py-3 text-right sm:px-4">Return</th>
                <th className="px-3 py-3 text-right sm:px-4">Max Gain</th>
                <th className="px-3 py-3 text-right sm:px-4">Max DD</th>
                <th className="px-3 py-3 text-right sm:px-4">Sess</th>
                <th className="px-3 py-3 text-center sm:px-4">Status</th>
                <th className="px-3 py-3 font-sans sm:px-4">Basis</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {rows.map((entry, index) => {
                const ret = returnPct(entry);
                const mark = entry.exitPrice ?? latestPrice(entry);
                return (
                  <tr key={`${entry.date}-${entry.ticker}-${entry.call}-${index}`} className="hover:bg-slate-800/60">
                    <td className="whitespace-nowrap px-3 py-3 text-[11px] text-slate-400 sm:px-4">{entry.date}</td>
                    <td className="whitespace-nowrap px-3 py-3 text-sm font-bold text-slate-100 sm:px-4">{entry.ticker}</td>
                    <td className="whitespace-nowrap px-3 py-3 sm:px-4">
                      <span
                        className={`rounded border px-2 py-0.5 text-[10px] font-bold ${
                          entry.call === "BUY"
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                            : "border-rose-500/30 bg-rose-500/10 text-rose-300"
                        }`}
                      >
                        {entry.call}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-semibold text-slate-300 sm:px-4">
                      {num(entryPrice(entry))}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-semibold text-rose-400 sm:px-4">
                      {num(entry.stop)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-semibold text-emerald-400 sm:px-4">
                      {num(entry.target)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-semibold text-slate-300 sm:px-4">
                      {num(entry.exitPrice)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-bold text-slate-100 sm:px-4">
                      {num(mark)}
                    </td>
                    <td
                      className={`whitespace-nowrap px-3 py-3 text-right font-bold sm:px-4 ${
                        ret >= 0 ? "text-emerald-400" : "text-rose-400"
                      }`}
                    >
                      {signed(ret, 1)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right text-emerald-400/90 sm:px-4">
                      {signed(entry.maxGainPct, 1)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right text-rose-400/90 sm:px-4">
                      {signed(entry.maxDrawdownPct, 1)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right text-slate-400 sm:px-4">
                      {entry.sessionsElapsed ?? "–"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-center sm:px-4">
                      <span
                        className={`inline-block rounded-full border px-2.5 py-1 text-[10px] font-bold ${statusTone(entry.status)}`}
                      >
                        {entry.status}
                      </span>
                    </td>
                    <td
                      className="max-w-xs px-3 py-3 font-sans text-[11px] text-slate-400 sm:px-4"
                      title={entry.notes}
                    >
                      <span className="block truncate font-semibold text-slate-300">{entry.label ?? entry.call}</span>
                      <span className="block truncate">{entry.notes}</span>
                    </td>
                  </tr>
                );
              })}
              {loaded && rows.length === 0 && (
                <tr>
                  <td colSpan={14} className="px-4 py-8 text-center font-sans text-xs text-slate-500">
                    {isFiltered
                      ? "No calls match this filter — clear the search to see the full ledger."
                      : "No audited signals yet — the ledger fills each time the close is processed."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <p className="border-t border-slate-800 px-3 py-2 text-center text-[10px] text-slate-500 lg:hidden">
          Swipe the table sideways to see every column.
        </p>
      </div>
    </div>
  );
}
