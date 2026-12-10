"use client";

import { useEffect, useMemo, useState } from "react";

/* ------------------------------------------------------------------ types */

type WindowStats = {
  samples: number;
  winRatePct: number;
  avgPct: number;
  medianPct: number;
  p25Pct: number;
  p75Pct: number;
  p90Pct: number;
  bestPct: number;
  worstPct: number;
  stdDevPct: number;
};

type CalendarCell = {
  month: number;
  label: string;
  samples: number;
  winRatePct: number;
  avgForward60Pct: number;
  avgForward90Pct: number;
  isPeak: boolean;
  isAccumulation: boolean;
};

type Position = {
  rangePositionPct: number;
  drawdownFromHighPct: number;
  offLowPct: number;
  rangeSpanPct?: number;
  momentum60Pct: number;
  lookbackSessions: number;
};

type MonthStat = {
  label: string;
  winRatePct: number;
  avgForward60Pct: number;
  medianForward60Pct: number;
  avgForward90Pct: number;
  p25Forward60Pct: number;
  p75Forward60Pct: number;
  bestForward60Pct: number;
  worstForward60Pct: number;
  samples: number;
  monthReturnAvgPct: number;
};

type TickerRecord = {
  ticker: string;
  sector: string;
  status: string;
  phaseNote: string;
  lastDate: string;
  lastClose: number;
  historyBars: number;
  yearsCovered: number;
  peakMonths: string[];
  accumulationMonths: string[];
  monthsUntilWindow: number;
  accumulationWindowStats: { forward60: WindowStats; forward90: WindowStats };
  peakWindowStats: { forward60: WindowStats; forward90?: WindowStats };
  bestMonth: string | null;
  bestMonthScore: number | null;
  position: Position;
  liquidity?: { avgTurnoverPkr: number; avgVolume: number; liquid: boolean };
  avgTurnoverPkr?: number;
  avgVolume?: number;
  liquid?: boolean;
  extended?: boolean;
  reason?: string | null;
  guardReasons?: string[];
  ret20dPct?: number | null;
  swingPositionPct?: number | null;
  bearishDivergence?: boolean;
  divergenceType?: string | null;
  divergenceNote?: string | null;
  calendar: CalendarCell[];
  statsByMonth: Record<string, MonthStat>;
};

type SectorRow = {
  sector: string;
  status: string;
  members: number;
  activeCount: number;
  watchCount: number;
  extendedCount?: number;
  offSeasonCount: number;
  peakMonths: string[];
  accumulationMonths: string[];
  rationale: string;
  bestMonth: string | null;
  bestMonthAvgForward60Pct: number;
  accumulationWindow: { forward60: WindowStats; forward90: WindowStats };
  peakWindow: { forward60: WindowStats };
  calendar: CalendarCell[];
  tickers: TickerRecord[];
};

type LiquidityGate = {
  turnoverWindow: number;
  minAvgTurnoverPkr: number;
  minAvgVolume: number;
  minPricePkr: number;
};

type SeasonalityPayload = {
  generatedAt: string;
  meta: {
    name: string;
    currentMonth: number;
    currentMonthLabel: string;
    forwardWindows: number[];
    minHistoryBars: number;
    positionFilter: Record<string, number>;
    liquidityGate?: LiquidityGate;
    statusDefinitions: Record<string, string>;
    method: string;
  };
  sessionRange: { from: string | null; to: string | null; tickers: number; sectors: number };
  summary: {
    tickersAnalyzed: number;
    activeWindows: number;
    extendedWindows?: number;
    sectorsActive: number;
    sectorsWatching: number;
    sectorsOffSeason: number;
  };
  activeWindows: Array<{
    ticker: string;
    sector: string;
    status: string;
    monthsUntilWindow: number;
    rangePositionPct: number;
    drawdownFromHighPct: number;
    winRate60Pct: number;
    avgForward60Pct: number;
    avgForward90Pct: number;
    lastClose: number;
    lastDate: string;
    avgTurnoverPkr?: number;
    avgVolume?: number;
    liquid?: boolean;
    medianForward60Pct?: number;
  }>;
  sectors: SectorRow[];
};

