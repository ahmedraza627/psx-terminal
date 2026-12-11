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
  "Buy on weak days": "psx-edge-up psx-up-soft psx-up",
  "Wait for a signal": "psx-edge-warn psx-warn-soft psx-warn",
  "Too high, wait": "psx-edge-down psx-down-soft psx-down",
  Skip: "psx-hair psx-hover psx-body",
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
  if (status === STATUS_ACTIVE) return "psx-edge-up psx-up-soft psx-up";
  if (status === STATUS_EXTENDED) return "psx-edge-down psx-down-soft psx-down";
  if (status === STATUS_WATCH) return "psx-edge-warn psx-warn-soft psx-warn";
  return "psx-hair psx-hover psx-body";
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
      <div className="flex flex-col gap-3 border-b psx-hair pb-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[20px] font-semibold tracking-tight psx-ink sm:text-[24px]">
              Seasonal Playbook
            </h1>
            <span className="rounded border psx-edge-up psx-up-soft px-2 py-0.5 font-mono text-[15px] font-semibold psx-up">
              {meta.currentMonthLabel.toUpperCase()} · NOW &amp; UPCOMING
            </span>
          </div>
          <p className="mt-1 text-[14px] leading-relaxed psx-body">
            {actionNow.length} liquid shares to buy now · {activeSectors.length} sectors in their good months ·{" "}
            {upcoming.length} opening in the next 3 months · {extendedNow.length} too high to buy.
            SBP Policy Rate: 12.00% · ceiling 13.00% · floor 11.00%.
          </p>
        </div>
        <div className="font-mono text-[15px] psx-muted lg:text-right">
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
      <section className="overflow-hidden rounded-2xl border psx-edge-up psx-surface">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b psx-hair px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-semibold tracking-tight psx-ink">Buy Now</h2>
              <span className="rounded border psx-edge-up psx-up-soft px-1.5 py-0.5 font-mono text-[14px] font-semibold psx-up">
                BUY ON WEAK DAYS
              </span>
              <span className="font-mono text-[15px] tabular-nums psx-muted">
                {actionNow.length}
              </span>
            </div>
            <p className="mt-0.5 text-[14px] leading-snug psx-muted">
              The good months are open, the price is in the lower {MAX_RANGE_PCT}% of its 3-year range, and traded
              value is high enough to enter and exit. Buy on down days.
            </p>
          </div>
          {activeSectors.length > 0 && (
            <div className="flex flex-wrap gap-1 font-mono text-[14px]">
              {activeSectors.map((sector) => (
                <span
                  key={sector.sector}
                  className="rounded border psx-edge-up bg-transparent px-1.5 py-0.5 psx-up"
                  title={sector.rationale}
                >
                  {sector.sector}
                </span>
              ))}
            </div>
          )}
        </header>

        {actionNow.length === 0 ? (
          <p className="px-4 py-8 text-center text-[13px] psx-muted">
            No liquid share is in its good months right now — wait for prices to pull back.
          </p>
        ) : (
          <div>
            {/* desktop table */}
            <div className="hidden overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch] md:block">
              <table className="w-full min-w-[920px] text-left font-mono text-[14px]">
                <thead className="psx-sunken text-[12px] uppercase tracking-wide psx-muted">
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
                <tbody className="divide-y psx-divide">
                  {actionNow.map((t) => {
                    const w60 = t.accumulationWindowStats.forward60;
                    const w90 = t.accumulationWindowStats.forward90;
                    return (
                      <tr key={`${t.sector}-${t.ticker}`} className="psx-row">
                        <td className="whitespace-nowrap px-3 py-2 font-semibold psx-ink">
                          {t.ticker}
                          <span className="ml-1.5 text-[14px] font-normal psx-muted">
                            {rupees(turnoverOf(t))}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 psx-body">{t.sector}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums psx-ink">
                          {t.position.rangePositionPct.toFixed(0)}%
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums psx-ink">
                          {w60.winRatePct.toFixed(0)}%
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums psx-ink">
                          {w90.winRatePct.toFixed(0)}%
                        </td>
                        <td
                          className={`whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums ${
                            w90.avgPct >= 0 ? "psx-up" : "psx-down"
                          }`}
                        >
                          {signed(w90.avgPct, 1)}
                        </td>
                        <td className="max-w-[22rem] px-3 py-2 font-sans text-[15px] leading-snug psx-body">
                          {sectorByName.get(t.sector)?.rationale ?? t.phaseNote}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* mobile: two-line rows, no tall cards */}
            <ul className="divide-y psx-divide md:hidden">
              {actionNow.map((t) => {
                const w60 = t.accumulationWindowStats.forward60;
                const w90 = t.accumulationWindowStats.forward90;
                return (
                  <li key={`${t.sector}-${t.ticker}`} className="px-3 py-2.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <div className="flex min-w-0 items-baseline gap-1.5">
                        <span className="font-mono text-sm font-semibold psx-ink">{t.ticker}</span>
                        <span className="truncate font-mono text-[14px] psx-muted">
                          {t.sector}
                        </span>
                      </div>
                      <span className="shrink-0 font-mono text-[15px] tabular-nums psx-ink">
                        range pos. {t.position.rangePositionPct.toFixed(0)}%
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[15px] tabular-nums psx-body">
                      <span>
                        60-day win <span className="psx-ink">{w60.winRatePct.toFixed(0)}%</span>
                      </span>
                      <span>
                        90-day win <span className="psx-ink">{w90.winRatePct.toFixed(0)}%</span>
                      </span>
                      <span>
                        90-day avg{" "}
                        <span className={w90.avgPct >= 0 ? "psx-up" : "psx-down"}>
                          {signed(w90.avgPct, 1)}
                        </span>
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 font-sans text-[15px] leading-snug psx-muted">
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
        <section className="overflow-hidden rounded-2xl border psx-edge-down psx-surface">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b psx-hair px-4 py-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[15px] font-semibold tracking-tight psx-ink">
                  Too High — Wait for a Pullback
                </h2>
                <span className="rounded border psx-edge-down psx-down-soft px-1.5 py-0.5 font-mono text-[14px] font-semibold psx-down">
                  WAIT FOR A DROP
                </span>
                <span className="font-mono text-[15px] tabular-nums psx-muted">
                  {extendedNow.length}
                </span>
              </div>
              <p className="mt-0.5 text-[14px] leading-snug psx-muted">
                The good months are open, but the price already ran up and is slowing near its high. Do not buy yet —
                wait for a pullback. At a 12.00% SBP policy rate, paying a high price is the main risk.
              </p>
            </div>
          </header>

          <ul className="divide-y psx-divide">
            {extendedNow.slice(0, 8).map((t) => (
              <li key={`${t.sector}-${t.ticker}`} className="px-4 py-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[15px] font-semibold psx-ink">{t.ticker}</span>
                    <span className="font-mono text-[15px] psx-muted">{t.sector}</span>
                    {t.bearishDivergence && (
                      <span
                        className="rounded border psx-edge-warn psx-warn-soft px-1.5 py-0.5 font-mono text-[14px] font-semibold psx-warn"
                        title={t.divergenceNote ?? "Price and volume disagree near the high"}
                      >
                        PRICE AND VOLUME DISAGREE ·{" "}
                        {t.divergenceType === "PRICE_VOLUME" ? "VOLUME" : "MOMENTUM"}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-x-3 font-mono text-[15px] tabular-nums psx-body">
                    <span>
                      20D{" "}
                      <span className={(t.ret20dPct ?? 0) >= 0 ? "psx-down" : "psx-up"}>
                        {(t.ret20dPct ?? 0) >= 0 ? "+" : ""}
                        {(t.ret20dPct ?? 0).toFixed(1)}%
                      </span>
                    </span>
                    <span>
                      swing{" "}
                      <span className="psx-ink">
                        {(t.swingPositionPct ?? 0).toFixed(0)}%
                      </span>
                    </span>
                  </div>
                </div>
                <p className="mt-1 text-[15px] leading-snug psx-muted">
                  {t.divergenceNote ??
                    `Up ${(t.ret20dPct ?? 0).toFixed(1)}% in 20 sessions and close to the top of its recent range — do not chase it.`}
                </p>
              </li>
            ))}
          </ul>

          {extendedNow.length > 8 && (
            <p className="border-t psx-hair px-4 py-2 font-mono text-[15px] psx-muted">
              +{extendedNow.length - 8} more — filter the list by TOO HIGH.
            </p>
          )}
        </section>
      )}

      {/* -------------------------------------------------------- upcoming */}
      <section className="rounded-2xl border psx-edge-warn psx-surface">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b psx-hair px-4 py-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-semibold tracking-tight psx-ink">
                Exit — Sell Into the Peak Months
              </h2>
              <span className="font-mono text-[15px] tabular-nums psx-warn">
                Sell into the peak months below
              </span>
            </div>
            <p className="mt-0.5 text-[14px] leading-snug psx-muted">
              Set alerts on the liquid shares now. Do not buy before the good months open. At a 12.00% SBP rate,
              buying early means the money sits idle for 1–3 months.
            </p>
          </div>
        </header>

        {upcoming.length === 0 ? (
          <p className="px-4 py-8 text-center text-[13px] psx-muted">
            Every sector is either in its good months now or more than 3 months away.
          </p>
        ) : (
          <ul className="divide-y psx-divide">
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
                <li key={sector.sector} className="psx-surface px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-mono text-[14px] font-semibold psx-ink">
                        {sector.sector}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono text-[15px] tabular-nums psx-warn">
                      {next.month} · {next.delta === 1 ? "next month" : `in ${next.delta} mo`}
                    </span>
                  </div>

                  <div className="mt-1 font-mono text-[14px] psx-muted">
                    buy months {sector.accumulationMonths.join("·") || "—"} · peak{" "}
                    {sector.peakMonths.join("·") || "—"}
                  </div>

                  <p className="mt-1.5 text-[15px] leading-snug psx-body">
                    {sector.rationale}
                  </p>

                  <div className="mt-2 flex flex-wrap items-center gap-1">
                    <span className="font-mono text-[12px] uppercase tracking-wide psx-dim">
                      watch list
                    </span>
                    {monitors.length === 0 ? (
                      <span className="font-mono text-[15px] psx-dim">no liquid names</span>
                    ) : (
                      monitors.map((t) => (
                        <span
                          key={t.ticker}
                          className="rounded border psx-hair psx-sunken px-1.5 py-0.5 font-mono text-[14px] psx-ink"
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
      <section className="overflow-hidden rounded-2xl border psx-hair psx-surface">
        <div className="flex flex-col gap-3 border-b psx-hair p-3 sm:p-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-1">
            {(["ALL", ...STATUSES] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setStatusFilter(option)}
                aria-pressed={statusFilter === option}
                className={`rounded border px-2 py-1 font-mono text-[15px] font-semibold transition-colors ${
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
              className="rounded border psx-hair psx-sunken px-2 py-1.5 font-mono text-[14px] psx-ink psx-focus focus:outline-none"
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
              className="w-full rounded border psx-hair psx-sunken px-2.5 py-1.5 font-mono text-[14px] psx-ink psx-placeholder psx-focus focus:outline-none sm:w-44"
            />
            <span className="font-mono text-[15px] tabular-nums psx-muted">
              {tickers.length} rows
            </span>
          </div>
        </div>

        {/* desktop / tablet table */}
        <div className="hidden overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch] md:block">
          <table className="w-full min-w-[980px] text-left font-mono text-[14px]">
            <thead className="psx-sunken text-[12px] uppercase tracking-wide psx-muted">
              <tr>
                <th className="sticky left-0 z-10 psx-sunken px-3 py-2">Ticker</th>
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
            <tbody className="divide-y psx-divide">
              {pageRows.map((t) => {
                const w60 = t.accumulationWindowStats.forward60;
                const w90 = t.accumulationWindowStats.forward90;
                const action = playAction(t);
                return (
                  <tr key={`${t.sector}-${t.ticker}`} className="psx-row">
                    <td className="sticky left-0 z-10 whitespace-nowrap psx-raised px-3 py-2 font-semibold psx-ink backdrop-blur">
                      {t.ticker}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 psx-body">{t.sector}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <span
                        className={`inline-block rounded border px-1.5 py-0.5 text-[14px] font-semibold ${ACTION_TONE[action]}`}
                        title={t.phaseNote}
                      >
                        {action}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums psx-ink">
                      {t.position.rangePositionPct.toFixed(0)}%
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums psx-ink">
                      {w60.winRatePct.toFixed(0)}%
                    </td>
                    <td
                      className={`whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums ${
                        w60.medianPct >= 0 ? "psx-up" : "psx-down"
                      }`}
                    >
                      {signed(w60.medianPct, 1)}
                    </td>
                    <td
                      className={`whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums ${
                        w90.avgPct >= 0 ? "psx-up" : "psx-down"
                      }`}
                    >
                      {signed(w90.avgPct, 1)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums psx-body">
                      {rupees(turnoverOf(t))}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums psx-body">
                      {t.lastClose.toFixed(2)}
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
          {pageRows.map((t) => {
            const w60 = t.accumulationWindowStats.forward60;
            const w90 = t.accumulationWindowStats.forward90;
            const action = playAction(t);
            return (
              <li key={`${t.sector}-${t.ticker}`} className="px-3 py-2">
                <div className="flex items-baseline justify-between gap-2">
                  <div className="flex min-w-0 items-baseline gap-1.5">
                    <span className="font-mono text-[15px] font-semibold psx-ink">{t.ticker}</span>
                    <span className="truncate font-mono text-[14px] psx-muted">{t.sector}</span>
                  </div>
                  <span
                    className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[14px] font-semibold ${ACTION_TONE[action]}`}
                  >
                    {action}
                  </span>
                </div>
                <div className="mt-0.5 flex flex-wrap gap-x-3 font-mono text-[15px] tabular-nums psx-body">
                  <span>
                    range pos. <span className="psx-ink">{t.position.rangePositionPct.toFixed(0)}%</span>
                  </span>
                  <span>
                    60-day win <span className="psx-ink">{w60.winRatePct.toFixed(0)}%</span>
                  </span>
                  <span>
                    90-day avg{" "}
                    <span className={w90.avgPct >= 0 ? "psx-up" : "psx-down"}>
                      {signed(w90.avgPct, 1)}
                    </span>
                  </span>
                </div>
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
          <p className="text-[15px] leading-snug psx-muted">{meta.method}</p>
          <div className="flex items-center gap-2 font-mono text-[15px] tabular-nums psx-body">
            <button
              type="button"
              onClick={() => setPage(Math.max(1, currentPage - 1))}
              disabled={currentPage <= 1}
              className="rounded border psx-hair psx-sunken px-2 py-1 font-semibold psx-ink disabled:cursor-not-allowed disabled:opacity-40"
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
