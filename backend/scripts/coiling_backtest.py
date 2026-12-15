#!/usr/bin/env python3
"""coiling_backtest.py - validate the early-coiling screen back to 2010.

The backtest replays the tape-only part of the coiling score (compression +
volume dry-up/expansion + relative strength) over every stored ordinary-share
session from `--start-year` (default 2010) and records forward returns at 21 and
63 sessions. It writes a compact JSON report for the desk.

Run:
    python backend/scripts/coiling_backtest.py --db backend/psx_history.db \
        --out frontend/public/data/coiling_backtest.json --start-year 2010
"""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from collections import defaultdict
from datetime import date, datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Iterable, Sequence

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BACKEND_DIR.parent
SCRIPTS_DIR = BACKEND_DIR / "scripts"
for _path in (str(SCRIPTS_DIR), str(BACKEND_DIR)):
    if _path not in sys.path:
        sys.path.insert(0, _path)

from coiling_watch import (  # noqa: E402
    MIN_HISTORY_BARS,
    STATUS_WATCH,
    WATCH_SCORE_FLOOR,
    BenchmarkSeries,
    _day,
    _mean,
    _median,
    _quantile,
    build_market_proxy,
    score_coiling,
)
from quant_modules import is_ordinary_equity  # noqa: E402

HORIZONS = (21, 63)


def load_bars(db_path: Path, start_year: int = 2010) -> dict[str, list[Any]]:
    """Load validated ordinary-share bars from the research store."""
    grouped: dict[str, dict[date, SimpleNamespace]] = defaultdict(dict)
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=60)
    try:
        rows = conn.execute(
            "SELECT ticker, date, open, high, low, close, volume FROM daily_eod"
        ).fetchall()
    finally:
        conn.close()
    first_day = date(start_year, 1, 1)
    for ticker, stamp, open_p, high_p, low_p, close_p, volume in rows:
        symbol = str(ticker or "").strip().upper()
        if not is_ordinary_equity(symbol):
            continue
        day = _day(stamp)
        if not day or day < first_day:
            continue
        try:
            close = float(close_p or 0.0)
            if close <= 0:
                continue
            high = float(high_p or close)
            low = float(low_p or close)
            if high < low:
                continue
            bar = SimpleNamespace(
                ticker=symbol,
                trade_date=day,
                open_price=float(open_p or close),
                high_price=high,
                low_price=low,
                close_price=close,
                volume=int(float(volume or 0.0)),
            )
        except (TypeError, ValueError):
            continue
        grouped[symbol][day] = bar
    return {ticker: [by_day[d] for d in sorted(by_day)] for ticker, by_day in grouped.items() if by_day}


def _forward_return(bars: Sequence[Any], index: int, horizon: int) -> float | None:
    if index + horizon >= len(bars):
        return None
    start = float(bars[index].close_price)
    end = float(bars[index + horizon].close_price)
    if start <= 0 or end <= 0:
        return None
    return (end / start - 1.0) * 100.0


def _stats(values: Sequence[float]) -> dict:
    if not values:
        return {"samples": 0, "winRatePct": None, "avgReturnPct": None,
                "medianReturnPct": None, "p25Pct": None, "p75Pct": None,
                "worstPct": None, "bestPct": None}
    ordered = sorted(values)
    wins = sum(1 for value in ordered if value > 0)
    return {
        "samples": len(ordered),
        "winRatePct": round(wins / len(ordered) * 100.0, 2),
        "avgReturnPct": round(_mean(ordered), 2),
        "medianReturnPct": round(_median(ordered), 2),
        "p25Pct": round(_quantile(ordered, 0.25), 2),
        "p75Pct": round(_quantile(ordered, 0.75), 2),
        "worstPct": round(ordered[0], 2),
        "bestPct": round(ordered[-1], 2),
    }


def _signal_stats(stock: list[float], excess: list[float]) -> dict:
    out = _stats(stock)
    if excess:
        out["avgExcessVsBenchmarkPct"] = round(_mean(excess), 2)
        out["medianExcessVsBenchmarkPct"] = round(_median(excess), 2)
        out["excessWinRatePct"] = round(
            sum(1 for value in excess if value > 0) / len(excess) * 100.0, 2
        )
    else:
        out["avgExcessVsBenchmarkPct"] = None
        out["medianExcessVsBenchmarkPct"] = None
        out["excessWinRatePct"] = None
    return out