/* ---------------------------------------------------------------- helpers */

const STATUS_ACTIVE = "ACCUMULATION WINDOW ACTIVE";
const STATUS_WATCH = "WATCH";
const STATUS_EXTENDED = "EXTENDED / WAIT PULLBACK";
const STATUS_OFF = "OFF-SEASON";
const STATUSES = [STATUS_ACTIVE, STATUS_EXTENDED, STATUS_WATCH, STATUS_OFF] as const;

const PAGE_SIZE = 25;
const MAX_RANGE_PCT = 45;

type Action = "Buy on weak days" | "Wait for a signal" | "Too high, wait" | "Skip";

const ACTION_TONE: Record<Action, string> = {
  "Buy on weak days": "border-[#2E4A40] bg-[#10211B] text-emerald-300",
  "Wait for a signal": "border-[#4A4128] bg-[#221B0E] text-amber-300",
  "Too high, wait": "border-[#4A3030] bg-[#221215] text-rose-300",
  Skip: "border-[#334155] bg-[#161F2B] text-[#C2CAD5]",
};

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const statusTone = (status: string) => {
  if (status === STATUS_ACTIVE) return "border-[#2E4A40] bg-[#10211B] text-emerald-300";
  if (status === STATUS_EXTENDED) return "border-[#4A3030] bg-[#221215] text-rose-300";
  if (status === STATUS_WATCH) return "border-[#4A4128] bg-[#221B0E] text-amber-300";
  return "border-[#334155] bg-[#161F2B] text-[#C2CAD5]";
};

const shortStatus = (status: string) => {
  if (status === STATUS_ACTIVE) return "BUY WINDOW";
  if (status === STATUS_EXTENDED) return "TOO HIGH";
  if (status === STATUS_WATCH) return "COMING SOON";
  return "SEASON CLOSED";
};

const signed = (value: number, digits = 2) =>
  `${value >= 0 ? "+" : ""}${value.toFixed(digits)}%`;

/** Turnover in the units a PSX desk quotes. */
const rupees = (value: number | null | undefined) => {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (value >= 1_000_000_000) return `Rs ${(value / 1_000_000_000).toFixed(2)}bn`;
  if (value >= 1_000_000) return `Rs ${(value / 1_000_000).toFixed(1)}mn`;
  if (value >= 1_000) return `Rs ${(value / 1_000).toFixed(0)}k`;
  return `Rs ${value.toFixed(0)}`;
};

const isLiquid = (t: TickerRecord) =>
  t.liquid ?? t.liquidity?.liquid ?? (t.avgTurnoverPkr ?? 0) >= 5_000_000;

const turnoverOf = (t: TickerRecord) => t.avgTurnoverPkr ?? t.liquidity?.avgTurnoverPkr ?? 0;

/** The one decision the desk needs. */
function playAction(t: TickerRecord): Action {
  if (t.status === STATUS_EXTENDED || t.extended) return "Too high, wait";
  if (t.status === STATUS_ACTIVE && isLiquid(t)) return "Buy on weak days";
  if (t.status === STATUS_ACTIVE || t.status === STATUS_WATCH) return "Wait for a signal";
  if (t.position.rangePositionPct <= MAX_RANGE_PCT && isLiquid(t)) return "Wait for a signal";
  return "Skip";
}

/** Months from the current calendar month to a window month, wrapping the year. */
function monthsUntil(currentMonth: number, targetMonth: number) {
  return (targetMonth - currentMonth + 12) % 12;
}

