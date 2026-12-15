#!/usr/bin/env python3
"""coiling_watch.py - early coiling / accumulation watch for choppy markets.

The screen looks for a share that is still quiet but starting to turn:

  1. Compression: the last 20 sessions trade in a tight range while ATR(14)
     contracts against ATR(60).
  2. Dry-up then expansion: the 7-session volume just before the last 3 sessions
     dried up against the 50-session average, and the last 3 sessions are
     expanding again.
  3. Relative strength: the share is outperforming the equal-weight market proxy
     (a KSE-100 stand-in, because the free tape store has no index history).
  4. Alignment: a recent PUCARS catalyst and/or an open seasonal buy window.

A name must be liquid (ordinary equity, >= PKR 12, 20-session average turnover
>= PKR 15M, average volume >= 20,000) and must not show a distribution or pump
trap. Trap candidates are published separately and are never called buys.
Nothing here is a buy call: the output is a watch list, not a setup board.
"""
from __future__ import annotations

import argparse
import bisect
import json
import math
import sqlite3
import sys
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Iterable, Sequence

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BACKEND_DIR.parent
SCRIPTS_DIR = BACKEND_DIR / "scripts"
for _path in (str(SCRIPTS_DIR), str(BACKEND_DIR)):
    if _path not in sys.path:
        sys.path.insert(0, _path)

from quant_modules import (  # noqa: E402
    EQUITY_TICKER_SQL,
    FREE_FLOAT_DISTRIBUTION_PCT,
    calc_catalyst,
    calc_float_turnover,
    is_ordinary_equity,
)
from institutional_desk import load_seasonality  # noqa: E402
from src.quant.sector_rotation import DEFAULT_SECTOR_MAP  # noqa: E402

# ---------------------------------------------------------------------------
# Tunables
# ---------------------------------------------------------------------------

COMPRESSION_WINDOW = 20
MIN_HISTORY_BARS = 60
ATR_FAST = 14
ATR_BASE = 60
MAX_TIGHT_RANGE_PCT = 15.0
DRY_WINDOW_START = 10       # 10 sessions back ...
DRY_WINDOW_END = 3          # ... to 3 sessions back = 7-session dry-up window
EXPANSION_WINDOW = 3
VOLUME_BASE_WINDOW = 50

MIN_PRICE_PKR = 12.0
MIN_AVG_TURNOVER_PKR = 15_000_000.0
MIN_AVG_VOLUME = 20_000

CATALYST_WINDOW_DAYS = 60
WATCH_SCORE_FLOOR = 55.0
MAX_WATCH_ROWS = 6
MIN_WATCH_PER_SECTOR = 0

WEIGHTS = {
    "compression": 30.0,
    "volume": 25.0,
    "relativeStrength": 25.0,
    "alignment": 20.0,
}

TRAP_DISTRIBUTION = "FREE-FLOAT DISTRIBUTION"
TRAP_SELLOFF = "HEAVY-VOLUME SELL-OFF"
TRAP_PUMP = "PUMP / CHASE TRAP"

STATUS_WATCH = "WATCH"
STATUS_TRAP = "TRAP"


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------

def _v(bar: Any, key: str, alt: str | None = None) -> Any:
    if isinstance(bar, dict):
        value = bar.get(key)
        return bar.get(alt) if value is None and alt else value
    value = getattr(bar, key, None)
    if value is None and alt:
        return getattr(bar, alt, None)
    return value


def _day(value: Any) -> date | None:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    text = str(value or "").strip()
    for fmt, width in (("%Y-%m-%d", 10), ("%d%b%Y", 9), ("%d-%b-%Y", 11)):
        try:
            return datetime.strptime(text[:width], fmt).date()
        except ValueError:
            continue
    return None


def _mean(values: Sequence[float]) -> float:
    return sum(values) / len(values) if values else 0.0


def _median(values: Sequence[float]) -> float:
    ordered = sorted(values)
    if not ordered:
        return 0.0
    mid = len(ordered) // 2
    return ordered[mid] if len(ordered) % 2 else (ordered[mid - 1] + ordered[mid]) / 2


def _quantile(ordered: Sequence[float], q: float) -> float:
    """Linear-interpolated quantile on an already sorted sequence."""
    if not ordered:
        return 0.0
    if len(ordered) == 1:
        return ordered[0]
    pos = (len(ordered) - 1) * max(0.0, min(1.0, q))
    low = int(pos)
    high = min(low + 1, len(ordered) - 1)
    frac = pos - low
    return ordered[low] * (1.0 - frac) + ordered[high] * frac


def _clamp(value: float, low: float = 0.0, high: float = 1.0) -> float:
    return max(low, min(high, value))


def _pct_change(new: float | None, old: float | None) -> float | None:
    if new is None or old is None or old <= 0:
        return None
    return (new / old - 1.0) * 100.0


