import fs from "node:fs";
import path from "node:path";

import { plain, plainProse } from "@/lib/plainLabels";
import {
  buildTapeMap,
  holdPlan,
  priorityOf,
  readSeason,
  tapeConfirmed,
  tapeLabel,
  volumeLabel,
  type MatrixPayload,
} from "@/lib/seasonalIntel";

/** Six-layer pre-breakout desk: posture, top setups, distribution alerts. */
export const dynamic = "force-dynamic";

type Seasonality = {
  status: string;
  coverage?: "TICKER" | "SECTOR" | null;
  month: string | null;
  tailwind: boolean;
  winRate60Pct: number | null;
  avgForward60Pct: number | null;
  rangePositionPct?: number | null;
};

type ConfluenceLayer = { key: string; label: string; met: boolean };

type TimeStop = {
  limit: number;
  sessionsHeld: number;
  sessionsRemaining: number;
  deadCapital: boolean;
  deadline: string;
  note: string;
};

type SetupMetrics = {
  institutionalNetPkr?: number;
  flowSessions?: number;
  flowStreak?: number;
  ret20dPct?: number | null;
  volumeRatio20?: number | null;
  volumeRatio50?: number | null;
  dryUpRatio?: number | null;
  freeFloatPct?: number | null;
  peRatio?: number | null;
  catalyst?: string | null;
};

type InstitutionalSetup = {
  ticker: string;
  sector: string;
  strategy: string;
  tags: string[];
  close: number;
  trigger: string;
  ignition: string;
  confluence: { score: number; max: number; layers: ConfluenceLayer[] };
  entryZone: { low: number; high: number };
  invalidation: string;
  invalidationPrice: number;
  timeStop: TimeStop;
  floatTurnover: { pct: number | null; warning: boolean; freeFloatShares: number | null };
  seasonality: Seasonality;
  score: number;
  metrics: SetupMetrics;
};

type DistributionAlert = {
  ticker: string;
  sector: string;
  alert: string;
  detail: string;
  sellStreak: number;
  instNetPkr: number;
  ret20dPct: number | null;
  floatTurnoverPct?: number;
  seasonality: Seasonality;
  score: number;
};

type DeskSummary = {
  flowSession: string | null;
  flowSessions: number;
  sectorsTracked: number;
  institutionalNetPkr: number;
  catalystWindowDays: number;
  catalystEvents: number;
  rightsTracked: number;
  seasonalityMonth: string | null;
  macroBreadthPct?: number | null;
  macroBreadthFloorPct?: number;
  minConfluence?: number;
  timeStopSessions?: number;
  dryUpBandPct?: number[];
  pocketPivotMultiple?: number;
  freeFloatDistributionPct?: number;
  carryTrapsSuppressed?: number;
};

type AlphaBrief = {
  sessionDate: string;
  marketRegime: { regime: string; posture: string };
};

type CoilingRow = {
  ticker: string;
  sector: string;
  close: number | null;
  score: number;
  status: string;
  unconfirmed?: boolean;
  triggers: string[];
  rangeHigh: number | null;
  rangeLow: number | null;
  breakoutLevel: number | null;
  riskLevel: number | null;
  components: { compression: number; volume: number; relativeStrength: number; alignment: number };
  compression: { range20Pct: number | null; atrContractionRatio: number | null };
  volume: { dryUpRatio: number | null; postDryUpExpansionRatio: number | null };
  relativeStrength: { rs20Pct: number | null; rs60Pct: number | null };
  alignment: { catalyst: string | null; seasonalAligned: boolean; seasonalMonth: string | null };
};

type CoilingTrap = {
  ticker: string;
  sector: string;
  close: number | null;
  trapType: string | null;
  distributionTrap: boolean;
  pumpTrap: boolean;
  floatTurnoverPct: number | null;
  trapReasons: string[];
};

type CoilingWatch = {
  sessionDate: string | null;
  title: string;
  regime: string | null;
  summary: { watchCount: number; trapFlagCount: number; liquid: number; scanned: number };
  watch: CoilingRow[];
  trapFlags: CoilingTrap[];
};

type CoilingBacktest = {
  sessionRange: { from: string | null; to: string | null; tickers: number };
  overall: {
    signals: number;
    signalTickers: number;
    forward21?: { samples: number; winRatePct: number | null; avgReturnPct: number | null };
    forward63?: { samples: number; winRatePct: number | null; avgReturnPct: number | null };
  };
  baselineAllLiquidDays?: {
    forward63?: { winRatePct: number | null; avgReturnPct: number | null };
  };
  caveats: string[];
};