function nextWindowIn(sector: SectorRow, currentMonth: number) {
  const offsets = sector.accumulationMonths
    .map((label) => MONTHS.indexOf(label) + 1)
    .filter((month) => month > 0)
    .map((month) => {
      const delta = monthsUntil(currentMonth, month);
      return delta === 0 ? 12 : delta;
    });
  if (offsets.length === 0) return null;
  const delta = Math.min(...offsets);
  if (delta > 3) return null;
  return { delta, month: MONTHS[(currentMonth + delta - 1) % 12] };
}

/* ------------------------------------------------------------------- page */

export default function SeasonalityPage() {
  const [data, setData] = useState<SeasonalityPayload | null>(null);
  const [error, setError] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [sectorFilter, setSectorFilter] = useState<string>("ALL");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);

  useEffect(() => {
    fetch("/data/seasonality_matrix.json")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((payload: SeasonalityPayload) => setData(payload))
      .catch((err) => {
        console.error("[Seasonality] matrix load failed:", err);
        setError(true);
      });
  }, []);

  const allTickers = useMemo(
    () => (data ? data.sectors.flatMap((sector) => sector.tickers) : []),
    [data],
  );

  const sectorByName = useMemo(() => {
    const map = new Map<string, SectorRow>();
    for (const sector of data?.sectors ?? []) map.set(sector.sector, sector);
    return map;
  }, [data]);

  /** Action Now: liquid names whose calendar is open and price is still in range. */
  const actionNow = useMemo(
    () =>
      allTickers
        .filter(
          (t) =>
            t.status === STATUS_ACTIVE &&
            isLiquid(t) &&
            t.position.rangePositionPct <= MAX_RANGE_PCT,
        )
        .sort(
          (a, b) =>
            b.accumulationWindowStats.forward60.winRatePct -
            a.accumulationWindowStats.forward60.winRatePct,
        ),
    [allTickers],
  );

  /** Guarded: calendar open but already run up, or distributing into divergence. */
  const extendedNow = useMemo(
    () =>
      allTickers
        .filter((t) => (t.status === STATUS_EXTENDED || t.extended) && isLiquid(t))
        .sort(
          (a, b) =>
            Number(Boolean(b.bearishDivergence)) - Number(Boolean(a.bearishDivergence)) ||
            (b.ret20dPct ?? 0) - (a.ret20dPct ?? 0),
        ),
    [allTickers],
  );

  /** Upcoming Next: sectors opening within 3 months (WATCH is the one-month case). */
  const upcoming = useMemo(() => {
    if (!data) return [];
    const current = data.meta.currentMonth;
    return data.sectors
      .filter((sector) => sector.status !== STATUS_ACTIVE)
      .map((sector) => ({ sector, next: nextWindowIn(sector, current) }))
      .filter(
        (row): row is { sector: SectorRow; next: { delta: number; month: string } } =>
          row.next !== null,
      )
      .sort((a, b) => a.next.delta - b.next.delta);
  }, [data]);

  const tickers = useMemo(() => {
    const needle = query.trim().toUpperCase();
    return allTickers.filter((t) => {
      if (statusFilter !== "ALL" && t.status !== statusFilter) return false;
      if (sectorFilter !== "ALL" && t.sector !== sectorFilter) return false;
      if (needle && !t.ticker.includes(needle) && !t.sector.toUpperCase().includes(needle))
        return false;
      return true;
    });
  }, [allTickers, statusFilter, sectorFilter, query]);

  const pageCount = Math.max(1, Math.ceil(tickers.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageRows = tickers.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  // Any filter change invalidates the page offset; reset before paint.
  useEffect(() => {
    setPage(1);
  }, [statusFilter, sectorFilter, query]);

  if (error) {
    return (
      <div className="rounded-2xl border border-[#4A4128] bg-[#0B0F14] p-6 text-sm text-amber-300">
        No seasonal data file found. Run{" "}
        <code className="rounded bg-[#111827] px-1.5 py-0.5 font-mono text-xs text-amber-200">
          python backend/src/quant/seasonality.py
        </code>{" "}
        to build <span className="font-mono text-xs">frontend/public/data/seasonality_matrix.json</span>.
      </div>
    );
  }

  if (!data) {
    return (
      <div className="rounded-2xl border border-[#2A3444] bg-[#0B0F14] p-8 text-center font-mono text-xs text-[#A7B1BF]">
        Loading seasonal data…
      </div>
    );
  }

  const { summary, meta } = data;
  const sectorOptions = data.sectors.map((s) => s.sector);
  const gate = meta.liquidityGate;
  const turnoverGate = gate?.minAvgTurnoverPkr ?? 5_000_000;
  const activeSectors = data.sectors
    .filter((sector) => sector.status === STATUS_ACTIVE)
    .sort((a, b) => b.activeCount - a.activeCount);

  return (
    <div className="space-y-5">
      {/* header */}
      <div className="flex flex-col gap-3 border-b border-[#2A3444] pb-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-lg font-semibold tracking-tight text-[#F2F5F9] sm:text-xl">
              Seasonal Playbook
            </h1>
            <span className="rounded border border-[#2E4A40] bg-[#10211B] px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
              {meta.currentMonthLabel.toUpperCase()} · NOW &amp; UPCOMING
            </span>
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-[#C2CAD5]">
            {actionNow.length} liquid shares to buy now · {activeSectors.length} sectors in their good months ·{" "}
            {upcoming.length} opening in the next 3 months · {extendedNow.length} too high to buy.
            SBP Policy Rate: 12.00% · ceiling 13.00% · floor 11.00%.
          </p>
        </div>
        <div className="font-mono text-[10px] text-[#A7B1BF] lg:text-right">
          <div className="tabular-nums">
            {summary.tickersAnalyzed} tickers · {data.sessionRange.sectors} sectors
          </div>
          <div>
            {data.sessionRange.from ?? "—"} → {data.sessionRange.to ?? "—"} · generated{" "}
            {data.generatedAt.slice(0, 10)}
          </div>
        </div>
      </div>

      {/* ---------------------------------------------------- action now */}
      <section className="overflow-hidden rounded-2xl border border-[#2E4A40] bg-[#111827]">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2A3444] px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-[13px] font-semibold tracking-tight text-[#E9EEF4]">Buy Now</h2>
              <span className="rounded border border-[#2E4A40] bg-[#10211B] px-1.5 py-0.5 font-mono text-[9px] font-semibold text-emerald-300">
                BUY ON WEAK DAYS
              </span>
              <span className="font-mono text-[10px] tabular-nums text-[#A7B1BF]">
                {actionNow.length}
              </span>
            </div>
            <p className="mt-0.5 text-[11px] leading-snug text-[#A7B1BF]">
              The good months are open, the price is in the lower {MAX_RANGE_PCT}% of its 3-year range, and traded
              value is high enough to enter and exit. Buy on down days.
            </p>
          </div>
          {activeSectors.length > 0 && (
            <div className="flex flex-wrap gap-1 font-mono text-[9px]">
              {activeSectors.map((sector) => (
                <span
                  key={sector.sector}
                  className="rounded border border-[#2E4A40] bg-transparent px-1.5 py-0.5 text-emerald-300/90"
                  title={sector.rationale}
                >
                  {sector.sector}
                </span>
              ))}
            </div>
          )}
        </header>

        {actionNow.length === 0 ? (
          <p className="px-4 py-8 text-center text-xs text-[#A7B1BF]">
            No liquid share is in its good months right now — wait for prices to pull back.
          </p>
        ) : (
          <div>
            {/* desktop table */}
            <div className="hidden overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch] md:block">
              <table className="w-full min-w-[820px] text-left font-mono text-[11px]">
                <thead className="bg-[#0B0F14] text-[9px] uppercase tracking-wide text-[#A7B1BF]">
                  <tr>
                    <th className="px-3 py-2">Ticker</th>
                    <th className="px-3 py-2">Sector</th>
                    <th className="px-3 py-2 text-right">Range pos.</th>
                    <th className="px-3 py-2 text-right">Win 60d</th>
                    <th className="px-3 py-2 text-right">Win 90d</th>
                    <th className="px-3 py-2 text-right">Avg 90d</th>
                    <th className="px-3 py-2 font-sans normal-case">Why now</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#243040]">
                  {actionNow.map((t) => {
                    const w60 = t.accumulationWindowStats.forward60;
                    const w90 = t.accumulationWindowStats.forward90;
                    return (
                      <tr key={`${t.sector}-${t.ticker}`} className="hover:bg-[#182231]">
                        <td className="whitespace-nowrap px-3 py-2 font-semibold text-[#F2F5F9]">
                          {t.ticker}
                          <span className="ml-1.5 text-[9px] font-normal text-[#A7B1BF]">
                            {rupees(turnoverOf(t))}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-[#C2CAD5]">{t.sector}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-[#E4E9EF]">
                          {t.position.rangePositionPct.toFixed(0)}%
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-[#E4E9EF]">
                          {w60.winRatePct.toFixed(0)}%
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-[#E4E9EF]">
                          {w90.winRatePct.toFixed(0)}%
                        </td>
                        <td
                          className={`whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums ${
                            w90.avgPct >= 0 ? "text-emerald-300" : "text-rose-300"
                          }`}
                        >
                          {signed(w90.avgPct, 1)}
                        </td>
                        <td className="max-w-[22rem] px-3 py-2 font-sans text-[10px] leading-snug text-[#C2CAD5]">
                          {sectorByName.get(t.sector)?.rationale ?? t.phaseNote}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* mobile: two-line rows, no tall cards */}
            <ul className="divide-y divide-[#243040] md:hidden">
              {actionNow.map((t) => {
                const w60 = t.accumulationWindowStats.forward60;
                const w90 = t.accumulationWindowStats.forward90;
                return (
                  <li key={`${t.sector}-${t.ticker}`} className="px-3 py-2.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <div className="flex min-w-0 items-baseline gap-1.5">
                        <span className="font-mono text-sm font-semibold text-[#F2F5F9]">{t.ticker}</span>
                        <span className="truncate font-mono text-[9px] text-[#A7B1BF]">
                          {t.sector}
                        </span>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] tabular-nums text-[#D6DDE6]">
                        range pos. {t.position.rangePositionPct.toFixed(0)}%
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10px] tabular-nums text-[#C2CAD5]">
                      <span>
                        60-day win <span className="text-[#E4E9EF]">{w60.winRatePct.toFixed(0)}%</span>
                      </span>
                      <span>
                        90-day win <span className="text-[#E4E9EF]">{w90.winRatePct.toFixed(0)}%</span>
                      </span>
                      <span>
                        90-day avg{" "}
                        <span className={w90.avgPct >= 0 ? "text-emerald-300" : "text-rose-300"}>
                          {signed(w90.avgPct, 1)}
                        </span>
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 font-sans text-[10px] leading-snug text-[#A7B1BF]">
                      {sectorByName.get(t.sector)?.rationale ?? t.phaseNote}
                    </p>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>

      {/* --------------------------------------------------------- guarded */}
      {extendedNow.length > 0 && (
        <section className="overflow-hidden rounded-2xl border border-[#4A3030] bg-[#111827]">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2A3444] px-4 py-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[13px] font-semibold tracking-tight text-[#E9EEF4]">
                  Too High — Wait for a Pullback
                </h2>
                <span className="rounded border border-[#4A3030] bg-[#221215] px-1.5 py-0.5 font-mono text-[9px] font-semibold text-rose-300">
                  WAIT FOR A DROP
                </span>
                <span className="font-mono text-[10px] tabular-nums text-[#A7B1BF]">
                  {extendedNow.length}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-[#A7B1BF]">
                The good months are open, but the price already ran up and is slowing near its high. Do not buy yet —
                wait for a pullback. At a 12.00% SBP policy rate, paying a high price is the main risk.
              </p>
            </div>
          </header>

          <ul className="divide-y divide-[#243040]">
            {extendedNow.slice(0, 8).map((t) => (
              <li key={`${t.sector}-${t.ticker}`} className="px-4 py-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[13px] font-semibold text-[#F2F5F9]">{t.ticker}</span>
                    <span className="font-mono text-[10px] text-[#A7B1BF]">{t.sector}</span>
                    {t.bearishDivergence && (
                      <span
                        className="rounded border border-[#4A4128] bg-[#221B0E] px-1.5 py-0.5 font-mono text-[9px] font-semibold text-amber-300"
                        title={t.divergenceNote ?? "Price and volume disagree near the high"}
                      >
                        PRICE AND VOLUME DISAGREE ·{" "}
                        {t.divergenceType === "PRICE_VOLUME" ? "VOLUME" : "MOMENTUM"}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-x-3 font-mono text-[10px] tabular-nums text-[#C2CAD5]">
                    <span>
                      20D{" "}
                      <span className={(t.ret20dPct ?? 0) >= 0 ? "text-rose-300" : "text-emerald-300"}>
                        {(t.ret20dPct ?? 0) >= 0 ? "+" : ""}
                        {(t.ret20dPct ?? 0).toFixed(1)}%
                      </span>
                    </span>
                    <span>
                      swing{" "}
                      <span className="text-[#E4E9EF]">
                        {(t.swingPositionPct ?? 0).toFixed(0)}%
                      </span>
                    </span>
                  </div>
                </div>
                <p className="mt-1 text-[10px] leading-snug text-[#A7B1BF]">
                  {t.divergenceNote ??
                    `Up ${(t.ret20dPct ?? 0).toFixed(1)}% in 20 sessions and close to the top of its recent range — do not chase it.`}
                </p>
              </li>
            ))}
          </ul>

          {extendedNow.length > 8 && (
            <p className="border-t border-[#2A3444] px-4 py-2 font-mono text-[10px] text-[#A7B1BF]">
              +{extendedNow.length - 8} more — filter the list by TOO HIGH.
            </p>
          )}
        </section>
      )}

      {/* -------------------------------------------------------- upcoming */}
      <section className="rounded-2xl border border-[#4A4128] bg-[#111827]">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2A3444] px-4 py-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-[13px] font-semibold tracking-tight text-[#E9EEF4]">
                Exit — Sell Into the Peak Months
              </h2>
              <span className="font-mono text-[10px] tabular-nums text-amber-300">
                Sell into the peak months below
              </span>
            </div>
            <p className="mt-0.5 text-[11px] leading-snug text-[#A7B1BF]">
              Set alerts on the liquid shares now. Do not buy before the good months open. At a 12.00% SBP rate,
              buying early means the money sits idle for 1–3 months.
            </p>
          </div>
        </header>

        {upcoming.length === 0 ? (
          <p className="px-4 py-8 text-center text-xs text-[#A7B1BF]">
            Every sector is either in its good months now or more than 3 months away.
          </p>
        ) : (
          <ul className="divide-y divide-[#243040]">
            {upcoming.map(({ sector, next }) => {
              const monitors = sector.tickers
                .filter(isLiquid)
                .sort(
                  (a, b) =>
                    a.position.rangePositionPct - b.position.rangePositionPct ||
                    b.accumulationWindowStats.forward60.winRatePct -
                      a.accumulationWindowStats.forward60.winRatePct,
                )
                .slice(0, 3);
              return (
                <li key={sector.sector} className="bg-[#111827] px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-mono text-[12px] font-semibold text-[#E9EEF4]">
                        {sector.sector}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-amber-300">
                      {next.month} · {next.delta === 1 ? "next month" : `in ${next.delta} mo`}
                    </span>
                  </div>

                  <div className="mt-1 font-mono text-[9px] text-[#A7B1BF]">
                    buy months {sector.accumulationMonths.join("·") || "—"} · peak{" "}
                    {sector.peakMonths.join("·") || "—"}
                  </div>

                  <p className="mt-1.5 text-[10px] leading-snug text-[#C2CAD5]">
                    {sector.rationale}
                  </p>

                  <div className="mt-2 flex flex-wrap items-center gap-1">
                    <span className="font-mono text-[9px] uppercase tracking-wide text-[#94A0AE]">
                      watch list
                    </span>
                    {monitors.length === 0 ? (
                      <span className="font-mono text-[10px] text-[#94A0AE]">no liquid names</span>
                    ) : (
                      monitors.map((t) => (
                        <span
                          key={t.ticker}
                          className="rounded border border-[#334155] bg-[#0B0F14] px-1.5 py-0.5 font-mono text-[9px] text-[#D6DDE6]"
                          title={`range pos. ${t.position.rangePositionPct.toFixed(0)}% · 60-day win ${t.accumulationWindowStats.forward60.winRatePct.toFixed(0)}% · ${rupees(turnoverOf(t))}/day`}
                        >
                          {t.ticker} {t.position.rangePositionPct.toFixed(0)}%
                        </span>
                      ))
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* --------------------------------------------------------- explorer */}
      <section className="overflow-hidden rounded-2xl border border-[#2A3444] bg-[#111827]">
        <div className="flex flex-col gap-3 border-b border-[#2A3444] p-3 sm:p-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-1">
            {(["ALL", ...STATUSES] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setStatusFilter(option)}
                aria-pressed={statusFilter === option}
                className={`rounded border px-2 py-1 font-mono text-[10px] font-semibold transition-colors ${
                  statusFilter === option
                    ? "border-[#3A5C50] bg-[#10211B] text-emerald-300"
                    : "border-[#334155] bg-[#0B0F14] text-[#C2CAD5] hover:bg-[#111827]"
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
              className="rounded border border-[#334155] bg-[#0B0F14] px-2 py-1.5 font-mono text-[11px] text-[#E4E9EF] focus:border-emerald-500/60 focus:outline-none"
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
              className="w-full rounded border border-[#334155] bg-[#0B0F14] px-2.5 py-1.5 font-mono text-[11px] text-[#E4E9EF] placeholder:text-[#94A0AE] focus:border-emerald-500/60 focus:outline-none sm:w-44"
            />
            <span className="font-mono text-[10px] tabular-nums text-[#A7B1BF]">
              {tickers.length} rows
            </span>
          </div>
        </div>

        {/* desktop / tablet table */}
        <div className="hidden overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch] md:block">
          <table className="w-full min-w-[880px] text-left font-mono text-[11px]">
            <thead className="bg-[#0B0F14] text-[9px] uppercase tracking-wide text-[#A7B1BF]">
              <tr>
                <th className="sticky left-0 z-10 bg-[#0B0F14] px-3 py-2">Ticker</th>
                <th className="px-3 py-2">Sector</th>
                <th className="px-3 py-2">Action</th>
                <th className="px-3 py-2 text-right">Range pos.</th>
                <th className="px-3 py-2 text-right">Win 60d</th>
                <th className="px-3 py-2 text-right">Mid 60d</th>
                <th className="px-3 py-2 text-right">Avg 90d</th>
                <th className="px-3 py-2 text-right">Turnover</th>
                <th className="px-3 py-2 text-right">Close</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#243040]">
              {pageRows.map((t) => {
                const w60 = t.accumulationWindowStats.forward60;
                const w90 = t.accumulationWindowStats.forward90;
                const action = playAction(t);
                return (
                  <tr key={`${t.sector}-${t.ticker}`} className="hover:bg-[#182231]">
                    <td className="sticky left-0 z-10 whitespace-nowrap bg-[#131A24] px-3 py-2 font-semibold text-[#F2F5F9] backdrop-blur">
                      {t.ticker}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-[#C2CAD5]">{t.sector}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <span
                        className={`inline-block rounded border px-1.5 py-0.5 text-[9px] font-semibold ${ACTION_TONE[action]}`}
                        title={t.phaseNote}
                      >
                        {action}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-[#D6DDE6]">
                      {t.position.rangePositionPct.toFixed(0)}%
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-[#E4E9EF]">
                      {w60.winRatePct.toFixed(0)}%
                    </td>
                    <td
                      className={`whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums ${
                        w60.medianPct >= 0 ? "text-emerald-300" : "text-rose-300"
                      }`}
                    >
                      {signed(w60.medianPct, 1)}
                    </td>
                    <td
                      className={`whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums ${
                        w90.avgPct >= 0 ? "text-emerald-300" : "text-rose-300"
                      }`}
                    >
                      {signed(w90.avgPct, 1)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-[#C2CAD5]">
                      {rupees(turnoverOf(t))}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-[#C2CAD5]">
                      {t.lastClose.toFixed(2)}
                    </td>
                  </tr>
                );
              })}
              {pageRows.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-3 py-8 text-center text-[#A7B1BF]">
                    No tickers match this filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* mobile compact rows */}
        <ul className="divide-y divide-[#243040] md:hidden">
          {pageRows.map((t) => {
            const w60 = t.accumulationWindowStats.forward60;
            const w90 = t.accumulationWindowStats.forward90;
            const action = playAction(t);
            return (
              <li key={`${t.sector}-${t.ticker}`} className="px-3 py-2">
                <div className="flex items-baseline justify-between gap-2">
                  <div className="flex min-w-0 items-baseline gap-1.5">
                    <span className="font-mono text-[13px] font-semibold text-[#F2F5F9]">{t.ticker}</span>
                    <span className="truncate font-mono text-[9px] text-[#A7B1BF]">{t.sector}</span>
                  </div>
                  <span
                    className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[8px] font-semibold ${ACTION_TONE[action]}`}
                  >
                    {action}
                  </span>
                </div>
                <div className="mt-0.5 flex flex-wrap gap-x-3 font-mono text-[10px] tabular-nums text-[#C2CAD5]">
                  <span>
                    range pos. <span className="text-[#E4E9EF]">{t.position.rangePositionPct.toFixed(0)}%</span>
                  </span>
                  <span>
                    60-day win <span className="text-[#E4E9EF]">{w60.winRatePct.toFixed(0)}%</span>
                  </span>
                  <span>
                    90-day avg{" "}
                    <span className={w90.avgPct >= 0 ? "text-emerald-300" : "text-rose-300"}>
                      {signed(w90.avgPct, 1)}
                    </span>
                  </span>
                </div>
              </li>
            );
          })}
          {pageRows.length === 0 && (
            <li className="px-3 py-8 text-center text-xs text-[#A7B1BF]">
              No tickers match this filter.
            </li>
          )}
        </ul>

        {/* pagination */}
        <div className="flex flex-col gap-2 border-t border-[#2A3444] px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[10px] leading-snug text-[#A7B1BF]">{meta.method}</p>
          <div className="flex items-center gap-2 font-mono text-[10px] tabular-nums text-[#C2CAD5]">
            <button
              type="button"
              onClick={() => setPage(Math.max(1, currentPage - 1))}
              disabled={currentPage <= 1}
              className="rounded border border-[#334155] bg-[#0B0F14] px-2 py-1 font-semibold text-[#D6DDE6] disabled:cursor-not-allowed disabled:opacity-40"
            >
              Prev
            </button>
            <span className="whitespace-nowrap">
              {currentPage} / {pageCount} · {tickers.length} rows
            </span>
            <button
              type="button"
              onClick={() => setPage(Math.min(pageCount, currentPage + 1))}
              disabled={currentPage >= pageCount}
              className="rounded border border-[#334155] bg-[#0B0F14] px-2 py-1 font-semibold text-[#D6DDE6] disabled:cursor-not-allowed disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
