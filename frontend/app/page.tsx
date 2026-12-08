import fs from "node:fs";
import path from "node:path";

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
    s.status,
    s.coverage === "SECTOR" ? `${s.month ?? "—"} sector` : s.month,
    s.winRate60Pct === null ? null : `60d win ${pct(s.winRate60Pct, 0)}%`,
    s.avgForward60Pct === null ? null : `avg ${signedPct(s.avgForward60Pct)}`,
  ]
    .filter(Boolean)
    .join(" · ");

const setupMeta = (setup: InstitutionalSetup) => {
  const m = setup.metrics;
  const parts: string[] = [];
  const vol = m.volumeRatio50 ?? m.volumeRatio20;
  if (vol !== null && vol !== undefined) parts.push(`vol ${pct(vol)}x`);
  if (m.dryUpRatio !== null && m.dryUpRatio !== undefined) parts.push(`dry-up ${pct(m.dryUpRatio * 100, 0)}%`);
  if (m.freeFloatPct !== null && m.freeFloatPct !== undefined) parts.push(`float ${pct(m.freeFloatPct, 1)}%`);
  if (setup.floatTurnover.pct !== null) parts.push(`turnover ${pct(setup.floatTurnover.pct)}%`);
  if (m.ret20dPct !== null && m.ret20dPct !== undefined) parts.push(`20d ${signedPct(m.ret20dPct)}`);
  if (m.peRatio !== null && m.peRatio !== undefined) parts.push(`p/e ${pct(m.peRatio)}`);
  return parts.join("  ·  ");
};

/* ---------- restrained institutional palette ---------- */

const INK = "text-[#E7EBF0]";
const BODY = "text-[#98A2B0]";
const MUTED = "text-[#8A94A2]";
const DIM = "text-[#67717F]";
const HAIR = "border-[#1C222B]";
const PANEL = "border border-[#1C222B] bg-[#0B0F14]";
const UP = "text-[#4FAE8B]";
const DOWN = "text-[#C4706A]";
const WARN = "text-[#C6A35F]";

const REGIME_DOT: Record<string, string> = {
  TRENDING: "bg-[#4FAE8B]",
  CHOPPY: "bg-[#C6A35F]",
  STRESS: "bg-[#C4706A]",
  UNKNOWN: "bg-[#3A4553]",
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
      <div className={`font-mono text-[9px] uppercase tracking-[0.16em] ${DIM}`}>{label}</div>
      <div className={`mt-0.5 truncate font-mono text-[12px] font-medium tabular-nums ${tone ?? INK}`}>
        {value}
      </div>
      {sub ? (
        <div className={`mt-0.5 truncate font-mono text-[10px] tabular-nums ${DIM}`}>{sub}</div>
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
      <div className={`font-mono text-[9px] uppercase tracking-[0.16em] ${DIM}`}>{label}</div>
      <div className={`mt-1 font-mono text-[17px] font-semibold leading-none tabular-nums ${tone ?? INK}`}>
        {value}
      </div>
      <div className={`mt-1.5 truncate font-mono text-[10px] tabular-nums ${DIM}`}>{sub}</div>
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
            className={`h-2.5 w-[5px] ${layer.met ? "bg-[#4FAE8B]" : "bg-[#252D38]"}`}
          />
        ))}
      </span>
      <span className={`font-mono text-[11px] tabular-nums ${tone}`}>
        {confluence.score}
        <span className={DIM}>/{confluence.max}</span>
      </span>
    </span>
  );
}

function BoardHeading({ title, note }: { title: string; note: string }) {
  return (
    <header className={`flex flex-wrap items-baseline justify-between gap-2 border-b px-3.5 py-2.5 sm:px-4 ${HAIR}`}>
      <h2 className={`font-mono text-[10px] font-semibold uppercase tracking-[0.18em] ${MUTED}`}>{title}</h2>
      <span className={`font-mono text-[10px] tabular-nums ${DIM}`}>{note}</span>
    </header>
  );
}