def _true_ranges(bars: Sequence[Any]) -> list[float]:
    out: list[float] = []
    for i in range(1, len(bars)):
        high = float(_v(bars[i], "high_price", "high") or 0.0)
        low = float(_v(bars[i], "low_price", "low") or 0.0)
        prev_close = float(_v(bars[i - 1], "close_price", "close") or 0.0)
        if high <= 0 or low <= 0 or prev_close <= 0:
            continue
        out.append(max(high - low, abs(high - prev_close), abs(low - prev_close)))
    return out


def _atr_pct(bars: Sequence[Any], window: int) -> float | None:
    ranges = _true_ranges(bars[-(window + 1):])
    if not ranges:
        return None
    close = float(_v(bars[-1], "close_price", "close") or 0.0)
    if close <= 0:
        return None
    return _mean(ranges[-window:]) / close * 100.0


class BenchmarkSeries:
    """Date -> level series with an as-of lookup (no lookahead)."""

    def __init__(self, data: Any = None):
        levels: dict[date, float] = {}
        if isinstance(data, BenchmarkSeries):
            levels = dict(data.levels)
        elif isinstance(data, dict):
            for key, value in data.items():
                day = _day(key)
                if day and value:
                    try:
                        levels[day] = float(value)
                    except (TypeError, ValueError):
                        continue
        elif data:
            for bar in data:
                day = _day(_v(bar, "trade_date", "date"))
                close = _v(bar, "close_price", "close")
                if day and close:
                    levels[day] = float(close)
        self.levels = levels
        self.dates = sorted(levels)
        self.closes = [levels[d] for d in self.dates]

    def __bool__(self) -> bool:
        return bool(self.dates)

    def close_on_or_before(self, day: date | None) -> float | None:
        if day is None or not self.dates:
            return None
        idx = bisect.bisect_right(self.dates, day) - 1
        return self.closes[idx] if idx >= 0 else None

    def return_pct(self, start: date | None, end: date | None) -> float | None:
        return _pct_change(self.close_on_or_before(end), self.close_on_or_before(start))


def build_market_proxy(bars_by_ticker: dict[str, list[Any]]) -> dict[date, float]:
    """Equal-weight average close of ordinary shares per session.

    This is the KSE-100 stand-in used when only the tape store is available.
    """
    buckets: dict[date, list[float]] = defaultdict(list)
    for ticker, bars in bars_by_ticker.items():
        if not is_ordinary_equity(ticker):
            continue
        for bar in bars:
            day = _day(_v(bar, "trade_date", "date"))
            close = _v(bar, "close_price", "close")
            if day and close and float(close) > 0:
                buckets[day].append(float(close))
    return {day: _mean(values) for day, values in buckets.items() if values}


# ---------------------------------------------------------------------------
# Coiling score components
# ---------------------------------------------------------------------------

def calc_compression(bars: Sequence[Any], window: int = COMPRESSION_WINDOW,
                     fast: int = ATR_FAST, base: int = ATR_BASE) -> dict:
    """Tight 20-session range plus ATR(14) contraction against ATR(60)."""
    out = {
        "range20Pct": None,
        "atr14Pct": None,
        "atr60Pct": None,
        "atrContractionRatio": None,
        "compressionScore": 0.0,
        "compressed": False,
    }
    if len(bars) < max(window, base):
        return out
    recent = bars[-window:]
    last_close = float(_v(bars[-1], "close_price", "close") or 0.0)
    highs = [float(_v(b, "high_price", "high") or 0.0) for b in recent]
    lows = [float(_v(b, "low_price", "low") or 0.0) for b in recent]
    if last_close <= 0 or not highs or not lows:
        return out
    range_pct = (max(highs) - min(lows)) / last_close * 100.0
    atr_fast = _atr_pct(bars, fast)
    atr_base = _atr_pct(bars, base)
    if atr_fast is None or atr_base is None or atr_base <= 0:
        return out
    contraction = atr_fast / atr_base
    # Full marks at <= 6% range / <= 0.65 contraction; zero at >= 18% / >= 1.05.
    range_score = 18.0 * _clamp((18.0 - range_pct) / (18.0 - 6.0))
    contraction_score = 12.0 * _clamp((1.05 - contraction) / (1.05 - 0.65))
    score = max(0.0, min(WEIGHTS["compression"], range_score + contraction_score))
    out.update({
        "range20Pct": round(range_pct, 2),
        "atr14Pct": round(atr_fast, 2),
        "atr60Pct": round(atr_base, 2),
        "atrContractionRatio": round(contraction, 2),
        "compressionScore": round(score, 1),
        "compressed": bool(range_pct <= MAX_TIGHT_RANGE_PCT and contraction <= 1.0),
    })
    return out


