"use client";

import { useEffect, useMemo, useState } from "react";

import { plain } from "@/lib/plainLabels";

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
    : `${value >= 0 ? "+" : "−"}${Math.abs(value).toFixed(digits)}%`;

const rate = (value: number | null | undefined) =>
  value === null || value === undefined || Number.isNaN(value) ? "—" : `${value.toFixed(1)}%`;

const entryPrice = (entry: LedgerEntry) => entry.entryPrice ?? entry.entry;
const latestPrice = (entry: LedgerEntry) => entry.latestPrice ?? entry.latestClose;
const returnPct = (entry: LedgerEntry) => entry.returnPct ?? entry.pnlPct ?? 0;

const CLOSED = new Set(["TARGET HIT", "STOPPED / INVALIDATED", "TIME-STOPPED", "AVOID CONFIRMED", "AVOID MISSED"]);

const INK = "text-[#F2F5F9]";
const BODY = "text-[#C2CAD5]";
const MUTED = "text-[#A7B1BF]";
const DIM = "text-[#8B96A5]";
const HAIR = "border-[#2A3444]";
const UP = "text-[#5CC49E]";
const DOWN = "text-[#E08C86]";
const WARN = "text-[#D8B87A]";

/** Only direction and settlement get colour; everything else is ink on charcoal. */
const statusTone = (status: string) => {
  if (status === "TARGET HIT" || status === "AVOID CONFIRMED") return { dot: "bg-[#5CC49E]", text: UP };
  if (status === "STOPPED / INVALIDATED" || status === "AVOID MISSED") return { dot: "bg-[#E08C86]", text: DOWN };
  if (status === "TIME-STOPPED") return { dot: "bg-[#D8B87A]", text: WARN };
  return { dot: "bg-[#5B6778]", text: MUTED };
};

