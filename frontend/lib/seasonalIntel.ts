/**
 * Shared seasonal intelligence helpers.
 *
 * Merges `seasonality_matrix.json` (history) with `latest.json` and
 * `daily_alpha_brief.json` (today's tape). Pure functions only, so the server
 * desk and the client Best Months page compute the same answers.
 */

export const MONTH_NAMES = [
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

export const STATUS_ACTIVE = "ACCUMULATION WINDOW ACTIVE";
export const STATUS_WATCH = "WATCH";
export const STATUS_EXTENDED = "EXTENDED / WAIT PULLBACK";
export const STATUS_OFF = "OFF-SEASON";

export type WindowStats = {
  samples: number;
  winRatePct: number;
  avgPct: number;
  medianPct: number;
  p25Pct: number;
  p90Pct: number;
  worstPct: number;
};

export type CalendarCell = {
  month: number;
  label: string;
  samples: number;
  winRatePct: number;
  avgForward60Pct: number;
  avgForward90Pct: number;
  isPeak: boolean;
  isAccumulation: boolean;
};

export type MatrixPosition = {
  rangePositionPct: number;
  drawdownFromHighPct: number;
  offLowPct: number;
  momentum60Pct: number;
};

export type MatrixTicker = {
  ticker: string;
  sector: string;
  status: string;
  phaseNote: string;
  lastDate: string;
  lastClose: number;
  peakMonths: string[];
  accumulationMonths: string[];
  monthsUntilWindow: number;
  accumulationWindowStats: { forward60: WindowStats; forward90: WindowStats };
  peakWindowStats?: { forward60: WindowStats; forward90?: WindowStats };
  position: MatrixPosition;
  liquidity?: { avgTurnoverPkr: number; avgVolume: number; liquid: boolean };
  avgTurnoverPkr?: number;
  liquid?: boolean;
  extended?: boolean;
  ret20dPct?: number | null;
  swingPositionPct?: number | null;
  bearishDivergence?: boolean;
  divergenceNote?: string | null;
  calendar: CalendarCell[];
};

export type MatrixSector = {
  sector: string;
  status: string;
  peakMonths: string[];
  accumulationMonths: string[];
  rationale: string;
  tickers: MatrixTicker[];
};

export type MatrixPayload = {
  generatedAt: string;
  meta: { currentMonth: number; currentMonthLabel: string; minHistoryBars?: number };
  sessionRange: { from: string | null; to: string | null; tickers: number; sectors: number };
  summary: {
    tickersAnalyzed: number;
    activeWindows: number;
    extendedWindows?: number;
    sectorsActive: number;
    sectorsWatching: number;
    sectorsOffSeason: number;
  };
  sectors: MatrixSector[];
};

/* ------------------------------------------------------------------ tape */

export type TapeSource = "setup" | "pick" | "extended";

export type TapeEntry = {
  ticker: string;
  source: TapeSource;
  sessionDate: string | null;
  volumeRatio: number | null;
  volumeZScore: number | null;
  momentumLeader: boolean;
  above50: boolean;
  confluenceScore: number | null;
  confluenceMax: number | null;
  flowPkr: number | null;
  rank: number | null;
};

type RawSetup = {
  ticker?: string;
  tags?: string[];
  metrics?: {
    volumeRatio20?: number | null;
    volumeRatio50?: number | null;
    institutionalNetPkr?: number;
  };
  confluence?: { score?: number; max?: number };
};

type RawPick = {
  ticker?: string;
  edges?: string[];
  volumeZScore?: number | null;
  rank?: number;
};

type RawBrief = { sessionDate?: string; picks?: RawPick[] };
type RawLatest = { sessionDate?: string; institutionalSetups?: RawSetup[] };

/** One record per ticker of what today's tape says, if anything. */
export function buildTapeMap(latest: unknown, alpha: unknown): Map<string, TapeEntry> {
  const map = new Map<string, TapeEntry>();
  const desk = (latest ?? null) as RawLatest | null;
  const brief = (alpha ?? null) as RawBrief | null;
  const session = desk?.sessionDate ?? brief?.sessionDate ?? null;

  for (const setup of desk?.institutionalSetups ?? []) {
    if (!setup?.ticker) continue;
    map.set(setup.ticker, {
      ticker: setup.ticker,
      source: "setup",
      sessionDate: session,
      volumeRatio: setup.metrics?.volumeRatio50 ?? setup.metrics?.volumeRatio20 ?? null,
      volumeZScore: null,
      momentumLeader: false,
      above50: false,
      confluenceScore: setup.confluence?.score ?? null,
      confluenceMax: setup.confluence?.max ?? null,
      flowPkr: setup.metrics?.institutionalNetPkr ?? null,
      rank: null,
    });
  }

  for (const pick of brief?.picks ?? []) {
    if (!pick?.ticker) continue;
    const edges = pick.edges ?? [];
    const base = map.get(pick.ticker);
    map.set(pick.ticker, {
      ticker: pick.ticker,
      source: base ? base.source : "pick",
      sessionDate: session,
      volumeRatio: base?.volumeRatio ?? null,
      volumeZScore: pick.volumeZScore ?? null,
      momentumLeader: edges.some((edge) => /MOMENTUM/i.test(edge)),
      above50: edges.some((edge) => /50D/i.test(edge)),
      confluenceScore: base?.confluenceScore ?? null,
      confluenceMax: base?.confluenceMax ?? null,
      flowPkr: base?.flowPkr ?? null,
      rank: pick.rank ?? null,
    });
  }

  return map;
}

/** Today's desk or brief names this share. */
export function tapeConfirmed(entry: TapeEntry | null | undefined): boolean {
  return Boolean(entry && (entry.source === "setup" || entry.source === "pick"));
}

/** Plain words for the tape side of the read. */
export function tapeLabel(entry: TapeEntry | null | undefined): string {
  if (!entry) return "No tape backing today";
  if (entry.source === "setup") {
    return entry.confluenceScore !== null && entry.confluenceMax !== null
      ? `In today's buy board · ${entry.confluenceScore} of ${entry.confluenceMax} checks`
      : "In today's buy board";
  }
  if (entry.source === "pick") {
    return entry.rank ? `In today's top picks · rank ${entry.rank}` : "In today's top picks";
  }
  return "Flagged too high in today's brief";
}

export function volumeLabel(entry: TapeEntry | null | undefined): string {
  if (!entry) return "Volume not checked";
  if (entry.volumeRatio !== null && Number.isFinite(entry.volumeRatio)) {
    const value = entry.volumeRatio.toFixed(2);
    return entry.volumeRatio >= 1
      ? `Volume ${value}x normal`
      : `Quiet volume ${value}x normal`;
  }
  if (entry.volumeZScore !== null && Number.isFinite(entry.volumeZScore)) {
    return `Volume ${entry.volumeZScore >= 0 ? "above" : "below"} normal (z ${entry.volumeZScore.toFixed(2)})`;
  }
  return entry.source === "pick" ? "Volume not stored" : "Quiet volume not stored";
}

export function isLiquid(t: MatrixTicker): boolean {
  return t.liquid ?? t.liquidity?.liquid ?? false;
}

export function turnoverOf(t: MatrixTicker): number {
  return t.avgTurnoverPkr ?? t.liquidity?.avgTurnoverPkr ?? 0;
}

/* --------------------------------------------------------------- season */

export type SeasonRead = {
  monthIndex: number;
  monthLabel: string;
  liquid: boolean;
  inBuyWindow: boolean;
  inPeakMonth: boolean;
  strong: boolean;
  tooHigh: boolean;
  rangePos: number;
  win60: number;
  avg60: number;
  win90: number;
  avg90: number;
  monthWin: number;
  monthAvg90: number;
  cell: CalendarCell | null;
};

export function readSeason(t: MatrixTicker, monthIndex: number): SeasonRead {
  const cell = t.calendar?.[monthIndex - 1] ?? null;
  const f60 = t.accumulationWindowStats?.forward60;
  const f90 = t.accumulationWindowStats?.forward90;
  const win60 = f60?.winRatePct ?? 0;
  const avg60 = f60?.avgPct ?? 0;
  const win90 = f90?.winRatePct ?? 0;
  const avg90 = f90?.avgPct ?? 0;
  const rangePos = t.position?.rangePositionPct ?? 100;
  const monthLabel = MONTH_NAMES[monthIndex - 1] ?? "";
  const accMonths = t.accumulationMonths ?? [];
  const inBuyWindow =
    Boolean(cell?.isAccumulation) ||
    (t.status === STATUS_ACTIVE && accMonths.includes(monthLabel));
  const inPeakMonth = Boolean(cell?.isPeak) || (t.peakMonths ?? []).includes(monthLabel);
  const strong = win60 >= 55 && avg90 >= 0 && (f60?.samples ?? 0) >= 8;
  const tooHigh =
    rangePos > 60 ||
    rangePos > 85 ||
    Boolean(t.extended) ||
    t.status === STATUS_EXTENDED ||
    Boolean(t.bearishDivergence);
  return {
    monthIndex,
    monthLabel,
    liquid: isLiquid(t),
    inBuyWindow,
    inPeakMonth,
    strong,
    tooHigh,
    rangePos,
    win60,
    avg60,
    win90,
    avg90,
    monthWin: cell?.winRatePct ?? 0,
    monthAvg90: cell?.avgForward90Pct ?? 0,
    cell,
  };
}

/* ------------------------------------------------------------- priority */

export type Priority = 1 | 2 | 3;
export type Action = "Buy Now" | "Buy on weak days" | "Wait";

export type PriorityRead = {
  priority: Priority;
  action: Action;
  reason: string;
};

export function priorityOf(
  t: MatrixTicker,
  season: SeasonRead,
  tape: TapeEntry | null | undefined,
): PriorityRead {
  if (!season.liquid) {
    return { priority: 3, action: "Wait", reason: "Trades too little to enter and exit safely." };
  }
  if (season.tooHigh) {
    return { priority: 3, action: "Wait", reason: "Price already ran up — wait for a pullback." };
  }
  if (season.inPeakMonth && !season.inBuyWindow) {
    return {
      priority: 3,
      action: "Wait",
      reason: "Peak month now — plan the exit, do not start a new buy.",
    };
  }
  if (!season.inBuyWindow) {
    return {
      priority: 3,
      action: "Wait",
      reason:
        t.status === STATUS_WATCH
          ? "Buy window is not open yet — set an alert."
          : "Season is closed this month.",
    };
  }
  if (!season.strong) {
    return {
      priority: 3,
      action: "Wait",
      reason: "Buy window is open, but the history is not strong enough.",
    };
  }
  if (tapeConfirmed(tape)) {
    return {
      priority: 1,
      action: "Buy Now",
      reason: "Buy window open and today's tape backs it.",
    };
  }
  return {
    priority: 2,
    action: "Buy on weak days",
    reason: "Buy window open — accumulate on dips until the tape confirms.",
  };
}

/* ----------------------------------------------------------------- hold */

export type HoldPlan = {
  days: number;
  holdLabel: string;
  exitLabel: string;
  exitNote: string;
  riskCue: string;
  badCasePct: number;
};

function monthAfter(label: string): string {
  const index = MONTH_NAMES.indexOf(label);
  return index < 0 ? "" : MONTH_NAMES[(index + 1) % 12];
}

export function holdPlan(t: MatrixTicker, season: SeasonRead): HoldPlan {
  const f60 = t.accumulationWindowStats?.forward60;
  const f90 = t.accumulationWindowStats?.forward90;
  const win60 = f60?.winRatePct ?? 0;
  const avg60 = f60?.avgPct ?? 0;
  const win90 = f90?.winRatePct ?? 0;
  const avg90 = f90?.avgPct ?? 0;
  const days = win90 > win60 + 5 || avg90 > avg60 * 1.25 ? 90 : 60;

  const peaks = t.peakMonths ?? [];
  let exitLabel = "";
  if (peaks.length > 1) exitLabel = `${peaks[0]}–${peaks[peaks.length - 1]}`;
  else if (peaks.length === 1) exitLabel = peaks[0];
  else {
    const acc = (t.accumulationMonths ?? []).slice(-1)[0];
    const next = acc ? monthAfter(acc) : "";
    exitLabel = next || season.monthLabel;
  }

  const badCase = Math.abs(days === 90 ? f90?.p25Pct ?? 0 : f60?.p25Pct ?? 0);
  const exitNote = season.inPeakMonth
    ? `${exitLabel} is a peak month — sell into strength, do not add.`
    : `Hold about ${days} days · sell into ${exitLabel}.`;

  const riskCue = `Sell if the close falls 8% below your buy price, or if the buy window ends with no volume. A bad year in this window fell ${badCase.toFixed(1)}%.`;

  return {
    days,
    holdLabel: `About ${days} days`,
    exitLabel,
    exitNote,
    riskCue,
    badCasePct: badCase,
  };
}

/* ---------------------------------------------------------------- format */

export const signedPct = (value: number, digits = 1) =>
  `${value >= 0 ? "+" : "−"}${Math.abs(value).toFixed(digits)}%`;

export const fixedPct = (value: number, digits = 0) => `${value.toFixed(digits)}%`;