type Latest = {
  sessionDate: string;
  expectedSessionDate?: string;
  sessionFresh?: boolean;
  kse100?: { close: number | null; changePct: number | null };
  sbpRate?: number;
  institutionalSetups?: InstitutionalSetup[];
  distributionAlerts?: DistributionAlert[];
  institutionalDesk?: DeskSummary;
};

function readJson<T>(name: string): T | null {
  const candidates = [
    path.join(process.cwd(), "public", "data", name),
    path.join(process.cwd(), "frontend", "public", "data", name),
  ];
  for (const file of candidates) {
    try {
      return JSON.parse(fs.readFileSync(file, "utf-8")) as T;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

let cachedMatrix: MatrixPayload | null | undefined;

/** Read the seasonal matrix once per server process; it is a 5 MB file. */
function readSeasonMatrix(): MatrixPayload | null {
  if (cachedMatrix !== undefined) return cachedMatrix;
  cachedMatrix = readJson<MatrixPayload>("seasonality_matrix.json");
  return cachedMatrix;
}

const money = (value: number | null | undefined) =>
  value === null || value === undefined || Number.isNaN(value)
    ? "—"
    : value.toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const pct = (value: number | null | undefined, digits = 2) =>
  value === null || value === undefined || Number.isNaN(value) ? "—" : value.toFixed(digits);

const signedPct = (value: number | null | undefined, digits = 1) =>
  value === null || value === undefined || Number.isNaN(value)
    ? "—"
    : `${value >= 0 ? "+" : "−"}${Math.abs(value).toFixed(digits)}%`;

const pkrM = (value: number | null | undefined) => {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const millions = value / 1_000_000;
  return `${millions >= 0 ? "+" : "−"}${Math.abs(millions).toLocaleString("en-PK", {
    maximumFractionDigits: 0,
  })}M`;
};

const shortDate = (iso: string | null | undefined) => {
  if (!iso) return "—";
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime())
    ? iso
    : parsed.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
};

const seasonalityLine = (s: Seasonality) =>
  [
    plain(s.status),
    s.coverage === "SECTOR" ? `${s.month ?? "—"} sector` : s.month,
    s.winRate60Pct === null ? null : `60-day win ${pct(s.winRate60Pct, 0)}%`,
    s.avgForward60Pct === null ? null : `avg ${signedPct(s.avgForward60Pct)}`,
  ]
    .filter(Boolean)
    .join(" · ");

const setupMeta = (setup: InstitutionalSetup) => {
  const m = setup.metrics;
  const parts: string[] = [];
  const vol = m.volumeRatio50 ?? m.volumeRatio20;
  if (vol !== null && vol !== undefined) parts.push(`vol ${pct(vol)}x`);
  if (m.dryUpRatio !== null && m.dryUpRatio !== undefined) parts.push(`quiet volume ${pct(m.dryUpRatio * 100, 0)}%`);
  if (m.freeFloatPct !== null && m.freeFloatPct !== undefined) parts.push(`free shares ${pct(m.freeFloatPct, 1)}%`);
  if (setup.floatTurnover.pct !== null) parts.push(`turnover ${pct(setup.floatTurnover.pct)}%`);
  if (m.ret20dPct !== null && m.ret20dPct !== undefined) parts.push(`20-day move ${signedPct(m.ret20dPct)}`);
  if (m.peRatio !== null && m.peRatio !== undefined) parts.push(`p/e ${pct(m.peRatio)}`);
  return parts.join("  ·  ");
};

/* ---------- restrained institutional palette ---------- */

const INK = "psx-ink";
const BODY = "psx-body";
const MUTED = "psx-muted";
const DIM = "psx-dim";
const HAIR = "psx-hair";
const PANEL = "border psx-hair psx-surface shadow-[0_1px_2px_rgba(17,21,28,0.04)]";
const UP = "psx-up";
const DOWN = "psx-down";
const WARN = "psx-warn";

const REGIME_DOT: Record<string, string> = {
  TRENDING: "psx-dot-up",
  CHOPPY: "psx-dot-warn",
  STRESS: "psx-dot-down",
  UNKNOWN: "psx-dot-off",
};

function Field({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: string;
}) {
  return (
    <div className="min-w-0">
      <div className={`font-mono text-[12px] uppercase tracking-[0.16em] ${DIM}`}>{label}</div>
      <div className={`mt-0.5 truncate font-mono text-[14px] font-medium tabular-nums ${tone ?? INK}`}>
        {value}
      </div>
      {sub ? (
        <div className={`mt-0.5 truncate font-mono text-[13px] tabular-nums ${DIM}`}>{sub}</div>
      ) : null}
    </div>
  );
}

function Kpi({
  label,
  value,
  sub,
  tone,
  className,
}: {
  label: string;
  value: string;
  sub: string;
  tone?: string;
  className?: string;
}) {
  return (
    <div className={`min-w-0 px-3.5 py-3 ${className ?? ""}`}>
      <div className={`font-mono text-[12px] uppercase tracking-[0.16em] ${DIM}`}>{label}</div>
      <div className={`mt-1 font-mono text-[20px] font-semibold leading-none tabular-nums ${tone ?? INK}`}>
        {value}
      </div>
      <div className={`mt-1.5 truncate font-mono text-[13px] tabular-nums ${DIM}`}>{sub}</div>
    </div>
  );
}

function Confluence({ confluence }: { confluence: InstitutionalSetup["confluence"] }) {
  const ratio = confluence.max ? confluence.score / confluence.max : 0;
  const tone = ratio >= 5 / 6 ? UP : ratio >= 3 / 6 ? WARN : BODY;
  return (
    <span
      className="inline-flex items-center gap-2"
      title={confluence.layers.map((layer) => `${layer.label}: ${layer.met ? "met" : "missing"}`).join(" · ")}
    >
      <span className="flex items-end gap-[3px]">
        {confluence.layers.map((layer) => (
          <span
            key={layer.key}
            className={`h-2.5 w-[5px] ${layer.met ? "psx-dot-up" : "psx-dot-off"}`}
          />
        ))}
      </span>
      <span className={`font-mono text-[14px] tabular-nums ${tone}`}>
        {confluence.score}
        <span className={DIM}>/{confluence.max}</span>
      </span>
    </span>
  );
}

function BoardHeading({ title, note }: { title: string; note: string }) {
  return (
    <header className={`flex flex-wrap items-baseline justify-between gap-2 border-b px-3.5 py-2.5 sm:px-4 ${HAIR}`}>
      <h2 className={`font-mono text-[12px] font-semibold uppercase tracking-[0.18em] ${MUTED}`}>{title}</h2>
      <span className={`font-mono text-[13px] tabular-nums ${DIM}`}>{note}</span>
    </header>
  );
}

export default function DailyDeskPage() {
  const latest = readJson<Latest>("latest.json");
  const alpha = readJson<AlphaBrief>("daily_alpha_brief.json");
  const coiling = readJson<CoilingWatch>("coiling_watch.json");
  const coilingBacktest = readJson<CoilingBacktest>("coiling_backtest.json");
  const setups = latest?.institutionalSetups ?? [];
  const alerts = latest?.distributionAlerts ?? [];
  const desk = latest?.institutionalDesk;
  const sbpRate = latest?.sbpRate ?? 12;
  const regime = alpha?.marketRegime.regime ?? "UNKNOWN";
  const kse = latest?.kse100;
  const kseUp = (kse?.changePct ?? 0) >= 0;
  const regimeAsOf = alpha?.sessionDate ?? null;
  const regimeStale = Boolean(regimeAsOf && latest && regimeAsOf !== latest.sessionDate);
  const expected = latest?.expectedSessionDate ?? latest?.sessionDate ?? null;
  const sessionFresh = latest
    ? latest.sessionFresh ?? (expected !== null && latest.sessionDate === expected)
    : true;
  const monthIndex = (() => {
    const iso = latest?.sessionDate;
    if (iso) {
      const parsed = new Date(iso);
      if (!Number.isNaN(parsed.getTime())) return parsed.getUTCMonth() + 1;
    }
    return 12;
  })();

  const tapeMap = buildTapeMap(latest, alpha);
  const merged = (readSeasonMatrix()?.sectors ?? [])
    .flatMap((sector) => sector.tickers)
    .map((ticker) => {
      const season = readSeason(ticker, monthIndex);
      const tape = tapeMap.get(ticker.ticker) ?? null;
      const read = priorityOf(ticker, season, tape);
      return { ticker, season, tape, read };
    })
    .filter((row) => row.read.priority <= 2 && tapeConfirmed(row.tape))
    .sort(
      (a, b) =>
        a.read.priority - b.read.priority || b.season.win60 - a.season.win60,
    );
  const mergedByTicker = new Map(merged.map((row) => [row.ticker.ticker, row]));

  const inputs = desk
    ? [
        `Fund flow ${desk.flowSession ?? "not stored"}`,
        `${desk.flowSessions} sessions`,
        `${desk.sectorsTracked} sectors`,
        `${desk.catalystEvents} company filings`,
        `quiet volume ${desk.dryUpBandPct?.join("–") ?? "20–30"}%`,
        `volume spike ${desk.pocketPivotMultiple ?? 2}x`,
        `${desk.timeStopSessions ?? 30}-session limit`,
        `${desk.carryTrapsSuppressed ?? 0} weak setups removed`,
      ].join("   ·   ")
    : null;

  return (
    <div className="space-y-4">
      <header className={`flex flex-wrap items-end justify-between gap-3 border-b pb-3 ${HAIR}`}>
        <div className="min-w-0">
          <div className={`font-mono text-[12px] uppercase tracking-[0.22em] ${DIM}`}>
            PSX · Daily Trade Desk
          </div>
          <h1 className={`mt-1 text-[24px] font-semibold leading-tight tracking-tight ${INK}`}>
            Today&apos;s Trade Desk
          </h1>
        </div>
        <div className={`flex flex-wrap items-baseline gap-x-4 gap-y-1 font-mono text-[14px] tabular-nums ${MUTED}`}>
          <span className="uppercase tracking-[0.14em]">
            Session <span className={`ml-1 ${INK}`}>{latest?.sessionDate ?? "—"}</span>
          </span>
          <span className="hidden h-3 w-px psx-dot-off sm:block" />
          <span className="uppercase tracking-[0.14em]">
            Closing prices{" "}
            <span className={`ml-1 ${sessionFresh ? UP : WARN}`}>
              {sessionFresh ? "today" : `out of date · expected ${expected}`}
            </span>
          </span>
        </div>
      </header>

      {!latest && (
        <div className={`${PANEL} px-4 py-3 text-[14px] ${BODY}`}>
          No data file yet — run{" "}
          <code className="font-mono text-[14px] psx-warn">python backend/scripts/process_daily_tape.py</code>.
        </div>
      )}

      {/* Posture */}
      <section className={`${PANEL} overflow-hidden`}>
        <BoardHeading title="Market and interest rate" note={`SBP floor 11.00% · ceiling 13.00%`} />
        <div className="grid grid-cols-2 psx-divide sm:divide-x">
          <Kpi
            label="SBP policy rate"
            value={`${pct(sbpRate, 2)}%`}
            sub="Overnight target"
            className={`border-b psx-hair sm:border-b-0 ${HAIR}`}
          />
          <Kpi
            label="KSE-100"
            value={money(kse?.close)}
            sub={
              kse?.changePct === null || kse?.changePct === undefined
                ? "Index close"
                : `${signedPct(kse.changePct, 2)} on the session`
            }
            tone={kse?.close === null || kse?.close === undefined ? MUTED : kseUp ? UP : DOWN}
            className="border-l psx-hair"
          />
        </div>

        <div className={`flex flex-wrap items-baseline gap-x-2 gap-y-1 border-t px-3.5 py-2.5 sm:px-4 ${HAIR}`}>
          <span className="inline-flex items-center gap-1.5">
            <span className={`h-1.5 w-1.5 rounded-full ${REGIME_DOT[regime] ?? REGIME_DOT.UNKNOWN}`} />
            <span className={`font-mono text-[12px] font-semibold uppercase tracking-[0.16em] ${INK}`}>
              {plain(regime)}
            </span>
          </span>
          {regimeStale && (
            <span className={`font-mono text-[12px] uppercase tracking-[0.14em] ${WARN}`}>
              as of {regimeAsOf} · stale
            </span>
          )}
          <p className={`min-w-0 text-[14px] leading-relaxed ${BODY}`}>
            {alpha
              ? `${regimeStale ? `Archived ${regimeAsOf} read: ` : ""}${plainProse(alpha.marketRegime.posture)}`
              : "Market read not available for this session."}
          </p>
        </div>

        {inputs ? (
          <div className={`border-t px-3.5 py-2 sm:px-4 font-mono text-[15px] leading-relaxed tabular-nums ${HAIR} ${DIM}`}>
            {inputs}
          </div>
        ) : null}
      </section>

      {/* Seasonal + tape overlap */}
      {merged.length > 0 && (
        <section className={`${PANEL} overflow-hidden`}>
          <BoardHeading
            title="Best Month + Tape Backed"
            note={`${merged.length} seasonal setup${merged.length === 1 ? "" : "s"} · history plus today's tape`}
          />
          <div className="divide-y psx-divide">
            {merged.map(({ ticker, season, tape, read }) => {
              const hold = holdPlan(ticker, season);
              const bestBadge =
                read.priority === 1 ? "Best Month + Tape Backed" : "Best Month · Buy Dips";
              return (
                <article key={ticker.ticker} className="psx-stock-row px-3.5 py-3.5 sm:px-4 sm:py-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
                      <span className={`font-mono text-[15px] font-semibold tracking-wide ${INK}`}>
                        {ticker.ticker}
                      </span>
                      <span className={`font-mono text-[12px] uppercase tracking-[0.12em] ${DIM}`}>
                        {ticker.sector}
                      </span>
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[12px] font-semibold uppercase tracking-[0.12em] ${
                          read.priority === 1
                            ? "psx-edge-up psx-up-soft psx-up"
                            : "psx-edge-warn psx-warn-soft psx-warn"
                        }`}
                      >
                        {bestBadge}
                      </span>
                    </div>
                    <span className={`font-mono text-[15px] font-semibold tabular-nums ${INK}`}>
                      <span className={`mr-1 text-[12px] uppercase tracking-[0.14em] ${DIM}`}>PKR</span>
                      {money(ticker.lastClose)}
                    </span>
                  </div>

                  <p className={`mt-1.5 text-[14px] leading-relaxed ${BODY}`}>
                    <span className={`mr-1.5 font-mono text-[12px] uppercase tracking-[0.16em] ${DIM}`}>
                      Why it fits
                    </span>
                    {season.monthLabel} is a buy month · 60-day win {Math.round(season.win60)}% · avg 60-day{" "}
                    {signedPct(season.avg60)} · avg 90-day {signedPct(season.avg90)} · range position{" "}
                    {Math.round(season.rangePos)}% · {read.reason}
                  </p>
                  <p className={`mt-1 text-[14px] leading-relaxed ${MUTED}`}>
                    <span className={`mr-1.5 font-mono text-[12px] uppercase tracking-[0.16em] ${DIM}`}>
                      Tape now
                    </span>
                    {tapeLabel(tape)} · {volumeLabel(tape)}
                  </p>
                  <div className={`mt-2 flex flex-wrap gap-x-5 gap-y-1 border-t pt-2 font-mono text-[13px] tabular-nums ${HAIR} ${INK}`}>
                    <span>
                      <span className={`mr-1 uppercase tracking-[0.14em] ${DIM}`}>Hold</span>
                      {hold.holdLabel} · sell into {hold.exitLabel}
                    </span>
                    <span className={`max-w-full text-[13px] leading-snug ${MUTED}`}>{hold.riskCue}</span>
                  </div>
                </article>
              );
            })}
          </div>
          <p className={`border-t px-3.5 py-2 text-[14px] leading-snug sm:px-4 ${HAIR} ${DIM}`}>
            Only liquid shares in a strong buy month that today&apos;s tape also backs appear here.
          </p>
        </section>
      )}

      {/* Top setups */}
      <section className={`${PANEL} overflow-hidden`}>
        <BoardHeading
          title="Buy Board · Best Setups"
          note={`${setups.length} shown · needs ${desk?.minConfluence ?? 3} of 6 checks`}
        />
        {setups.length === 0 ? (
          <p className={`px-4 py-7 text-center text-[14px] ${DIM}`}>
            No share passes enough checks this session.
          </p>
        ) : (
          <div className="divide-y psx-divide">
            {setups.map((setup) => (
              <article key={`${setup.strategy}-${setup.ticker}`} className="psx-stock-row px-3.5 py-3.5 sm:px-4 sm:py-4">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
                    <span className={`font-mono text-[15px] font-semibold tracking-wide ${INK}`}>{setup.ticker}</span>
                    <span className={`font-mono text-[12px] uppercase tracking-[0.12em] ${DIM}`}>{setup.sector}</span>
                    <span className={`font-mono text-[12px] uppercase tracking-[0.16em] ${MUTED}`}>
                      {plain(setup.strategy)}
                    </span>
                    {mergedByTicker.has(setup.ticker) && (
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[12px] font-semibold uppercase tracking-[0.12em] ${
                          mergedByTicker.get(setup.ticker)?.read.priority === 1
                            ? "psx-edge-up psx-up-soft psx-up"
                            : "psx-edge-warn psx-warn-soft psx-warn"
                        }`}
                      >
                        {mergedByTicker.get(setup.ticker)?.read.priority === 1
                          ? "Best Month + Tape Backed"
                          : "Best Month · Buy Dips"}
                      </span>
                    )}
                  </div>
                  <div className="flex items-baseline gap-4 font-mono text-[14px] tabular-nums">
                    <Confluence confluence={setup.confluence} />
                    <span className={`text-[15px] font-semibold ${INK}`}>
                      <span className={`mr-1 text-[12px] uppercase tracking-[0.14em] ${DIM}`}>PKR</span>
                      {money(setup.close)}
                    </span>
                  </div>
                </div>

                <div className="mt-2.5 grid grid-cols-2 gap-x-5 gap-y-2.5 sm:grid-cols-4">
                  <Field
                    label="Buy zone"
                    value={
                      setup.entryZone.low === setup.entryZone.high
                        ? money(setup.entryZone.low)
                        : `${money(setup.entryZone.low)} – ${money(setup.entryZone.high)}`
                    }
                  />
                  <Field
                    label="Sell if below"
                    value={`PKR ${money(setup.invalidationPrice)}`}
                    sub={`${pct(((setup.invalidationPrice - setup.close) / setup.close) * 100, 1)}% from close`}
                    tone={DOWN}
                  />
                  <Field
                    label="Holding limit"
                    value={`${setup.timeStop.sessionsRemaining}/${setup.timeStop.limit} sessions`}
                    sub={`exit by ${shortDate(setup.timeStop.deadline)}`}
                  />
                  <Field
                    label="Big-player flow"
                    value={`PKR ${pkrM(setup.metrics.institutionalNetPkr)}`}
                    sub={`${setup.metrics.flowSessions ?? 0} sessions stored`}
                    tone={(setup.metrics.institutionalNetPkr ?? 0) >= 0 ? UP : MUTED}
                  />
                </div>

                <div className={`mt-2.5 space-y-1 border-t pt-2 ${HAIR}`}>
                  <p className={`text-[14px] leading-relaxed ${BODY}`}>
                    <span className={`mr-1.5 font-mono text-[12px] uppercase tracking-[0.16em] ${DIM}`}>
                      Why now
                    </span>
                    {plainProse(setup.trigger)}
                  </p>
                  {setup.ignition ? (
                    <p className={`text-[14px] leading-relaxed ${MUTED}`}>
                      <span className={`mr-1.5 font-mono text-[12px] uppercase tracking-[0.16em] ${DIM}`}>
                        Buy signal
                      </span>
                      {plainProse(setup.ignition)}
                    </p>
                  ) : null}
                </div>

                <div className={`mt-1.5 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[15px] tabular-nums ${DIM}`}>
                  <span>{setupMeta(setup)}</span>
                  <span className="psx-dim">{seasonalityLine(setup.seasonality)}</span>
                  <span>score {setup.score}</span>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Early coiling watch: separate from the buy board */}
      {coiling && (
        <section className={`${PANEL} overflow-hidden`}>
          <BoardHeading
            title="Early Coiling Watch (Choppy Regime)"
            note={`${coiling.watch.length} on watch · not buy calls`}
          />
          <div className={`border-b px-3.5 py-2.5 sm:px-4 ${HAIR}`}>
            <p className={`text-[14px] leading-relaxed ${BODY}`}>
              Quiet shares with a tight range, volume that dried up then expanded, and relative
              strength against the KSE-100 proxy. These names are not confirmed buys and are not
              added to the Buy Board.
            </p>
            {coiling.regime && coiling.regime !== "CHOPPY" && (
              <p className={`mt-1 font-mono text-[13px] tabular-nums ${WARN}`}>
                Built for choppy markets · today&apos;s regime is {plain(coiling.regime)}.
              </p>
            )}
          </div>

          {coiling.watch.length === 0 ? (
            <p className={`px-4 py-7 text-center text-[14px] ${DIM}`}>
              No share passes the early-coiling watch checks this session.
            </p>
          ) : (
            <div className="divide-y psx-divide">
              {coiling.watch.map((row) => (
                <article key={row.ticker} className="psx-stock-row px-3.5 py-3.5 sm:px-4 sm:py-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
                      <span className={`font-mono text-[15px] font-semibold tracking-wide ${INK}`}>
                        {row.ticker}
                      </span>
                      <span className={`font-mono text-[12px] uppercase tracking-[0.12em] ${DIM}`}>
                        {row.sector}
                      </span>
                      <span className="rounded border psx-edge-warn psx-warn-soft px-1.5 py-0.5 font-mono text-[12px] font-semibold uppercase tracking-[0.12em] psx-warn">
                        Watch only · not confirmed
                      </span>
                    </div>
                    <div className="flex items-baseline gap-4 font-mono text-[14px] tabular-nums">
                      <span className={`text-[14px] ${MUTED}`}>
                        score <span className={`text-[15px] font-semibold ${INK}`}>{row.score}</span>
                        <span className={DIM}>/100</span>
                      </span>
                      <span className={`text-[15px] font-semibold ${INK}`}>
                        <span className={`mr-1 text-[12px] uppercase tracking-[0.14em] ${DIM}`}>PKR</span>
                        {money(row.close)}
                      </span>
                    </div>
                  </div>

                  <div className="mt-2.5 grid grid-cols-2 gap-x-5 gap-y-2.5 sm:grid-cols-4">
                    <Field
                      label="20-day range"
                      value={row.compression.range20Pct === null ? "—" : `${pct(row.compression.range20Pct, 1)}%`}
                      sub={
                        row.compression.atrContractionRatio === null
                          ? "volatility compression"
                          : `ATR ${pct(row.compression.atrContractionRatio, 2)}x base`
                      }
                    />
                    <Field
                      label="Volume turn"
                      value={
                        row.volume.postDryUpExpansionRatio === null
                          ? "—"
                          : `${pct(row.volume.postDryUpExpansionRatio, 2)}x`
                      }
                      sub={
                        row.volume.dryUpRatio === null
                          ? "after dry-up"
                          : `after dry-up to ${pct(row.volume.dryUpRatio * 100, 0)}%`
                      }
                      tone={UP}
                    />
                    <Field
                      label="Relative strength"
                      value={signedPct(row.relativeStrength.rs20Pct)}
                      sub="20 sessions vs KSE-100 proxy"
                      tone={(row.relativeStrength.rs20Pct ?? 0) >= 0 ? UP : DOWN}
                    />
                    <Field
                      label="Watch breakout"
                      value={`PKR ${money(row.breakoutLevel)}`}
                      sub={`range floor PKR ${money(row.riskLevel)}`}
                    />
                  </div>

                  <div className={`mt-2.5 space-y-1 border-t pt-2 ${HAIR}`}>
                    <p className={`text-[14px] leading-relaxed ${BODY}`}>
                      <span className={`mr-1.5 font-mono text-[12px] uppercase tracking-[0.16em] ${DIM}`}>
                        Why it is on watch
                      </span>
                      {row.triggers.join(" · ")}
                    </p>
                    {row.alignment.catalyst ? (
                      <p className={`text-[14px] leading-relaxed ${MUTED}`}>
                        <span className={`mr-1.5 font-mono text-[12px] uppercase tracking-[0.16em] ${DIM}`}>
                          Company news
                        </span>
                        {row.alignment.catalyst}
                        {row.alignment.seasonalAligned
                          ? ` · seasonal buy window open (${row.alignment.seasonalMonth ?? "current month"})`
                          : ""}
                      </p>
                    ) : row.alignment.seasonalAligned ? (
                      <p className={`text-[14px] leading-relaxed ${MUTED}`}>
                        <span className={`mr-1.5 font-mono text-[12px] uppercase tracking-[0.16em] ${DIM}`}>
                          Season
                        </span>
                        Buy window open ({row.alignment.seasonalMonth ?? "current month"})
                      </p>
                    ) : null}
                  </div>

                  <div className={`mt-1.5 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[13px] tabular-nums ${DIM}`}>
                    <span>compression {row.components.compression}/30</span>
                    <span>volume {row.components.volume}/25</span>
                    <span>relative strength {row.components.relativeStrength}/25</span>
                    <span>news + season {row.components.alignment}/20</span>
                  </div>
                </article>
              ))}
            </div>
          )}

          {coiling.trapFlags.length > 0 && (
            <div className={`border-t ${HAIR}`}>
              <div className={`border-b px-3.5 py-2 sm:px-4 ${HAIR}`}>
                <h3 className={`font-mono text-[12px] font-semibold uppercase tracking-[0.16em] ${MUTED}`}>
                  Trap flags excluded from the watch list
                </h3>
              </div>
              <div className="divide-y psx-divide">
                {coiling.trapFlags.map((trap) => (
                  <article key={`${trap.ticker}-${trap.trapType}`} className="psx-stock-row px-3.5 py-2.5 sm:px-4">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
                        <span className={`font-mono text-[15px] font-semibold tracking-wide ${INK}`}>
                          {trap.ticker}
                        </span>
                        <span className={`font-mono text-[12px] uppercase tracking-[0.12em] ${DIM}`}>
                          {trap.sector}
                        </span>
                        <span className={`font-mono text-[12px] uppercase tracking-[0.14em] ${DOWN}`}>
                          {trap.trapType ?? "Trap flag"}
                        </span>
                      </div>
                      <span className={`font-mono text-[14px] tabular-nums ${DOWN}`}>
                        {trap.floatTurnoverPct !== null
                          ? `${pct(trap.floatTurnoverPct, 1)}% of free float`
                          : `PKR ${money(trap.close)}`}
                      </span>
                    </div>
                    <p className={`mt-1 text-[14px] leading-relaxed ${BODY}`}>
                      {trap.trapReasons.join(" ")}
                    </p>
                  </article>
                ))}
              </div>
            </div>
          )}

          <p className={`border-t px-3.5 py-2 text-[14px] leading-snug sm:px-4 ${HAIR} ${DIM}`}>
            Watch list only. A name enters the Buy Board only after the desk&apos;s full framework confirms it.
            {coilingBacktest ? (
              <>
                {" "}Backtest {coilingBacktest.sessionRange.from?.slice(0, 4)}–{coilingBacktest.sessionRange.to?.slice(0, 4)}:{" "}
                {coilingBacktest.overall.signals} signals across {coilingBacktest.overall.signalTickers} shares ·{" "}
                63-session win {pct(coilingBacktest.overall.forward63?.winRatePct, 1)}% · avg{" "}
                {signedPct(coilingBacktest.overall.forward63?.avgReturnPct)}. Caveats: survivorship, liquidity,
                proxy benchmark, no historical news/seasonality replay.
              </>
            ) : null}
          </p>
        </section>
      )}

      {/* Avoid board */}
      <section className={`${PANEL} overflow-hidden`}>
        <BoardHeading title="Avoid Board · Risk Flags" note={`${alerts.length} shown · closes from the tape`} />
        {alerts.length === 0 ? (
          <p className={`px-4 py-7 text-center text-[14px] ${DIM}`}>
            No risk flag is stored for this session.
          </p>
        ) : (
          <div className="divide-y psx-divide">
            {alerts.map((alert) => (
              <article key={`${alert.alert}-${alert.ticker}`} className="psx-stock-row px-3.5 py-3.5 sm:px-4 sm:py-4">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
                    <span className={`font-mono text-[15px] font-semibold tracking-wide ${INK}`}>{alert.ticker}</span>
                    <span className={`font-mono text-[12px] uppercase tracking-[0.12em] ${DIM}`}>{alert.sector}</span>
                    <span className={`font-mono text-[12px] uppercase tracking-[0.16em] ${MUTED}`}>
                      {plain(alert.alert)}
                    </span>
                  </div>
                  <span className={`font-mono text-[15px] font-semibold tabular-nums ${DOWN}`}>
                    {alert.floatTurnoverPct !== undefined && alert.floatTurnoverPct !== null
                      ? `${pct(alert.floatTurnoverPct, 1)}%`
                      : `PKR ${pkrM(alert.instNetPkr)}`}
                    <span className={`ml-1 text-[12px] uppercase tracking-[0.14em] ${DIM}`}>of shares traded</span>
                  </span>
                </div>

                <div className="mt-2.5 grid grid-cols-2 gap-x-5 gap-y-2.5 sm:grid-cols-4">
                  <Field
                    label="Big-player flow"
                    value={`PKR ${pkrM(alert.instNetPkr)}`}
                    sub={`sold ${alert.sellStreak} sessions`}
                    tone={DOWN}
                  />
                  <Field
                    label="20-day move"
                    value={signedPct(alert.ret20dPct)}
                    sub="before the alert"
                    tone={(alert.ret20dPct ?? 0) >= 0 ? WARN : DOWN}
                  />
                  <Field
                    label="Shares traded"
                    value={
                      alert.floatTurnoverPct !== undefined && alert.floatTurnoverPct !== null
                        ? `${pct(alert.floatTurnoverPct, 1)}%`
                        : "—"
                    }
                    sub={`flag at ${desk?.freeFloatDistributionPct ?? 15}%+`}
                  />
                  <Field label="Risk score" value={String(alert.score)} sub="flag weight" />
                </div>

                <p className={`mt-2.5 border-t pt-2 text-[14px] leading-relaxed ${HAIR} ${BODY}`}>
                  {plainProse(alert.detail)}
                </p>
                <div className={`mt-1.5 font-mono text-[15px] tabular-nums ${DIM}`}>
                  {seasonalityLine(alert.seasonality)}
                </div>
              </article>
            ))}
          </div>
        )}
        <p className={`border-t px-3.5 py-2 text-[15px] leading-snug sm:px-4 ${HAIR} ${DIM}`}>
          Flags use today&apos;s prices only: big players keep selling, one day trades more than 15% of the free
          shares, small buyers chase a big run, a rights issue is priced above its fair value, 30 sessions pass
          with no progress, or a share prints no volume.
        </p>
      </section>
    </div>
  );
}
