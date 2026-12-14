"use client";

import { useEffect, useMemo, useState } from "react";

import {
  STATUS_ACTIVE,
  STATUS_EXTENDED,
  STATUS_OFF,
  STATUS_WATCH,
  buildTapeMap,
  fixedPct,
  holdPlan,
  priorityOf,
  readSeason,
  signedPct,
  tapeConfirmed,
  tapeLabel,
  turnoverOf,
  volumeLabel,
  type Action,
  type MatrixPayload,
  type MatrixTicker,
  type Priority,
  type TapeEntry,
} from "@/lib/seasonalIntel";

/* ------------------------------------------------------------------ types */

type LatestLite = { sessionDate?: string };
type AlphaLite = { sessionDate?: string };

type Row = {
  ticker: MatrixTicker;
  season: ReturnType<typeof readSeason>;
  tape: TapeEntry | null;
  priority: Priority;
  action: Action;
  reason: string;
  hold: ReturnType<typeof holdPlan>;
};

/* ---------------------------------------------------------------- helpers */

const PAGE_SIZE = 25;

const STATUSES = [STATUS_ACTIVE, STATUS_EXTENDED, STATUS_WATCH, STATUS_OFF] as const;

const ACTION_TONE: Record<Action, string> = {
  "Buy Now": "psx-edge-up psx-up-soft psx-up",
  "Buy on weak days": "psx-edge-up psx-up-soft psx-up",
  Wait: "psx-hair psx-hover psx-body",
};

const PRIORITY_TONE: Record<Priority, string> = {
  1: "psx-edge-up psx-up-soft psx-up",
  2: "psx-edge-warn psx-warn-soft psx-warn",
  3: "psx-hair psx-hover psx-body",
};

const PRIORITY_LABEL: Record<Priority, string> = {
  1: "P1 · Buy now",
  2: "P2 · Buy dips",
  3: "P3 · Wait",
};

const shortStatus = (status: string) => {
  if (status === STATUS_ACTIVE) return "BUY WINDOW";
  if (status === STATUS_EXTENDED) return "TOO HIGH";
  if (status === STATUS_WATCH) return "COMING SOON";
  return "SEASON CLOSED";
};

/** Turnover in the units a PSX desk quotes. */
const rupees = (value: number | null | undefined) => {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (value >= 1_000_000_000) return `Rs ${(value / 1_000_000_000).toFixed(2)}bn`;
  if (value >= 1_000_000) return `Rs ${(value / 1_000_000).toFixed(1)}mn`;
  if (value >= 1_000) return `Rs ${(value / 1_000).toFixed(0)}k`;
  return `Rs ${value.toFixed(0)}`;
};