def calc_volume_coil(bars: Sequence[Any]) -> dict:
    """Volume dry-up followed by expansion in the last three sessions."""
    out = {
        "dryUpRatio": None,
        "postDryUpExpansionRatio": None,
        "recentVolumeRatio50": None,
        "lastVolumeRatio50": None,
        "volumeScore": 0.0,
        "dryUp": False,
        "expanding": False,
    }
    if len(bars) < VOLUME_BASE_WINDOW:
        return out
    volumes = [float(_v(b, "volume", "vol") or 0.0) for b in bars]
    base_avg = _mean(volumes[-VOLUME_BASE_WINDOW:])
    if base_avg <= 0:
        return out
    dry_slice = volumes[-DRY_WINDOW_START:-DRY_WINDOW_END]
    if len(dry_slice) < 2:
        return out
    dry_avg = _mean(dry_slice)
    recent_avg = _mean(volumes[-EXPANSION_WINDOW:])
    dry_ratio = dry_avg / base_avg
    expansion = recent_avg / dry_avg if dry_avg > 0 else None
    recent_ratio = recent_avg / base_avg
    last_ratio = volumes[-1] / base_avg
    dry_score = 15.0 * _clamp((0.75 - dry_ratio) / (0.75 - 0.30))
    expansion_score = 0.0 if expansion is None else 10.0 * _clamp((expansion - 1.0) / (2.0 - 1.0))
    score = max(0.0, min(WEIGHTS["volume"], dry_score + expansion_score))
    dry_up = dry_ratio <= 0.65
    expanding = bool(expansion is not None and expansion >= 1.2 and recent_ratio >= 0.5)
    out.update({
        "dryUpRatio": round(dry_ratio, 2),
        "postDryUpExpansionRatio": round(expansion, 2) if expansion is not None else None,
        "recentVolumeRatio50": round(recent_ratio, 2),
        "lastVolumeRatio50": round(last_ratio, 2),
        "volumeScore": round(score, 1),
        "dryUp": bool(dry_up),
        "expanding": expanding,
    })
    return out


def calc_rs(bars: Sequence[Any], benchmark: Any = None,
            window: int = 20) -> dict:
    """Relative strength against the KSE-100 proxy over 20 and 60 sessions."""
    out = {
        "rs20Pct": None,
        "rs60Pct": None,
        "rsScore": 0.0,
        "portfolioReturn20Pct": None,
        "benchmarkReturn20Pct": None,
        "relativeStrength": False,
    }
    if len(bars) < window + 1:
        return out
    end_day = _day(_v(bars[-1], "trade_date", "date"))
    start_day = _day(_v(bars[-(window + 1)], "trade_date", "date"))
    stock_ret20 = _pct_change(
        float(_v(bars[-1], "close_price", "close") or 0.0),
        float(_v(bars[-(window + 1)], "close_price", "close") or 0.0),
    )
    bench = benchmark if isinstance(benchmark, BenchmarkSeries) else BenchmarkSeries(benchmark)
    bench_ret20 = bench.return_pct(start_day, end_day) if bench else None
    rs20 = (stock_ret20 - bench_ret20) if stock_ret20 is not None and bench_ret20 is not None else None

    rs60 = None
    if len(bars) >= 61:
        stock_ret60 = _pct_change(
            float(_v(bars[-1], "close_price", "close") or 0.0),
            float(_v(bars[-61], "close_price", "close") or 0.0),
        )
        bench_ret60 = bench.return_pct(_day(_v(bars[-61], "trade_date", "date")), end_day) if bench else None
        if stock_ret60 is not None and bench_ret60 is not None:
            rs60 = stock_ret60 - bench_ret60

    score = 0.0
    if rs20 is not None:
        # Full marks at +8%, zero at -4%; blend in 60-session confirmation.
        score += 20.0 * _clamp((rs20 + 4.0) / 12.0)
        if rs60 is not None:
            score += 5.0 * _clamp((rs60 + 8.0) / 20.0)
        else:
            score += 5.0 * _clamp((rs20 + 4.0) / 12.0)
    out.update({
        "rs20Pct": round(rs20, 2) if rs20 is not None else None,
        "rs60Pct": round(rs60, 2) if rs60 is not None else None,
        "rsScore": round(max(0.0, min(WEIGHTS["relativeStrength"], score)), 1),
        "portfolioReturn20Pct": round(stock_ret20, 2) if stock_ret20 is not None else None,
        "benchmarkReturn20Pct": round(bench_ret20, 2) if bench_ret20 is not None else None,
        "relativeStrength": bool(rs20 is not None and rs20 > 0),
    })
    return out