function Stat({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub: string;
  tone?: string;
}) {
  return (
    <div className={`border-b border-r px-3.5 py-2.5 ${HAIR}`}>
      <div className={`font-mono text-[9px] uppercase tracking-[0.16em] ${DIM}`}>{label}</div>
      <div className={`mt-1 font-mono text-[17px] font-semibold leading-none tabular-nums ${tone ?? INK}`}>
        {value}
      </div>
      <div className={`mt-1.5 truncate font-mono text-[10px] tabular-nums ${DIM}`}>{sub}</div>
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
      (a, b) =>
        (b.session ?? "").localeCompare(a.session ?? "") ||
        a.call.localeCompare(b.call) ||
        a.ticker.localeCompare(b.ticker),
    );
  }, [entries, filter, query]);

  const isFiltered = filter !== "ALL" || query.trim().length > 0;

  return (
    <div className="space-y-4">
      <div className={`flex flex-col gap-3 border-b pb-3 sm:flex-row sm:items-end sm:justify-between ${HAIR}`}>
        <div className="min-w-0">
          <div className={`font-mono text-[9px] uppercase tracking-[0.22em] ${DIM}`}>
            Every call, checked
          </div>
          <h1 className={`mt-1 text-[21px] font-semibold leading-tight tracking-tight ${INK}`}>
            Past Results
          </h1>
          <p className={`mt-1 text-[11px] leading-relaxed ${BODY}`}>
            Every BUY and AVOID the desk gave, checked against each day&apos;s closing price.
            {sessionDate ? (
              <>
                {" "}
                Marked through <span className="font-mono tabular-nums text-[#D6DDE6]">{sessionDate}</span>.
              </>
            ) : null}
          </p>
        </div>
        <div className={`inline-flex w-full shrink-0 overflow-hidden border sm:w-auto ${HAIR}`}>
          {(["ALL", "BUY", "AVOID"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              aria-pressed={filter === tab}
              className={`flex-1 px-4 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] transition-colors sm:flex-none ${
                filter === tab
                  ? "bg-[#22303F] text-[#F2F5F9]"
                  : "text-[#A7B1BF] hover:bg-[#182231] hover:text-[#F2F5F9]"
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {loaded && stats.buyResolved === 0 && stats.avoidResolved === 0 && (
        <p className={`border-l-2 border-[#5B6778] px-3 py-1.5 text-[11px] leading-relaxed ${BODY}`}>
          <span className={`font-semibold ${INK}`}>No closed calls yet.</span> A BUY closes at its target, at its
          stop, or after 30 sessions. An AVOID is settled once the price moves 1% away from the call price.
        </p>
      )}

      {/* Headline audit metrics */}
      <div className={`grid grid-cols-2 border-l border-t sm:grid-cols-3 lg:grid-cols-6 ${HAIR}`}>
        <Stat
          label="Buy win rate"
          value={rate(stats.buyHitRatePct)}
          sub={stats.buyResolved ? `${stats.buyWins} won / ${stats.buyLosses} lost` : "none closed"}
          tone={stats.buyHitRatePct === null ? DIM : undefined}
        />
        <Stat
          label="Avoid was right"
          value={rate(stats.avoidRatePct)}
          sub={
            stats.avoidResolved
              ? `${stats.avoidConfirmed} right / ${stats.avoidMissed} wrong`
              : "none closed"
          }
          tone={stats.avoidRatePct === null ? DIM : undefined}
        />
        <Stat
          label="Avg BUY return"
          value={signed(stats.avgBuyReturnPct)}
          sub={`${stats.buys} buys · best ${signed(stats.bestBuyReturnPct, 1)}`}
          tone={(stats.avgBuyReturnPct ?? 0) >= 0 ? UP : DOWN}
        />
        <Stat
          label="Avg drop avoided"
          value={signed(stats.avgAvoidReturnPct)}
          sub={`${stats.avoids} avoids · plus = drop avoided`}
          tone={(stats.avgAvoidReturnPct ?? 0) >= 0 ? UP : DOWN}
        />
        <Stat
          label="Avg closed return"
          value={signed(stats.avgReturnPct)}
          sub={`${closedRows.length} closed calls`}
          tone={(stats.avgReturnPct ?? 0) >= 0 ? UP : DOWN}
        />
        <Stat
          label="Still open"
          value={String(stats.open)}
          sub={`of ${stats.total} calls · ${stats.buys} BUY / ${stats.avoids} AVOID`}
        />
      </div>

      <div className={`overflow-hidden border ${HAIR}`}>
        {/* Toolbar */}
        <div className={`flex flex-col gap-2 border-b p-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 ${HAIR}`}>
          <div className="relative w-full sm:max-w-xs">
            <span className={`pointer-events-none absolute inset-y-0 left-2.5 flex items-center ${DIM}`}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <circle cx="11" cy="11" r="7" />
                <path d="M20 20l-3.5-3.5" />
              </svg>
            </span>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search ticker, date, result…"
              aria-label="Search the audit ledger"
              className={`w-full border bg-[#0B0F14] py-1.5 pl-8 pr-2.5 font-mono text-[11px] text-[#F2F5F9] placeholder:text-[#8B96A5] focus:border-[#5B6778] focus:outline-none ${HAIR}`}
            />
          </div>
          <div className={`flex items-center gap-2.5 font-mono text-[10px] tabular-nums ${DIM}`}>
            <span>
              <span className="text-[#D6DDE6]">{rows.length}</span> of {entries.length} rows
            </span>
            {isFiltered && (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setFilter("ALL");
                }}
                className={`border px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.12em] text-[#A7B1BF] transition-colors hover:bg-[#182231] hover:text-[#F2F5F9] ${HAIR}`}
              >
                Reset
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch]">
          <table className="w-full min-w-[1120px] text-left font-mono text-[11px]">
            <thead
              className={`sticky top-0 z-10 border-b bg-[#0B0F14] text-[9px] uppercase tracking-[0.14em] text-[#8B96A5] ${HAIR}`}
            >
              <tr>
                <th className="px-2.5 py-2 font-medium">Date</th>
                <th className="px-2.5 py-2 font-medium">Ticker</th>
                <th className="px-2.5 py-2 font-medium">Call</th>
                <th className="px-2.5 py-2 text-right font-medium">Entry</th>
                <th className="px-2.5 py-2 text-right font-medium">Stop</th>
                <th className="px-2.5 py-2 text-right font-medium">Target</th>
                <th className="px-2.5 py-2 text-right font-medium">Exit</th>
                <th className="px-2.5 py-2 text-right font-medium">Last price</th>
                <th className="px-2.5 py-2 text-right font-medium">Return</th>
                <th className="px-2.5 py-2 text-right font-medium">Best</th>
                <th className="px-2.5 py-2 text-right font-medium">Worst</th>
                <th className="px-2.5 py-2 text-right font-medium">Sessions</th>
                <th className="px-2.5 py-2 font-medium">Result</th>
                <th className="px-2.5 py-2 font-sans font-medium">Why</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((entry, index) => {
                const ret = returnPct(entry);
                const mark = entry.exitPrice ?? latestPrice(entry);
                const tone = statusTone(entry.status);
                return (
                  <tr
                    key={`${entry.date}-${entry.ticker}-${entry.call}-${index}`}
                    className="border-b border-[#1E2833] transition-colors last:border-b-0 hover:bg-[#161F2B]"
                  >
                    <td className={`whitespace-nowrap px-2.5 py-[7px] text-[10px] tabular-nums ${MUTED}`}>
                      {entry.date}
                    </td>
                    <td className={`whitespace-nowrap px-2.5 py-[7px] text-[12px] font-semibold tracking-wide ${INK}`}>
                      {entry.ticker}
                    </td>
                    <td className={`whitespace-nowrap px-2.5 py-[7px] text-[10px] font-semibold tracking-[0.1em] ${
                      entry.call === "BUY" ? UP : DOWN
                    }`}>
                      {entry.call}
                    </td>
                    <td className={`whitespace-nowrap px-2.5 py-[7px] text-right tabular-nums text-[#D6DDE6]`}>
                      {num(entryPrice(entry))}
                    </td>
                    <td className={`whitespace-nowrap px-2.5 py-[7px] text-right tabular-nums text-[#D9A29C]`}>
                      {num(entry.stop)}
                    </td>
                    <td className={`whitespace-nowrap px-2.5 py-[7px] text-right tabular-nums text-[#A6D2C0]`}>
                      {num(entry.target)}
                    </td>
                    <td className={`whitespace-nowrap px-2.5 py-[7px] text-right tabular-nums ${MUTED}`}>
                      {num(entry.exitPrice)}
                    </td>
                    <td className={`whitespace-nowrap px-2.5 py-[7px] text-right font-semibold tabular-nums ${INK}`}>
                      {num(mark)}
                    </td>
                    <td
                      className={`whitespace-nowrap px-2.5 py-[7px] text-right font-semibold tabular-nums ${
                        ret >= 0 ? UP : DOWN
                      }`}
                    >
                      {signed(ret, 1)}
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-[7px] text-right tabular-nums text-[#9CC0B2]">
                      {signed(entry.maxGainPct, 1)}
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-[7px] text-right tabular-nums text-[#D9A29C]">
                      {signed(entry.maxDrawdownPct, 1)}
                    </td>
                    <td className={`whitespace-nowrap px-2.5 py-[7px] text-right tabular-nums ${MUTED}`}>
                      {entry.sessionsElapsed ?? "–"}
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-[7px]">
                      <span className="inline-flex items-baseline gap-1.5">
                        <span className={`h-1 w-1 shrink-0 translate-y-[-1px] rounded-full ${tone.dot}`} />
                        <span className={`text-[10px] ${tone.text}`}>{plain(entry.status)}</span>
                      </span>
                    </td>
                    <td className="max-w-[19rem] px-2.5 py-[7px] font-sans" title={entry.notes}>
                      <span className={`block truncate text-[10px] font-medium ${MUTED}`}>
                        {plain(entry.label ?? entry.call)}
                      </span>
                      <span className={`block truncate text-[10px] ${DIM}`}>{entry.notes}</span>
                    </td>
                  </tr>
                );
              })}
              {loaded && rows.length === 0 && (
                <tr>
                  <td colSpan={14} className={`px-4 py-7 text-center font-sans text-[11px] ${DIM}`}>
                    {isFiltered
                      ? "No call matches this filter — clear the search to see the full list."
                      : "No calls yet — the list fills each time the close is processed."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className={`flex flex-wrap items-center justify-between gap-2 border-t px-2.5 py-2 font-mono text-[10px] tabular-nums ${HAIR} ${DIM}`}>
          <span>
            {stats.buyWins} hit target · {stats.buyLosses} stopped or timed out · {stats.avoidConfirmed} avoids
            were right · {stats.open} still open
          </span>
          <span className="lg:hidden">Swipe the table sideways.</span>
        </div>
      </div>
    </div>
  );
}