function PriorityCard({ row }: { row: Row }) {
  const { ticker, season, tape, priority, action, reason, hold } = row;
  return (
    <article className="psx-stock-row px-4 py-3.5 sm:py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="font-mono text-[15px] font-semibold tracking-wide psx-ink">
            {ticker.ticker}
          </span>
          <span className="font-mono text-[13px] psx-muted">{ticker.sector}</span>
          <span
            className={`rounded border px-1.5 py-0.5 font-mono text-[12px] font-semibold ${
              PRIORITY_TONE[priority]
            }`}
          >
            {PRIORITY_LABEL[priority]}
          </span>
          <span
            className={`rounded border px-1.5 py-0.5 font-mono text-[12px] font-semibold ${
              ACTION_TONE[action]
            }`}
          >
            {action}
          </span>
          {tapeConfirmed(tape) && (
            <span className="rounded border psx-edge-up psx-up-soft px-1.5 py-0.5 font-mono text-[12px] font-semibold psx-up">
              Best Month + Tape Backed
            </span>
          )}
        </div>
        <div className="flex items-baseline gap-3 font-mono text-[15px] tabular-nums">
          <span className="psx-ink">{ticker.lastClose.toFixed(2)}</span>
          <span className="text-[13px] psx-muted">{rupees(turnoverOf(ticker))}/day</span>
        </div>
      </div>

      <p className="mt-1.5 text-[14px] leading-relaxed psx-body">
        <span className="mr-1.5 font-mono text-[12px] uppercase tracking-[0.16em] psx-dim">
          Why it ranks here
        </span>
        {reason} {season.monthLabel} is a buy month · 60-day win {fixedPct(season.win60)} · avg 60-day{" "}
        {signedPct(season.avg60)} · avg 90-day {signedPct(season.avg90)} · range position{" "}
        {fixedPct(season.rangePos)}.
      </p>

      <p className="mt-1 text-[14px] leading-relaxed psx-muted">
        <span className="mr-1.5 font-mono text-[12px] uppercase tracking-[0.16em] psx-dim">
          Data backing
        </span>
        {tapeLabel(tape)} · {volumeLabel(tape)} · 60-day win{" "}
        {fixedPct(ticker.accumulationWindowStats.forward60.winRatePct)} · 90-day win{" "}
        {fixedPct(ticker.accumulationWindowStats.forward90.winRatePct)} · typical bad year{" "}
        {signedPct(ticker.accumulationWindowStats.forward60.p25Pct)}.
      </p>

      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 border-t psx-hair pt-2 font-mono text-[13px] tabular-nums psx-ink">
        <span>
          <span className="mr-1 uppercase tracking-[0.14em] psx-dim">Hold</span>
          {hold.holdLabel} · sell into {hold.exitLabel}
        </span>
        <span className="max-w-full text-[13px] leading-snug psx-muted">{hold.riskCue}</span>
      </div>
    </article>
  );
}

/* ------------------------------------------------------------------- page */