def calc_alignment(catalyst: Any = None, seasonal: Any = None) -> dict:
    """Recent company news and/or an open seasonal buy window."""
    seasonal = seasonal or {}
    status = seasonal.get("status")
    aligned = status == "ACCUMULATION WINDOW ACTIVE"
    watch_season = status == "WATCH"
    catalyst_tag = None
    catalyst_date = None
    if isinstance(catalyst, dict):
        catalyst_tag = catalyst.get("catalyst")
        catalyst_date = catalyst.get("date")
    elif catalyst:
        catalyst_tag = str(catalyst)
    score = (10.0 if catalyst_tag else 0.0) + (10.0 if aligned else 4.0 if watch_season else 0.0)
    return {
        "alignmentScore": round(score, 1),
        "catalyst": catalyst_tag,
        "catalystDate": catalyst_date,
        "seasonalAligned": bool(aligned),
        "seasonalStatus": status,
        "seasonalCoverage": seasonal.get("coverage"),
        "seasonalMonth": seasonal.get("month"),
    }


def calc_traps(bars: Sequence[Any], free_float_shares: float | None = None,
               compression: dict | None = None,
               volume: dict | None = None) -> dict:
    """Separate distribution and pump/chase traps from the watch list."""
    out = {
        "trap": False,
        "trapType": None,
        "trapReasons": [],
        "distributionTrap": False,
        "pumpTrap": False,
        "floatTurnoverPct": None,
    }
    reasons: list[str] = []
    if len(bars) < 2:
        return out
    closes = [float(_v(b, "close_price", "close") or 0.0) for b in bars]
    last = closes[-1]
    prev = closes[-2]
    volumes = [float(_v(b, "volume", "vol") or 0.0) for b in bars]
    base_vol = _mean(volumes[-VOLUME_BASE_WINDOW:]) if len(volumes) >= VOLUME_BASE_WINDOW else _mean(volumes)
    last_ratio = volumes[-1] / base_vol if base_vol > 0 else 0.0
    ret1 = _pct_change(last, prev) or 0.0
    ret5 = _pct_change(last, closes[-6]) if len(closes) >= 6 else None
    ret20 = _pct_change(last, closes[-21]) if len(closes) >= 21 else None

    distribution = False
    float_turn = calc_float_turnover(volumes[-1], free_float_shares)
    if float_turn.get("distributionWarning"):
        distribution = True
        reasons.append(
            f"One session traded {float_turn['floatTurnoverPct']:.1f}% of the free float "
            f"(flag at {FREE_FLOAT_DISTRIBUTION_PCT:.0f}%+)."
        )
    day_high = float(_v(bars[-1], "high_price", "high") or last)
    day_low = float(_v(bars[-1], "low_price", "low") or last)
    close_location = (last - day_low) / (day_high - day_low) if day_high > day_low else 0.5
    if ret1 <= -2.5 and last_ratio >= 2.0 and close_location <= 0.45:
        distribution = True
        reasons.append(
            f"Sold off {ret1:.1f}% on {last_ratio:.1f}x average volume and closed in the lower "
            "half of the day's range."
        )

    pump = False
    recent_high = max(float(_v(b, "high_price", "high") or _v(b, "close_price", "close") or 0.0)
                      for b in bars[-60:])
    recent_low = min(float(_v(b, "low_price", "low") or _v(b, "close_price", "close") or 0.0)
                     for b in bars[-60:])
    range_pos = ((last - recent_low) / (recent_high - recent_low) * 100.0
                 if recent_high > recent_low else 100.0)
    if ret5 is not None and ret5 >= 12.0 and last_ratio >= 1.5:
        pump = True
        reasons.append(f"Up {ret5:.1f}% in 5 sessions on {last_ratio:.1f}x average volume - chase risk.")
    if ret20 is not None and ret20 >= 25.0 and last_ratio >= 1.5:
        pump = True
        reasons.append(f"Up {ret20:.1f}% in 20 sessions on expanding volume - already extended.")
    if ret1 >= 7.5 and last_ratio >= 2.5:
        pump = True
        reasons.append(f"Single-session spike {ret1:+.1f}% on {last_ratio:.1f}x average volume.")
    expansion_ratio = (volume or {}).get("postDryUpExpansionRatio") or 0.0
    if (ret20 is not None and ret20 >= 15.0 and range_pos >= 85.0
            and expansion_ratio >= 1.5):
        pump = True
        reasons.append(f"Up {ret20:.1f}% and pinned near the 60-session high ({range_pos:.0f}%).")

    out.update({
        "trap": bool(distribution or pump),
        "trapType": " / ".join([name for name, hit in
                                ((TRAP_DISTRIBUTION if float_turn.get("distributionWarning") else TRAP_SELLOFF,
                                  distribution), (TRAP_PUMP, pump)) if hit]) or None,
        "trapReasons": reasons,
        "distributionTrap": bool(distribution),
        "pumpTrap": bool(pump),
        "floatTurnoverPct": float_turn.get("floatTurnoverPct"),
    })
    return out


