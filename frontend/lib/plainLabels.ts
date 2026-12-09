/**
 * Plain-language labels for the desk UI.
 *
 * The backend stores compact codes ("INSTITUTIONAL DISTRIBUTION", "CHOPPY").
 * The screens show everyday trading words instead. Nothing here changes a
 * number: prices, dates, percentages and ledger results pass through as-is.
 */

const TERMS: Record<string, string> = {
  // Market regime (daily_alpha_brief.json)
  TRENDING: "Trend up",
  CHOPPY: "No clear trend",
  STRESS: "Stress",
  UNKNOWN: "Unknown",

  // Setup strategies and alert codes (latest.json, history.json labels)
  "SEASONAL ALIGNED": "Right season",
  "PUCARS CATALYST": "Fresh company news",
  "LOW-FLOAT SQUEEZE": "Few shares for sale",
  "INSTITUTIONAL DISTRIBUTION": "Big players selling",
  "RETAIL-CHASED EXTENSION": "Small buyers chased too far",
  "FREE-FLOAT DISTRIBUTION": "Heavy share supply",
  "LIQUIDITY SWEEP BUY": "Buyers took the offers",
  "STALE / NON-TRADED": "No volume",
  "RS ACCUMULATION WATCH": "Quiet buying",
  "LoR TRAP": "Rate cut already priced in",
  "INSIDER / FORM 31-32": "Insider filing",
  "FIPI/LIPI ABSORPTION": "Funds are buying",
  "POCKET PIVOT": "Volume turning up",
  "VOLUME DRY-UP": "Volume dried up",

  // Seasonality status (seasonality_matrix.json, latest.json)
  "ACCUMULATION WINDOW ACTIVE": "Buy window open",
  "EXTENDED / WAIT PULLBACK": "Too high, wait",
  WATCH: "Coming soon",
  "OFF-SEASON": "Season closed",
  "SEASONAL TAILWIND": "Season helps",

  // Ledger status (history.json)
  OPEN: "Still open",
  "TARGET HIT": "Hit target",
  "STOPPED / INVALIDATED": "Stopped out",
  "TIME-STOPPED": "Closed on time limit",
  "AVOID CONFIRMED": "Avoid was right",
  "AVOID MISSED": "Avoid was wrong",
};

/** Everyday wording for a stored code; unknown codes keep their shape. */
export function plain(code: string | null | undefined): string {
  if (!code) return "—";
  const hit = TERMS[code] ?? TERMS[code.toUpperCase()];
  if (hit) return hit;
  const lowered = code.toLowerCase();
  return lowered.charAt(0).toUpperCase() + lowered.slice(1);
}

const PROSE: Array<[RegExp, string]> = [
  [/pocket pivot ignition:/gi, "Volume signal:"],
  [/no pocket pivot yet: pre-ignition coil, enter only on a/gi, "Not triggered yet — buy only on a"],
  [/pocket pivot:/gi, "Volume surge:"],
  [/>2x volume up day/gi, "day with twice the normal volume"],
  [/hard exit on a close below/gi, "Sell if it closes below"],
  [/hard invalidation on a close below/gi, "Sell if it closes below"],
  [/or when the seasonal window closes without institutional flow/gi,
    "or if the buy window ends with no big-player buying"],
  [/institutional flow/gi, "big-player buying"],
  [/seasonal window/gi, "buy window"],
  [/on the 50-session average volume/gi, "of the normal 50-session volume"],
  [/the 10-session down-volume max/gi, "the highest down-day volume of the last 10 sessions"],
  [/while institutions sold/gi, "while big players sold"],
  [/retail net bought/gi, "small buyers bought"],
  [/institutions net sold/gi, "big players net sold"],
  [/free float/gi, "shares available to the public"],
  [/supply is being unloaded/gi, "sellers are unloading stock"],
  [/diverging into the top/gi, "weakening near the top"],
];

/** Plain wording for a backend sentence; numbers and dates stay untouched. */
export function plainProse(text: string | null | undefined): string {
  if (!text) return "";
  return PROSE.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}