def backtest_coiling(db_path: Path, start_year: int = 2010,
                     horizons: Sequence[int] = HORIZONS,
                     score_floor: float = WATCH_SCORE_FLOOR) -> dict:
    """Replay the coiling rule day by day and summarise forward outcomes."""
    bars_by_ticker = load_bars(db_path, start_year=start_year)
    if not bars_by_ticker:
        raise SystemExit(f"no bars found in {db_path} from {start_year}")
    benchmark = BenchmarkSeries(build_market_proxy(bars_by_ticker))

    horizons = tuple(int(h) for h in horizons)
    signal_stock = {h: [] for h in horizons}
    signal_excess = {h: [] for h in horizons}
    base_stock = {h: [] for h in horizons}
    base_excess = {h: [] for h in horizons}
    by_year: dict[int, dict] = {}
    signal_tickers: set[str] = set()
    first_signal: date | None = None
    last_signal: date | None = None
    scanned_days = 0
    liquid_days = 0

    for ticker, bars in bars_by_ticker.items():
        n = len(bars)
        closes = [float(b.close_price) for b in bars]
        highs = [float(b.high_price) for b in bars]
        lows = [float(b.low_price) for b in bars]
        volumes = [float(b.volume or 0.0) for b in bars]
        days = [b.trade_date for b in bars]
        turnovers = [closes[j] * volumes[j] for j in range(n)]
        # Prefix sums make the 20-session liquidity gate O(1) per day.
        pref_turn = [0.0]
        pref_vol = [0.0]
        for j in range(n):
            pref_turn.append(pref_turn[-1] + turnovers[j])
            pref_vol.append(pref_vol[-1] + volumes[j])
        for i in range(MIN_HISTORY_BARS - 1, n):
            scanned_days += 1
            if closes[i] < 12.0 or volumes[i] <= 0:
                continue
            avg_turnover = (pref_turn[i + 1] - pref_turn[i - 19]) / 20.0
            avg_volume = (pref_vol[i + 1] - pref_vol[i - 19]) / 20.0
            if avg_turnover < 15_000_000.0 or avg_volume < 20_000:
                continue
            liquid_days += 1
            entry_day = days[i]
            year = entry_day.year
            bucket = by_year.setdefault(year, {
                "year": year, "signals": 0, "liquidDays": 0,
                "_stock": {h: [] for h in horizons},
                "_excess": {h: [] for h in horizons},
            })
            bucket["liquidDays"] += 1

            # Baseline: every liquid day gets forward returns.
            forward: list[tuple[int, float, float | None]] = []
            for h in horizons:
                stock_fwd = _forward_return(bars, i, h)
                if stock_fwd is None:
                    continue
                exit_day = days[i + h]
                bench_fwd = benchmark.return_pct(entry_day, exit_day)
                excess_fwd = stock_fwd - bench_fwd if bench_fwd is not None else None
                base_stock[h].append(stock_fwd)
                if excess_fwd is not None:
                    base_excess[h].append(excess_fwd)
                forward.append((h, stock_fwd, excess_fwd))

            # Cheap pre-filter: a wide 20-session range can never be compressed.
            high20 = max(highs[i - 19:i + 1])
            low20 = min(lows[i - 19:i + 1])
            range20_pct = (high20 - low20) / closes[i] * 100.0
            if range20_pct > 15.0:
                continue
            # 61 bars cover compression, volume base, ATR base and RS-60.
            window = bars[max(0, i - 60):i + 1]
            scored = score_coiling(
                window,
                benchmark=benchmark,
                free_float_shares=None,
                catalyst=None,
                seasonal=None,
                sector=None,
            )
            is_watch = bool(scored["watchEligible"] and scored["score"] >= score_floor)
            if not is_watch:
                continue
            signal_tickers.add(ticker)
            first_signal = entry_day if first_signal is None or entry_day < first_signal else first_signal
            last_signal = entry_day if last_signal is None or entry_day > last_signal else last_signal
            bucket["signals"] += 1
            for h, stock_fwd, excess_fwd in forward:
                signal_stock[h].append(stock_fwd)
                bucket["_stock"][h].append(stock_fwd)
                if excess_fwd is not None:
                    signal_excess[h].append(excess_fwd)
                    bucket["_excess"][h].append(excess_fwd)

    all_dates = [bars[0].trade_date for bars in bars_by_ticker.values() if bars] + \
                [bars[-1].trade_date for bars in bars_by_ticker.values() if bars]
    session_from = min(all_dates).isoformat() if all_dates else None
    session_to = max(all_dates).isoformat() if all_dates else None

    yearly: list[dict] = []
    for year in sorted(by_year):
        bucket = by_year[year]
        row = {"year": year, "signals": bucket["signals"], "liquidDays": bucket["liquidDays"]}
        for h in horizons:
            stock_stats = _stats(bucket["_stock"][h])
            excess_stats = _stats(bucket["_excess"][h])
            row[f"forward{h}"] = {
                "samples": stock_stats["samples"],
                "winRatePct": stock_stats["winRatePct"],
                "avgReturnPct": stock_stats["avgReturnPct"],
                "avgExcessVsBenchmarkPct": (excess_stats["avgReturnPct"]
                                            if excess_stats["samples"] else None),
            }
        yearly.append(row)

    baseline = {}
    for h in horizons:
        baseline[f"forward{h}"] = _signal_stats(base_stock[h], base_excess[h])
    signals_summary = {}
    for h in horizons:
        signals_summary[f"forward{h}"] = _signal_stats(signal_stock[h], signal_excess[h])
    # signal_stock[h] can differ in sample count at the tail; use the first horizon count.
    head_count = len(signal_stock[horizons[0]]) if horizons else 0

    payload = {
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "title": "Early Coiling Watch - historical validation",
        "sessionRange": {
            "from": session_from,
            "to": session_to,
            "tickers": len(bars_by_ticker),
            "signalFrom": first_signal.isoformat() if first_signal else None,
            "signalTo": last_signal.isoformat() if last_signal else None,
            "scannedTickerDays": scanned_days,
            "liquidTickerDays": liquid_days,
        },
        "parameters": {
            "startYear": start_year,
            "scoreFloor": score_floor,
            "horizonsSessions": list(horizons),
            "compressionWindow": 20,
            "minHistoryBars": MIN_HISTORY_BARS,
            "liquidityGate": {
                "minPricePkr": 12.0,
                "minAvgTurnover20Pkr": 15_000_000.0,
                "minAvgVolume20": 20_000,
            },
            "tapeOnly": True,
            "relativeStrengthBenchmark": "KSE-100 proxy (equal-weight average close of ordinary shares)",
        },
        "overall": {
            "signals": head_count,
            "signalTickers": len(signal_tickers),
            "liquidTickerDays": liquid_days,
            **signals_summary,
        },
        "baselineAllLiquidDays": {
            "liquidTickerDays": liquid_days,
            **baseline,
        },
        "byYear": yearly,
        "caveats": [
            "Survivorship bias: the universe is today's core active-ticker list. Delisted, merged and suspended names from 2010 onward are absent, so results lean optimistic.",
            "Liquidity bias: the screen applies historical PKR turnover and volume gates, but historical free-float share counts are unavailable. The 15% single-day free-float distribution filter is live-only; the backtest uses price/volume pump and heavy-volume sell-off traps.",
            "Relative strength uses an equal-weight average close of ordinary shares as a KSE-100 proxy, because the free store has no KSE-100 daily history.",
            "PUCARS catalyst and seasonality alignment are not replayed, because the disclosure and seasonality files are current snapshots only. The backtest is tape-only; live scores can add up to 20 alignment points.",
            "Signals can overlap across nearby sessions and names. Forward returns use daily closes with no transaction costs, slippage, taxes or capacity limits.",
            "Source bars are Yahoo Finance .KA daily history fetched from 2010 onward. Some tickers start later, have gaps or missing sessions, and corporate-action handling depends on the vendor series.",
        ],
        "disclaimer": "Past behaviour does not guarantee future returns. The coiling list is a watch list, not a buy call.",
    }
    return payload