def score_coiling(bars: Sequence[Any], benchmark: Any = None,
                  free_float_shares: float | None = None,
                  catalyst: Any = None, seasonal: Any = None,
                  sector: str | None = None) -> dict:
    """Full early-coiling read for one ticker at the last bar in `bars`."""
    bars = list(bars)
    range_high = range_low = last_close = None
    if bars:
        last_close = float(_v(bars[-1], "close_price", "close") or 0.0)
        recent = bars[-COMPRESSION_WINDOW:]
        range_high = max(float(_v(b, "high_price", "high") or 0.0) for b in recent)
        range_low = min(float(_v(b, "low_price", "low") or 0.0) for b in recent)
    compression = calc_compression(bars)
    volume = calc_volume_coil(bars)
    rs = calc_rs(bars, benchmark)
    alignment = calc_alignment(catalyst, seasonal)

    # Liquidity gate over the last 20 sessions.
    avg_turnover = avg_volume = 0.0
    if bars:
        recent = bars[-20:]
        turnovers = [float(_v(b, "close_price", "close") or 0.0) * float(_v(b, "volume", "vol") or 0.0)
                     for b in recent]
        volumes = [float(_v(b, "volume", "vol") or 0.0) for b in recent]
        avg_turnover = _mean(turnovers)
        avg_volume = _mean(volumes)
    last_volume = float(_v(bars[-1], "volume", "vol") or 0.0) if bars else 0.0
    last_day = _day(_v(bars[-1], "trade_date", "date")) if bars else None
    liquid = bool(
        len(bars) >= MIN_HISTORY_BARS
        and last_close is not None and last_close >= MIN_PRICE_PKR
        and last_volume > 0
        and avg_turnover >= MIN_AVG_TURNOVER_PKR
        and avg_volume >= MIN_AVG_VOLUME
    )
    traps = calc_traps(bars, free_float_shares, compression, volume)
    score = (compression["compressionScore"] + volume["volumeScore"]
             + rs["rsScore"] + alignment["alignmentScore"])
    score = round(max(0.0, min(100.0, score)), 1)
    watch_eligible = bool(
        liquid and not traps["trap"]
        and compression["compressed"] and volume["dryUp"] and volume["expanding"]
        and score >= WATCH_SCORE_FLOOR
    )

    triggers: list[str] = []
    if compression["compressed"]:
        triggers.append(
            f"20-session range {compression['range20Pct']:.1f}%, ATR {compression['atrContractionRatio']:.2f}x base"
        )
    if volume["dryUp"] and volume["expanding"]:
        triggers.append(
            f"Volume dried to {volume['dryUpRatio'] * 100:.0f}% of normal, then expanded "
            f"{volume['postDryUpExpansionRatio']:.2f}x"
        )
    if rs["rs20Pct"] is not None:
        triggers.append(f"20-session relative strength {rs['rs20Pct']:+.1f}% vs KSE-100 proxy")
    if alignment["catalyst"]:
        triggers.append(f"Recent filing: {alignment['catalyst']}")
    if alignment["seasonalAligned"]:
        triggers.append(f"Seasonal buy window open ({alignment['seasonalMonth'] or 'current month'})")

    return {
        "ticker": None,
        "sector": sector,
        "sessionDate": last_day.isoformat() if last_day else None,
        "close": round(last_close, 2) if last_close is not None else None,
        "score": score,
        "status": STATUS_TRAP if traps["trap"] else STATUS_WATCH if watch_eligible else "BELOW THRESHOLD",
        "watchEligible": watch_eligible,
        "unconfirmed": True,
        "triggers": triggers,
        "rangeHigh": round(range_high, 2) if range_high is not None else None,
        "rangeLow": round(range_low, 2) if range_low is not None else None,
        "breakoutLevel": round(range_high, 2) if range_high is not None else None,
        "riskLevel": round(range_low, 2) if range_low is not None else None,
        "liquidity": {
            "liquid": liquid,
            "avgTurnover20Pkr": round(avg_turnover, 0),
            "avgVolume20": round(avg_volume, 0),
            "lastVolume": int(last_volume),
            "lastClose": round(last_close, 2) if last_close is not None else None,
        },
        "compression": compression,
        "volume": volume,
        "relativeStrength": rs,
        "alignment": alignment,
        "trap": traps,
        "components": {
            "compression": compression["compressionScore"],
            "volume": volume["volumeScore"],
            "relativeStrength": rs["rsScore"],
            "alignment": alignment["alignmentScore"],
        },
    }


# ---------------------------------------------------------------------------
# Payload assembly
# ---------------------------------------------------------------------------