export default function DailyDeskPage() {
  const latest = readJson<Latest>("latest.json");
  const alpha = readJson<AlphaBrief>("daily_alpha_brief.json");
  const setups = latest?.institutionalSetups ?? [];
  const alerts = latest?.distributionAlerts ?? [];
  const desk = latest?.institutionalDesk;
  const sbpRate = latest?.sbpRate ?? 12;
  const regime = alpha?.marketRegime.regime ?? "UNKNOWN";
  const kse = latest?.kse100;
  const kseUp = (kse?.changePct ?? 0) >= 0;
  const breadth = desk?.macroBreadthPct ?? null;
  const breadthFloor = desk?.macroBreadthFloorPct ?? 40;
  const breadthOk = breadth !== null && breadth >= breadthFloor;
  const regimeAsOf = alpha?.sessionDate ?? null;
  const regimeStale = Boolean(regimeAsOf && latest && regimeAsOf !== latest.sessionDate);
  const expected = latest?.expectedSessionDate ?? latest?.sessionDate ?? null;
  const sessionFresh = latest
    ? latest.sessionFresh ?? (expected !== null && latest.sessionDate === expected)
    : true;
  const inputs = desk
    ? [
        `NCCPL ${desk.flowSession ?? "not stored"}`,
        `${desk.flowSessions} sessions`,
        `${desk.sectorsTracked} sectors`,
        `${desk.catalystEvents} catalyst filings`,
        `dry-up ${desk.dryUpBandPct?.join("–") ?? "20–30"}%`,
        `pivot ${desk.pocketPivotMultiple ?? 2}x`,
        `time-stop ${desk.timeStopSessions ?? 30}`,
        `${desk.carryTrapsSuppressed ?? 0} carry traps suppressed`,
      ].join("   ·   ")
    : null;

  return (
    <div className="space-y-4">
      <header className={`flex flex-wrap items-end justify-between gap-3 border-b pb-3 ${HAIR}`}>
        <div className="min-w-0">
          <div className={`font-mono text-[9px] uppercase tracking-[0.22em] ${DIM}`}>
            PSX · Institutional Equity Desk
          </div>
          <h1 className={`mt-1 text-[21px] font-semibold leading-tight tracking-tight ${INK}`}>
            Today&apos;s Trade Desk
          </h1>
        </div>
        <div className={`flex flex-wrap items-baseline gap-x-4 gap-y-1 font-mono text-[11px] tabular-nums ${MUTED}`}>
          <span className="uppercase tracking-[0.14em]">
            Session <span className={`ml-1 ${INK}`}>{latest?.sessionDate ?? "—"}</span>
          </span>
          <span className="hidden h-3 w-px bg-[#252D38] sm:block" />
          <span className="uppercase tracking-[0.14em]">
            EOD close{" "}
            <span className={`ml-1 ${sessionFresh ? UP : WARN}`}>
              {sessionFresh ? "certified" : `stale · expected ${expected}`}
            </span>
          </span>
        </div>
      </header>

      {!latest && (
        <div className={`${PANEL} px-4 py-3 text-[12px] ${BODY}`}>
          No signal file yet — run{" "}
          <code className="font-mono text-[11px] text-[#C6A35F]">python backend/scripts/process_daily_tape.py</code>.
        </div>
      )}

      {/* Posture */}
      <section className={`${PANEL} overflow-hidden`}>
        <BoardHeading title="Market & Rate Posture" note={`SBP floor 11.00% · ceiling 13.00%`} />
        <div className="grid grid-cols-2 divide-[#1C222B] sm:grid-cols-4 sm:divide-x">
          <Kpi
            label="SBP policy rate"
            value={`${pct(sbpRate, 2)}%`}
            sub="Overnight target"
            className={`border-b border-[#1C222B] sm:border-b-0 ${HAIR}`}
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
            className={`border-b border-l border-[#1C222B] sm:border-b-0 ${HAIR}`}
          />
          <Kpi
            label="Macro breadth"
            value={breadth === null ? "—" : `${pct(breadth, 1)}%`}
            sub={`vs ${pct(breadthFloor, 0)}% floor · ${breadthOk ? "pass" : "fail"}`}
            tone={breadthOk ? UP : DOWN}
            className={`border-b border-[#1C222B] sm:border-b-0 sm:border-l ${HAIR}`}
          />
          <Kpi
            label="Institutions · 10s"
            value={`PKR ${pkrM(desk?.institutionalNetPkr)}`}
            sub={`NCCPL through ${desk?.flowSession ?? "—"}`}
            tone={(desk?.institutionalNetPkr ?? 0) >= 0 ? UP : DOWN}
            className="border-l border-[#1C222B]"
          />
        </div>

        <div className={`flex flex-wrap items-baseline gap-x-2 gap-y-1 border-t px-3.5 py-2.5 sm:px-4 ${HAIR}`}>
          <span className="inline-flex items-center gap-1.5">
            <span className={`h-1.5 w-1.5 rounded-full ${REGIME_DOT[regime] ?? REGIME_DOT.UNKNOWN}`} />
            <span className={`font-mono text-[10px] font-semibold uppercase tracking-[0.16em] ${INK}`}>{regime}</span>
          </span>
          {regimeStale && (
            <span className={`font-mono text-[9px] uppercase tracking-[0.14em] ${WARN}`}>
              as of {regimeAsOf} · stale
            </span>
          )}
          <p className={`min-w-0 text-[11px] leading-relaxed ${BODY}`}>
            {alpha
              ? `${regimeStale ? `Archived ${regimeAsOf} read: ` : ""}${alpha.marketRegime.posture}`
              : "Regime read unavailable for this session."}
          </p>
        </div>

        {inputs ? (
          <div className={`border-t px-3.5 py-2 sm:px-4 font-mono text-[10px] leading-relaxed tabular-nums ${HAIR} ${DIM}`}>
            {inputs}
          </div>
        ) : null}
      </section>

      {/* Top setups */}
      <section className={`${PANEL} overflow-hidden`}>
        <BoardHeading
          title="Buy Board · Top Setups"
          note={`${setups.length} shown · min ${desk?.minConfluence ?? 3}/6 layers`}
        />
        {setups.length === 0 ? (
          <p className={`px-4 py-7 text-center text-[11px] ${DIM}`}>
            No name clears three of the six framework layers this session.
          </p>
        ) : (
          <div className="divide-y divide-[#161C24]">
            {setups.map((setup) => (
              <article key={`${setup.strategy}-${setup.ticker}`} className="px-3.5 py-3 sm:px-4">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
                    <span className={`font-mono text-[13px] font-semibold tracking-wide ${INK}`}>{setup.ticker}</span>
                    <span className={`font-mono text-[10px] uppercase tracking-[0.12em] ${DIM}`}>{setup.sector}</span>
                    <span className={`font-mono text-[9px] uppercase tracking-[0.16em] ${MUTED}`}>
                      {setup.strategy}
                    </span>
                  </div>
                  <div className="flex items-baseline gap-4 font-mono text-[11px] tabular-nums">
                    <Confluence confluence={setup.confluence} />
                    <span className={`text-[13px] font-semibold ${INK}`}>
                      <span className={`mr-1 text-[9px] uppercase tracking-[0.14em] ${DIM}`}>PKR</span>
                      {money(setup.close)}
                    </span>
                  </div>
                </div>

                <div className="mt-2.5 grid grid-cols-2 gap-x-5 gap-y-2.5 sm:grid-cols-4">
                  <Field
                    label="Entry zone"
                    value={
                      setup.entryZone.low === setup.entryZone.high
                        ? money(setup.entryZone.low)
                        : `${money(setup.entryZone.low)} – ${money(setup.entryZone.high)}`
                    }
                  />
                  <Field
                    label="Invalidation"
                    value={`PKR ${money(setup.invalidationPrice)}`}
                    sub={`${pct(((setup.invalidationPrice - setup.close) / setup.close) * 100, 1)}% from close`}
                    tone={DOWN}
                  />
                  <Field
                    label="Time stop"
                    value={`${setup.timeStop.sessionsRemaining}/${setup.timeStop.limit} sess`}
                    sub={`exit by ${shortDate(setup.timeStop.deadline)}`}
                  />
                  <Field
                    label="Flow · institutions"
                    value={`PKR ${pkrM(setup.metrics.institutionalNetPkr)}`}
                    sub={`${setup.metrics.flowSessions ?? 0} sessions stored`}
                    tone={(setup.metrics.institutionalNetPkr ?? 0) >= 0 ? UP : MUTED}
                  />
                </div>

                <div className={`mt-2.5 space-y-1 border-t pt-2 ${HAIR}`}>
                  <p className={`text-[11px] leading-relaxed ${BODY}`}>
                    <span className={`mr-1.5 font-mono text-[9px] uppercase tracking-[0.16em] ${DIM}`}>Trigger</span>
                    {setup.trigger}
                  </p>
                  {setup.ignition ? (
                    <p className={`text-[11px] leading-relaxed ${MUTED}`}>
                      <span className={`mr-1.5 font-mono text-[9px] uppercase tracking-[0.16em] ${DIM}`}>Ignition</span>
                      {setup.ignition}
                    </p>
                  ) : null}
                </div>

                <div className={`mt-1.5 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[10px] tabular-nums ${DIM}`}>
                  <span>{setupMeta(setup)}</span>
                  <span className="text-[#7C8695]">{seasonalityLine(setup.seasonality)}</span>
                  <span>setup score {setup.score}</span>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Avoid board */}
      <section className={`${PANEL} overflow-hidden`}>
        <BoardHeading title="Avoid Board · Distribution" note={`${alerts.length} shown · closed out on the tape`} />
        {alerts.length === 0 ? (
          <p className={`px-4 py-7 text-center text-[11px] ${DIM}`}>
            No distribution, free-float turnover, dead-capital or stale-tape flag is stored for this session.
          </p>
        ) : (
          <div className="divide-y divide-[#161C24]">
            {alerts.map((alert) => (
              <article key={`${alert.alert}-${alert.ticker}`} className="px-3.5 py-3 sm:px-4">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
                    <span className={`font-mono text-[13px] font-semibold tracking-wide ${INK}`}>{alert.ticker}</span>
                    <span className={`font-mono text-[10px] uppercase tracking-[0.12em] ${DIM}`}>{alert.sector}</span>
                    <span className={`font-mono text-[9px] uppercase tracking-[0.16em] ${MUTED}`}>{alert.alert}</span>
                  </div>
                  <span className={`font-mono text-[13px] font-semibold tabular-nums ${DOWN}`}>
                    {alert.floatTurnoverPct !== undefined && alert.floatTurnoverPct !== null
                      ? `${pct(alert.floatTurnoverPct, 1)}%`
                      : `PKR ${pkrM(alert.instNetPkr)}`}
                    <span className={`ml-1 text-[9px] uppercase tracking-[0.14em] ${DIM}`}>float turn</span>
                  </span>
                </div>

                <div className="mt-2.5 grid grid-cols-2 gap-x-5 gap-y-2.5 sm:grid-cols-4">
                  <Field
                    label="Institutions"
                    value={`PKR ${pkrM(alert.instNetPkr)}`}
                    sub={`sold ${alert.sellStreak} sessions`}
                    tone={DOWN}
                  />
                  <Field
                    label="20d return"
                    value={signedPct(alert.ret20dPct)}
                    sub="into the alert"
                    tone={(alert.ret20dPct ?? 0) >= 0 ? WARN : DOWN}
                  />
                  <Field
                    label="Float turnover"
                    value={
                      alert.floatTurnoverPct !== undefined && alert.floatTurnoverPct !== null
                        ? `${pct(alert.floatTurnoverPct, 1)}%`
                        : "—"
                    }
                    sub={`flag at ${desk?.freeFloatDistributionPct ?? 15}%+`}
                  />
                  <Field label="Alert score" value={String(alert.score)} sub="framework weight" />
                </div>

                <p className={`mt-2.5 border-t pt-2 text-[11px] leading-relaxed ${HAIR} ${BODY}`}>{alert.detail}</p>
                <div className={`mt-1.5 font-mono text-[10px] tabular-nums ${DIM}`}>
                  {seasonalityLine(alert.seasonality)}
                </div>
              </article>
            ))}
          </div>
        )}
        <p className={`border-t px-3.5 py-2 text-[10px] leading-snug sm:px-4 ${HAIR} ${DIM}`}>
          Flags fire on stored tape only: sustained institutional net selling, a single session above 15% of free
          float, retail chasing an extension, rights priced above TERP, the 30-session clock, or no printed volume.
        </p>
      </section>
    </div>
  );
}