export default function SeasonalityPage() {
  const [data, setData] = useState<MatrixPayload | null>(null);
  const [latest, setLatest] = useState<LatestLite | null>(null);
  const [alpha, setAlpha] = useState<AlphaLite | null>(null);
  const [error, setError] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [sectorFilter, setSectorFilter] = useState<string>("ALL");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);

  useEffect(() => {
    const load = <T,>(file: string, required = false) =>
      fetch(file)
        .then((res) => (res.ok ? (res.json() as Promise<T>) : Promise.reject(new Error(`HTTP ${res.status}`))))
        .catch((err) => {
          if (required) throw err;
          return null;
        });

    Promise.all([
      load<MatrixPayload>("/data/seasonality_matrix.json", true),
      load<LatestLite>("/data/latest.json"),
      load<AlphaLite>("/data/daily_alpha_brief.json"),
    ])
      .then(([matrix, desk, brief]) => {
        setData(matrix);
        setLatest(desk);
        setAlpha(brief);
      })
      .catch((err) => {
        console.error("[Seasonality] matrix load failed:", err);
        setError(true);
      });
  }, []);

  const allTickers = useMemo(
    () => (data ? data.sectors.flatMap((sector) => sector.tickers) : []),
    [data],
  );

  const tapeMap = useMemo(() => buildTapeMap(latest, alpha), [latest, alpha]);

  const monthIndex = useMemo(() => {
    const iso = latest?.sessionDate;
    if (iso) {
      const parsed = new Date(iso);
      if (!Number.isNaN(parsed.getTime())) return parsed.getUTCMonth() + 1;
    }
    return data?.meta.currentMonth ?? new Date().getMonth() + 1;
  }, [latest, data]);

  const rows = useMemo<Row[]>(
    () =>
      allTickers.map((ticker) => {
        const season = readSeason(ticker, monthIndex);
        const tape = tapeMap.get(ticker.ticker) ?? null;
        const read = priorityOf(ticker, season, tape);
        return {
          ticker,
          season,
          tape,
          priority: read.priority,
          action: read.action,
          reason: read.reason,
          hold: holdPlan(ticker, season),
        };
      }),
    [allTickers, monthIndex, tapeMap],
  );

  const priorityNow = useMemo(
    () =>
      rows
        .filter((row) => row.priority === 1)
        .sort((a, b) => b.season.win60 - a.season.win60),
    [rows],
  );

  const priorityDips = useMemo(
    () =>
      rows
        .filter((row) => row.priority === 2)
        .sort(
          (a, b) => b.season.win60 - a.season.win60 || b.season.avg90 - a.season.avg90,
        ),
    [rows],
  );

  const priorityWait = useMemo(
    () =>
      rows
        .filter((row) => row.priority === 3)
        .sort(
          (a, b) =>
            Number(b.season.inPeakMonth) - Number(a.season.inPeakMonth) ||
            b.season.win60 - a.season.win60,
        ),
    [rows],
  );

  /** Explorer: highest actionability first, then the strongest history. */
  const filtered = useMemo(() => {
    const needle = query.trim().toUpperCase();
    return rows
      .filter((row) => {
        if (statusFilter !== "ALL" && row.ticker.status !== statusFilter) return false;
        if (sectorFilter !== "ALL" && row.ticker.sector !== sectorFilter) return false;
        if (
          needle &&
          !row.ticker.ticker.includes(needle) &&
          !row.ticker.sector.toUpperCase().includes(needle)
        )
          return false;
        return true;
      })
      .sort(
        (a, b) =>
          a.priority - b.priority ||
          b.season.win60 - a.season.win60 ||
          b.season.avg90 - a.season.avg90,
      );
  }, [rows, statusFilter, sectorFilter, query]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageRows = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  // Any filter change invalidates the page offset; reset before paint.
  useEffect(() => {
    setPage(1);
  }, [statusFilter, sectorFilter, query]);

  if (error) {
    return (
      <div className="rounded-2xl border psx-edge-warn psx-sunken p-6 text-sm psx-warn">
        No seasonal data file found. Run{" "}
        <code className="rounded psx-surface px-1.5 py-0.5 font-mono text-[13px] psx-warn">
          python backend/src/quant/seasonality.py
        </code>{" "}
        to build <span className="font-mono text-[13px]">frontend/public/data/seasonality_matrix.json</span>.
      </div>
    );
  }

  if (!data) {
    return (
      <div className="rounded-2xl border psx-hair psx-sunken p-8 text-center font-mono text-[13px] psx-muted">
        Loading seasonal data…
      </div>
    );
  }

  const { summary } = data;
  const sectorOptions = data.sectors.map((sector) => sector.sector);
  const currentMonthLabel =
    monthIndex >= 1 && monthIndex <= 12
      ? ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][
          monthIndex - 1
        ]
      : data.meta.currentMonthLabel;

  return (
    <div className="space-y-5">
      {/* header */}
      <div className="flex flex-col gap-3 border-b psx-hair pb-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[20px] font-semibold tracking-tight psx-ink sm:text-[24px]">
              Best Months
            </h1>
            <span className="rounded border psx-edge-up psx-up-soft px-2 py-0.5 font-mono text-[15px] font-semibold psx-up">
              {currentMonthLabel.toUpperCase()} · RANKED BY ACTION
            </span>
          </div>
          <p className="mt-1 text-[14px] leading-relaxed psx-body">
            {priorityNow.length} to buy now with today&apos;s tape · {priorityDips.length} to buy on
            weak days · {priorityWait.length} to wait. Each share shows its history, today&apos;s tape,
            the holding window and the exit cue.
          </p>
        </div>
        <div className="font-mono text-[13px] psx-muted lg:text-right">
          <div className="tabular-nums">
            {summary.tickersAnalyzed} tickers · {data.sessionRange.sectors} sectors
          </div>
          <div>
            {data.sessionRange.from ?? "—"} → {data.sessionRange.to ?? "—"} · generated{" "}
            {data.generatedAt.slice(0, 10)}
          </div>
          <div className="tabular-nums">tape read {latest?.sessionDate ?? "not stored"}</div>
        </div>
      </div>

      {/* ------------------------------------------------ priority 1 */}
      <section className="overflow-hidden rounded-2xl border psx-edge-up psx-surface">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b psx-hair px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] font-semibold tracking-tight psx-ink">Priority 1 · Buy Now</h2>
              <span className="rounded border psx-edge-up psx-up-soft px-1.5 py-0.5 font-mono text-[14px] font-semibold psx-up">
                BEST MONTH + TAPE BACKED
              </span>
              <span className="font-mono text-[15px] tabular-nums psx-muted">
                {priorityNow.length}
              </span>
            </div>
            <p className="mt-0.5 text-[14px] leading-snug psx-muted">
              A strong buy month, price in the lower part of its 3-year range, enough daily turnover,
              and today&apos;s press or momentum list names it.
            </p>
          </div>
        </header>

        {priorityNow.length === 0 ? (
          <p className="px-4 py-8 text-center text-[13px] psx-muted">
            No share has both a strong buy month and today&apos;s tape backing. Do not force a trade.
          </p>
        ) : (
          <div className="divide-y psx-divide">
            {priorityNow.map((row) => (
              <PriorityCard key={`${row.ticker.sector}-${row.ticker.ticker}`} row={row} />
            ))}
          </div>
        )}
      </section>

      {/* ------------------------------------------------ priority 2 */}
      <section className="overflow-hidden rounded-2xl border psx-edge-warn psx-surface">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b psx-hair px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] font-semibold tracking-tight psx-ink">
                Priority 2 · Buy on weak days
              </h2>
              <span className="rounded border psx-edge-warn psx-warn-soft px-1.5 py-0.5 font-mono text-[14px] font-semibold psx-warn">
                ACCUMULATE ON DIPS
              </span>
              <span className="font-mono text-[15px] tabular-nums psx-muted">
                {priorityDips.length}
              </span>
            </div>
            <p className="mt-0.5 text-[14px] leading-snug psx-muted">
              The good months are open and the history is strong, but today&apos;s tape is quiet. Buy
              small on down days and add only when volume turns up.
            </p>
          </div>
        </header>

        {priorityDips.length === 0 ? (
          <p className="px-4 py-8 text-center text-[13px] psx-muted">
            No liquid share is in a strong buy month without tape confirmation right now.
          </p>
        ) : (
          <div className="divide-y psx-divide">
            {priorityDips.map((row) => (
              <PriorityCard key={`${row.ticker.sector}-${row.ticker.ticker}`} row={row} />
            ))}
          </div>
        )}
      </section>

      {/* ------------------------------------------------ priority 3 */}
      <section className="overflow-hidden rounded-2xl border psx-hair psx-surface">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b psx-hair px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] font-semibold tracking-tight psx-ink">
                Priority 3 · Too high or wait
              </h2>
              <span className="rounded border psx-hair psx-hover px-1.5 py-0.5 font-mono text-[14px] font-semibold psx-body">
                NO NEW BUY
              </span>
              <span className="font-mono text-[15px] tabular-nums psx-muted">
                {priorityWait.length}
              </span>
            </div>
            <p className="mt-0.5 text-[14px] leading-snug psx-muted">
              Price already ran up, the buy window is closed, the history is weak, or the share trades
              too little. The peak month is the place to sell, not to start a buy.
            </p>
          </div>
        </header>

        <ul className="divide-y psx-divide">
          {priorityWait.slice(0, 12).map((row) => (
            <li key={`${row.ticker.sector}-${row.ticker.ticker}`} className="psx-stock-row px-4 py-3">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[15px] font-semibold psx-ink">
                    {row.ticker.ticker}
                  </span>
                  <span className="font-mono text-[13px] psx-muted">{row.ticker.sector}</span>
                  <span className={`rounded border px-1.5 py-0.5 font-mono text-[12px] font-semibold ${PRIORITY_TONE[3]}`}>
                    {PRIORITY_LABEL[3]}
                  </span>
                  <span className="rounded border psx-hair px-1.5 py-0.5 font-mono text-[12px] font-semibold psx-body">
                    {row.action}
                  </span>
                </div>
                <span className="font-mono text-[13px] tabular-nums psx-body">
                  win 60d {fixedPct(row.season.win60)} · avg 90d {signedPct(row.season.avg90)} · range{" "}
                  {fixedPct(row.season.rangePos)}
                </span>
              </div>
              <p className="mt-1 text-[14px] leading-snug psx-muted">
                {row.reason} {row.ticker.peakMonths.length > 0 ? `Peak months ${row.ticker.peakMonths.join(", ")}.` : ""}
              </p>
            </li>
          ))}
        </ul>

        {priorityWait.length > 12 && (
          <p className="border-t psx-hair px-4 py-2 font-mono text-[13px] psx-muted">
            +{priorityWait.length - 12} more in the full list below — sorted by priority.
          </p>
        )}
      </section>

      {/* --------------------------------------------------------- explorer */}
      <section className="overflow-hidden rounded-2xl border psx-hair psx-surface">
        <div className="flex flex-col gap-3 border-b psx-hair p-3 sm:p-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-1">
            {(["ALL", ...STATUSES] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setStatusFilter(option)}
                aria-pressed={statusFilter === option}
                className={`rounded border px-2 py-1 font-mono text-[13px] font-semibold transition-colors ${
                  statusFilter === option
                    ? "psx-edge-up psx-up-soft psx-up"
                    : "psx-hair psx-sunken psx-body psx-row"
                }`}
              >
                {option === "ALL" ? "ALL" : shortStatus(option)}
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <select
              value={sectorFilter}
              onChange={(event) => setSectorFilter(event.target.value)}
              aria-label="Filter by sector"
              className="rounded border psx-hair psx-sunken px-2 py-1.5 font-mono text-[13px] psx-ink psx-focus focus:outline-none"
            >
              <option value="ALL">All sectors</option>
              {sectorOptions.map((sector) => (
                <option key={sector} value={sector}>
                  {sector}
                </option>
              ))}
            </select>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search ticker…"
              aria-label="Search tickers"
              className="w-full rounded border psx-hair psx-sunken px-2.5 py-1.5 font-mono text-[13px] psx-ink psx-placeholder psx-focus focus:outline-none sm:w-44"
            />
            <span className="font-mono text-[13px] tabular-nums psx-muted">
              {filtered.length} rows
            </span>
          </div>
        </div>

        {/* desktop / tablet table */}
        <div className="hidden overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch] md:block">
          <table className="psx-table-rows w-full min-w-[1080px] text-left font-mono text-[13px]">
            <thead className="psx-sunken text-[12px] uppercase tracking-wide psx-muted">
              <tr>
                <th className="sticky left-0 z-10 psx-sunken px-3 py-2">Priority</th>
                <th className="px-3 py-2">Ticker</th>
                <th className="px-3 py-2">Sector</th>
                <th className="px-3 py-2">Action</th>
                <th className="px-3 py-2 text-right">Win 60d</th>
                <th className="px-3 py-2 text-right">Avg 90d</th>
                <th className="px-3 py-2 text-right">Range pos.</th>
                <th className="px-3 py-2">Tape</th>
                <th className="px-3 py-2">Hold / exit</th>
              </tr>
            </thead>
            <tbody className="divide-y psx-divide">
              {pageRows.map((row) => {
                const w60 = row.ticker.accumulationWindowStats.forward60;
                const w90 = row.ticker.accumulationWindowStats.forward90;
                return (
                  <tr key={`${row.ticker.sector}-${row.ticker.ticker}`} className="psx-row">
                    <td className="sticky left-0 z-10 whitespace-nowrap psx-raised px-3 py-2 backdrop-blur">
                      <span
                        className={`inline-block rounded border px-1.5 py-0.5 text-[12px] font-semibold ${PRIORITY_TONE[row.priority]}`}
                      >
                        {PRIORITY_LABEL[row.priority]}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 font-semibold psx-ink">
                      {row.ticker.ticker}
                      <span className="ml-1.5 text-[12px] font-normal psx-muted">
                        {rupees(turnoverOf(row.ticker))}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 psx-body">{row.ticker.sector}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <span
                        className={`inline-block rounded border px-1.5 py-0.5 text-[12px] font-semibold ${ACTION_TONE[row.action]}`}
                        title={row.reason}
                      >
                        {row.action}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums psx-ink">
                      {fixedPct(w60.winRatePct)}
                    </td>
                    <td
                      className={`whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums ${
                        w90.avgPct >= 0 ? "psx-up" : "psx-down"
                      }`}
                    >
                      {signedPct(w90.avgPct)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums psx-ink">
                      {fixedPct(row.season.rangePos)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-[12px] psx-body">
                      {tapeConfirmed(row.tape) ? "Backed" : row.tape ? "Flagged" : "None"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-[12px] psx-body">
                      {row.hold.holdLabel} · {row.hold.exitLabel}
                    </td>
                  </tr>
                );
              })}
              {pageRows.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-3 py-8 text-center psx-muted">
                    No tickers match this filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* mobile compact rows */}
        <ul className="divide-y psx-divide md:hidden">
          {pageRows.map((row) => {
            const w60 = row.ticker.accumulationWindowStats.forward60;
            const w90 = row.ticker.accumulationWindowStats.forward90;
            return (
              <li key={`${row.ticker.sector}-${row.ticker.ticker}`} className="psx-stock-row px-3 py-2.5">
                <div className="flex items-baseline justify-between gap-2">
                  <div className="flex min-w-0 items-baseline gap-1.5">
                    <span className="font-mono text-[15px] font-semibold psx-ink">
                      {row.ticker.ticker}
                    </span>
                    <span className="truncate font-mono text-[13px] psx-muted">
                      {row.ticker.sector}
                    </span>
                  </div>
                  <span
                    className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[12px] font-semibold ${PRIORITY_TONE[row.priority]}`}
                  >
                    {PRIORITY_LABEL[row.priority]}
                  </span>
                </div>
                <div className="mt-0.5 flex flex-wrap gap-x-3 font-mono text-[13px] tabular-nums psx-body">
                  <span>
                    range <span className="psx-ink">{fixedPct(row.season.rangePos)}</span>
                  </span>
                  <span>
                    60-day win <span className="psx-ink">{fixedPct(w60.winRatePct)}</span>
                  </span>
                  <span>
                    90-day avg{" "}
                    <span className={w90.avgPct >= 0 ? "psx-up" : "psx-down"}>
                      {signedPct(w90.avgPct)}
                    </span>
                  </span>
                  <span className="psx-muted">
                    {row.hold.holdLabel} · {row.hold.exitLabel}
                  </span>
                </div>
                <p className="mt-0.5 font-mono text-[12px] psx-muted">
                  {row.action} · {tapeConfirmed(row.tape) ? tapeLabel(row.tape) : "No tape backing"}
                </p>
              </li>
            );
          })}
          {pageRows.length === 0 && (
            <li className="px-3 py-8 text-center text-[13px] psx-muted">
              No tickers match this filter.
            </li>
          )}
        </ul>

        {/* pagination */}
        <div className="flex flex-col gap-2 border-t psx-hair px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[13px] leading-snug psx-muted">
            Ranked P1 → P3. Monthly samples overlap, so treat the win rates as a guide, not a promise.
          </p>
          <div className="flex items-center gap-2 font-mono text-[13px] tabular-nums psx-body">
            <button
              type="button"
              onClick={() => setPage(Math.max(1, currentPage - 1))}
              disabled={currentPage <= 1}
              className="rounded border psx-hair psx-sunken px-2 py-1 font-semibold psx-ink disabled:cursor-not-allowed disabled:opacity-40"
            >
              Prev
            </button>
            <span className="whitespace-nowrap">
              {currentPage} / {pageCount} · {filtered.length} rows
            </span>
            <button
              type="button"
              onClick={() => setPage(Math.min(pageCount, currentPage + 1))}
              disabled={currentPage >= pageCount}
              className="rounded border psx-hair psx-sunken px-2 py-1 font-semibold psx-ink disabled:cursor-not-allowed disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