def _methodology() -> dict:
    return {
        "title": "Early Coiling Watch (Choppy Regime)",
        "disclaimer": "Watch list only. A coiling name is not a buy call and never enters Top Buy Setups until the desk's full framework confirms it.",
        "scoreFloor": WATCH_SCORE_FLOOR,
        "weights": WEIGHTS,
        "liquidityGate": {
            "minPricePkr": MIN_PRICE_PKR,
            "minAvgTurnover20Pkr": MIN_AVG_TURNOVER_PKR,
            "minAvgVolume20": MIN_AVG_VOLUME,
            "minHistoryBars": MIN_HISTORY_BARS,
        },
        "compression": {
            "windowSessions": COMPRESSION_WINDOW,
            "tightRangePct": MAX_TIGHT_RANGE_PCT,
            "atrFast": ATR_FAST,
            "atrBase": ATR_BASE,
        },
        "volume": {
            "dryWindow": [DRY_WINDOW_END, DRY_WINDOW_START],
            "expansionWindow": EXPANSION_WINDOW,
            "baseWindow": VOLUME_BASE_WINDOW,
        },
        "relativeStrength": {
            "windowSessions": 20,
            "benchmark": "KSE-100 proxy (equal-weight average close of ordinary shares)",
        },
        "alignment": {"catalystWindowDays": CATALYST_WINDOW_DAYS},
        "trapFilters": [
            f"One session >= {FREE_FLOAT_DISTRIBUTION_PCT:.0f}% of free float",
            "Heavy-volume sell-off closing in the lower half of the day's range",
            "Pump / chase: 5-session gain >= 12% or 20-session gain >= 25% on expanding volume",
            "Single-session spike >= 7.5% on >= 2.5x average volume",
        ],
    }


def build_coiling_watch(bars_by_ticker: dict[str, list[Any]],
                        benchmark: Any = None,
                        session_date: date | str | None = None,
                        season: dict | None = None,
                        sector_season: dict | None = None,
                        catalysts: dict | None = None,
                        free_float_by_ticker: dict | None = None,
                        sector_map: dict | None = None,
                        limit: int = MAX_WATCH_ROWS,
                        trap_limit: int = 5,
                        regime: str | None = None) -> dict:
    """Score the tape and separate watch candidates from trap flags."""
    season = season or {}
    sector_season = sector_season or {}
    catalysts = catalysts or {}
    free_float_by_ticker = free_float_by_ticker or {}
    sector_map = sector_map or DEFAULT_SECTOR_MAP
    target_day = _day(session_date)
    if isinstance(benchmark, BenchmarkSeries):
        benchmark_series = benchmark
    elif benchmark is not None:
        benchmark_series = BenchmarkSeries(benchmark)
    else:
        benchmark_series = BenchmarkSeries(build_market_proxy(bars_by_ticker))

    watch: list[dict] = []
    traps: list[dict] = []
    scanned = liquid_count = trap_count = 0
    for ticker, bars in bars_by_ticker.items():
        if not is_ordinary_equity(ticker) or not bars:
            continue
        bars = sorted(bars, key=lambda b: _day(_v(b, "trade_date", "date")) or date.min)
        last_day = _day(_v(bars[-1], "trade_date", "date"))
        if target_day and last_day != target_day:
            continue
        scanned += 1
        events = catalysts.get(ticker) or []
        catalyst = events[0] if events else None
        sector = sector_map.get(ticker, "Miscellaneous")
        seasonal = season.get(ticker) or sector_season.get(sector) or {}
        scored = score_coiling(
            bars,
            benchmark=benchmark_series,
            free_float_shares=(free_float_by_ticker.get(ticker) or {}).get("freeFloatShares")
            if isinstance(free_float_by_ticker.get(ticker), dict) else free_float_by_ticker.get(ticker),
            catalyst=catalyst,
            seasonal=seasonal,
            sector=sector,
        )
        scored["ticker"] = ticker
        if scored["liquidity"]["liquid"]:
            liquid_count += 1
        if scored["trap"]["trap"]:
            trap_count += 1
            if scored["liquidity"]["liquid"] and len(traps) < 50:
                traps.append({
                    "ticker": ticker,
                    "sector": sector,
                    "close": scored["close"],
                    "trapType": scored["trap"]["trapType"],
                    "distributionTrap": scored["trap"]["distributionTrap"],
                    "pumpTrap": scored["trap"]["pumpTrap"],
                    "floatTurnoverPct": scored["trap"]["floatTurnoverPct"],
                    "trapReasons": scored["trap"]["trapReasons"],
                    "score": scored["score"],
                    "volume": scored["volume"],
                    "relativeStrength": scored["relativeStrength"],
                })
        elif scored["watchEligible"]:
            watch.append(scored)

    watch.sort(key=lambda row: (-row["score"], -(row["relativeStrength"].get("rs20Pct") or -99.0),
                                row["ticker"]))
    # Keep the board diversified across sectors, two names per sector at most.
    picked: list[dict] = []
    sectors: dict[str, int] = {}
    for row in watch:
        sector = row.get("sector") or "—"
        if sectors.get(sector, 0) >= 2:
            continue
        picked.append(row)
        sectors[sector] = sectors.get(sector, 0) + 1
        if len(picked) >= limit:
            break
    picked_tickers = {row["ticker"] for row in picked}
    # A ticker shown on the watch board is not repeated as a trap flag.
    traps = [row for row in traps if row["ticker"] not in picked_tickers]
    traps.sort(key=lambda row: (0 if row["distributionTrap"] else 1, -float(row.get("floatTurnoverPct") or 0.0),
                                -row["score"], row["ticker"]))

    session_day = target_day
    if session_day is None:
        days = [_day(_v(bars[-1], "trade_date", "date"))
                for bars in bars_by_ticker.values() if bars]
        days = [d for d in days if d]
        session_day = max(days) if days else None

    return {
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "sessionDate": session_day.isoformat() if session_day else None,
        "title": "Early Coiling Watch (Choppy Regime)",
        "regime": regime,
        "methodology": _methodology(),
        "summary": {
            "scanned": scanned,
            "liquid": liquid_count,
            "watchCount": len(picked),
            "candidatesQualifying": len(watch),
            "trapFlagCount": len(traps),
            "excludedIlliquid": scanned - liquid_count,
            "excludedTrap": trap_count,
        },
        "watch": picked[:limit],
        "trapFlags": traps[:trap_limit],
    }