def main(argv: Iterable[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Backtest the early-coiling screen")
    parser.add_argument("--db", default=str(BACKEND_DIR / "psx_history.db"))
    parser.add_argument("--out", default=str(PROJECT_ROOT / "frontend" / "public" / "data" / "coiling_backtest.json"))
    parser.add_argument("--start-year", type=int, default=2010)
    parser.add_argument("--horizons", type=int, nargs="+", default=list(HORIZONS))
    args = parser.parse_args(list(argv) if argv is not None else None)

    payload = backtest_coiling(Path(args.db), start_year=args.start_year,
                               horizons=args.horizons)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    overall = payload["overall"]
    print(f"range        : {payload['sessionRange']['from']} -> {payload['sessionRange']['to']}")
    print(f"universe     : {payload['sessionRange']['tickers']} tickers, "
          f"{payload['sessionRange']['liquidTickerDays']} liquid ticker-days")
    print(f"signals      : {overall['signals']} across {overall['signalTickers']} tickers")
    for h in args.horizons:
        stats = overall[f"forward{h}"]
        print(f"forward {h:>2}d  : samples {stats['samples']}  win {stats['winRatePct']}%  "
              f"avg {stats['avgReturnPct']}%  median {stats['medianReturnPct']}%  "
              f"excess {stats['avgExcessVsBenchmarkPct']}%")
    print(f"written      : {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