# ---------------------------------------------------------------------------
# Live store adapter
# ---------------------------------------------------------------------------

def _bar_from_row(ticker: str, day: date, open_p, high_p, low_p, close_p, volume) -> SimpleNamespace | None:
    try:
        close = float(close_p or 0.0)
        if close <= 0:
            return None
        return SimpleNamespace(
            ticker=ticker,
            trade_date=day,
            open_price=float(open_p or close),
            high_price=float(high_p or close),
            low_price=float(low_p or close),
            close_price=close,
            volume=int(float(volume or 0.0)),
        )
    except (TypeError, ValueError):
        return None


def load_merged_bars(tape_db: Path, history_db: Path | None,
                     session_date: date | None = None) -> dict[str, list[Any]]:
    """Merge the daily tape store with the longer WAL history; tape wins."""
    merged: dict[str, dict[date, SimpleNamespace]] = defaultdict(dict)
    if history_db and Path(history_db).is_file():
        try:
            conn = sqlite3.connect(f"file:{Path(history_db)}?mode=ro", uri=True, timeout=30)
            try:
                rows = conn.execute(
                    "SELECT ticker, date, open, high, low, close, volume FROM daily_eod"
                ).fetchall()
            finally:
                conn.close()
            for ticker, stamp, open_p, high_p, low_p, close_p, volume in rows:
                symbol = str(ticker or "").strip().upper()
                day = _day(stamp)
                if not symbol or not day or (session_date and day > session_date):
                    continue
                bar = _bar_from_row(symbol, day, open_p, high_p, low_p, close_p, volume)
                if bar:
                    merged[symbol][day] = bar
        except sqlite3.Error:
            pass
    if Path(tape_db).is_file():
        conn = sqlite3.connect(f"file:{Path(tape_db)}?mode=ro", uri=True, timeout=30)
        try:
            rows = conn.execute(
                "SELECT ticker, trade_date, open_price, high_price, low_price, close_price, volume "
                "FROM psx_daily_eod"
            ).fetchall()
        except sqlite3.Error:
            rows = []
        finally:
            conn.close()
        for ticker, stamp, open_p, high_p, low_p, close_p, volume in rows:
            symbol = str(ticker or "").strip().upper()
            day = _day(stamp)
            if not symbol or not day or (session_date and day > session_date):
                continue
            bar = _bar_from_row(symbol, day, open_p, high_p, low_p, close_p, volume)
            if bar:
                merged[symbol][day] = bar
    return {ticker: [by_day[d] for d in sorted(by_day)] for ticker, by_day in merged.items() if by_day}


def _load_free_floats(tape_db: Path) -> dict[str, float]:
    out: dict[str, float] = {}
    if not Path(tape_db).is_file():
        return out
    try:
        conn = sqlite3.connect(f"file:{Path(tape_db)}?mode=ro", uri=True, timeout=30)
        try:
            rows = conn.execute(
                "SELECT ticker, free_float_shares FROM company_fundamentals "
                "WHERE free_float_shares IS NOT NULL AND free_float_shares > 0"
            ).fetchall()
        finally:
            conn.close()
        for ticker, shares in rows:
            if ticker:
                out[str(ticker).strip().upper()] = float(shares)
    except (sqlite3.Error, TypeError, ValueError):
        return {}
    return out


def _load_catalysts(tape_db: Path, session_date: date, window_days: int = CATALYST_WINDOW_DAYS) -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = defaultdict(list)
    if not Path(tape_db).is_file():
        return {}
    try:
        conn = sqlite3.connect(f"file:{Path(tape_db)}?mode=ro", uri=True, timeout=30)
        try:
            rows = conn.execute(
                "SELECT ticker, trade_date, headline, disclosure_type FROM psx_disclosures "
                "WHERE disclosure_type LIKE 'PUCARS%' OR disclosure_type LIKE 'BOARD MEETING%' "
                "ORDER BY trade_date DESC"
            ).fetchall()
        except sqlite3.Error:
            rows = []
        finally:
            conn.close()
    except sqlite3.Error:
        return {}
    for ticker, stamp, headline, kind in rows:
        day = _day(stamp)
        if not ticker or not day or (session_date - day).days > window_days or (session_date - day).days < 0:
            continue
        tag = calc_catalyst(headline)
        if not tag["catalyst"]:
            continue
        out[str(ticker).strip().upper()].append({
            "catalyst": tag["catalyst"],
            "headline": headline or "",
            "date": day.isoformat(),
            "source": kind,
        })
    return {ticker: rows for ticker, rows in out.items()}


def _read_regime(alpha_path: Path | None) -> str | None:
    if not alpha_path or not alpha_path.is_file():
        return None
    try:
        payload = json.loads(alpha_path.read_text(encoding="utf-8"))
        return (payload.get("marketRegime") or {}).get("regime")
    except (OSError, ValueError):
        return None


def write_watch_file(tape_db: Path, history_db: Path | None, out_path: Path,
                     seasonality_path: Path | None = None,
                     session_date: date | str | None = None,
                     alpha_path: Path | None = None, limit: int = MAX_WATCH_ROWS) -> dict:
    """Build and write `coiling_watch.json` from the live stores."""
    target_day = _day(session_date)
    if target_day is None:
        # Use the newest tape session.
        if Path(tape_db).is_file():
            conn = sqlite3.connect(f"file:{Path(tape_db)}?mode=ro", uri=True, timeout=30)
            try:
                rows = conn.execute("SELECT DISTINCT trade_date FROM psx_daily_eod").fetchall()
            finally:
                conn.close()
            days = [d for d in (_day(row[0]) for row in rows) if d]
            target_day = max(days) if days else None
    bars_by_ticker = load_merged_bars(tape_db, history_db, target_day)
    season: dict = {}
    sector_season: dict = {}
    if seasonality_path:
        season, _month, sector_season = load_seasonality(Path(seasonality_path))
    payload = build_coiling_watch(
        bars_by_ticker,
        session_date=target_day,
        season=season,
        sector_season=sector_season,
        catalysts=_load_catalysts(tape_db, target_day) if target_day else {},
        free_float_by_ticker=_load_free_floats(tape_db),
        limit=limit,
        regime=_read_regime(alpha_path or out_path.with_name("daily_alpha_brief.json")),
    )
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return payload


def main(argv: Iterable[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build the early coiling watch artifact")
    parser.add_argument("--tape-db", default=str(PROJECT_ROOT / "data" / "portfolio.db"))
    parser.add_argument("--history-db", default=str(BACKEND_DIR / "psx_history.db"))
    parser.add_argument("--out", default=str(PROJECT_ROOT / "frontend" / "public" / "data" / "coiling_watch.json"))
    parser.add_argument("--seasonality", default=str(PROJECT_ROOT / "frontend" / "public" / "data" / "seasonality_matrix.json"))
    parser.add_argument("--alpha", default=str(PROJECT_ROOT / "frontend" / "public" / "data" / "daily_alpha_brief.json"))
    parser.add_argument("--session", default=None)
    parser.add_argument("--limit", type=int, default=MAX_WATCH_ROWS)
    args = parser.parse_args(list(argv) if argv is not None else None)
    payload = write_watch_file(
        Path(args.tape_db), Path(args.history_db), Path(args.out),
        seasonality_path=Path(args.seasonality) if args.seasonality else None,
        session_date=args.session, alpha_path=Path(args.alpha) if args.alpha else None,
        limit=args.limit,
    )
    summary = payload["summary"]
    print(f"session      : {payload['sessionDate']}  regime: {payload.get('regime')}")
    print(f"scanned      : {summary['scanned']}  liquid: {summary['liquid']}  "
          f"watch: {summary['watchCount']}  traps: {summary['trapFlagCount']}")
    for row in payload["watch"]:
        print(f"  WATCH {row['ticker']:<8} score {row['score']:>5.1f}  close {row['close']}")
    for row in payload["trapFlags"]:
        print(f"  TRAP  {row['ticker']:<8} {row['trapType']}")
    print(f"written      : {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
