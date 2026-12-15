"""Tests for the early-coiling watch screen and its historical replay."""
from __future__ import annotations

import sqlite3
import sys
from datetime import date, timedelta
from pathlib import Path
from types import SimpleNamespace

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND / "scripts"))

from coiling_backtest import backtest_coiling  # noqa: E402
from coiling_watch import (  # noqa: E402
    STATUS_TRAP,
    STATUS_WATCH,
    build_coiling_watch,
    calc_compression,
    calc_rs,
    calc_traps,
    calc_volume_coil,
    score_coiling,
)

START = date(2024, 1, 1)


def bar(day: date, close: float, volume: int, high: float | None = None,
        low: float | None = None) -> SimpleNamespace:
    high = close * 1.006 if high is None else high
    low = close * 0.994 if low is None else low
    return SimpleNamespace(
        ticker="AAA", trade_date=day, open_price=close, high_price=high,
        low_price=low, close_price=close, volume=volume,
    )


def coil_tape(sessions: int = 60, future: int = 0, last_close: float = 100.4) -> list[SimpleNamespace]:
    """Quiet tape, a 7-session volume dry-up, then a 3-session expansion."""
    bars: list[SimpleNamespace] = []
    for i in range(sessions):
        day = START + timedelta(days=i)
        if i < sessions - 20:
            bars.append(bar(day, 100.0, 200_000, high=102.5, low=97.5))
        else:
            close = 100.0 + min(0.4, (i - (sessions - 20)) * 0.02)
            if i == sessions - 1:
                close = last_close
            bars.append(bar(day, round(close, 2), 200_000, high=100.7, low=99.3))
    for i in range(sessions - 10, sessions - 3):
        bars[i] = bar(bars[i].trade_date, bars[i].close_price, 50_000, high=100.7, low=99.3)
    for i in range(sessions - 3, sessions):
        bars[i] = bar(bars[i].trade_date, bars[i].close_price, 500_000, high=100.7, low=99.3)
    price = last_close
    for j in range(future):
        price *= 1.012
        bars.append(bar(START + timedelta(days=sessions + j), round(price, 2), 300_000))
    return bars


def test_components_detect_compression_dryup_expansion_and_strength():
    bars = coil_tape()
    compression = calc_compression(bars)
    volume = calc_volume_coil(bars)
    assert compression["compressed"] is True
    assert compression["range20Pct"] <= 15.0
    assert compression["compressionScore"] > 15.0
    assert volume["dryUp"] is True and volume["expanding"] is True
    assert volume["postDryUpExpansionRatio"] >= 2.0
    assert volume["volumeScore"] > 15.0

    benchmark = {START + timedelta(days=i): 100.0 + i * 0.005 for i in range(60)}
    rs = calc_rs(bars, benchmark)
    assert rs["rs20Pct"] is not None and rs["rs20Pct"] > 0
    assert rs["rsScore"] > 0


def test_coiling_watch_requires_liquidity_and_marks_unconfirmed():
    bars = coil_tape()
    good = score_coiling(bars, benchmark={START + timedelta(days=i): 100.0 + i * 0.005 for i in range(60)})
    assert good["liquidity"]["liquid"] is True
    assert good["watchEligible"] is True
    assert good["status"] == STATUS_WATCH and good["unconfirmed"] is True

    thin_bars = [bar(b.trade_date, b.close_price, 1_000, high=b.high_price, low=b.low_price)
                 for b in bars]
    thin = score_coiling(thin_bars)
    assert thin["liquidity"]["liquid"] is False
    assert thin["watchEligible"] is False


def test_heavy_free_float_distribution_is_a_trap_not_a_watch_name():
    bars = coil_tape()
    # Last session volume 500k is 20% of a 2.5M free float, above the 15% flag.
    trap = score_coiling(bars, free_float_shares=2_500_000)
    assert trap["trap"]["trap"] is True
    assert trap["trap"]["distributionTrap"] is True
    assert trap["watchEligible"] is False
    assert trap["status"] == STATUS_TRAP


def test_pump_extension_is_flagged_and_excluded():
    bars = coil_tape()
    # Make the last five sessions run +15% while volume is still elevated.
    for offset, lift in enumerate((0.03, 0.06, 0.09, 0.12, 0.15)):
        idx = len(bars) - 5 + offset
        bars[idx] = bar(bars[idx].trade_date, round(bars[idx].close_price * (1 + lift), 2),
                        500_000, high=round(bars[idx].close_price * (1 + lift) * 1.005, 2),
                        low=round(bars[idx].close_price * (1 + lift) * 0.98, 2))
    trap = calc_traps(bars)
    assert trap["pumpTrap"] is True
    scored = score_coiling(bars)
    assert scored["watchEligible"] is False
    assert scored["status"] == STATUS_TRAP


def test_catalyst_and_seasonality_add_alignment_points():
    bars = coil_tape()
    plain = score_coiling(bars)
    aligned = score_coiling(
        bars,
        catalyst={"catalyst": "BUY-BACK", "date": "2024-02-20"},
        seasonal={"status": "ACCUMULATION WINDOW ACTIVE", "month": "Feb", "coverage": "TICKER"},
    )
    assert aligned["alignment"]["alignmentScore"] == 20.0
    assert plain["alignment"]["alignmentScore"] == 0.0
    assert aligned["score"] == round(plain["score"] + 20.0, 1)


def test_watch_and_trap_lists_are_separated():
    good_bars = coil_tape()
    bad_bars = coil_tape()
    session_day = good_bars[-1].trade_date
    payload = build_coiling_watch(
        {"GOOD": good_bars, "BAD": bad_bars},
        session_date=session_day,
        catalysts={"GOOD": [{"catalyst": "BUY-BACK", "date": "2024-02-20"}]},
        season={"GOOD": {"status": "ACCUMULATION WINDOW ACTIVE", "month": "Feb",
                         "coverage": "TICKER"}},
        free_float_by_ticker={"BAD": 2_500_000},
        sector_map={"GOOD": "Pharma", "BAD": "Pharma"},
    )
    assert [row["ticker"] for row in payload["watch"]] == ["GOOD"]
    assert payload["watch"][0]["status"] == STATUS_WATCH
    assert [row["ticker"] for row in payload["trapFlags"]] == ["BAD"]
    assert all(row["ticker"] != "GOOD" for row in payload["trapFlags"])
    assert payload["summary"]["watchCount"] == 1
    assert payload["summary"]["trapFlagCount"] == 1


def test_backtest_replays_coiling_rule_and_reports_forward_returns(tmp_path):
    db = tmp_path / "history.db"
    conn = sqlite3.connect(db)
    conn.execute(
        "CREATE TABLE daily_eod (date TEXT, ticker TEXT, sector TEXT, open REAL, high REAL, "
        "low REAL, close REAL, volume REAL, turnover REAL)"
    )
    bars = coil_tape(sessions=60, future=12)
    conn.executemany(
        "INSERT INTO daily_eod VALUES (?,?,?,?,?,?,?,?,?)",
        [(b.trade_date.isoformat(), "AAA", None, b.open_price, b.high_price, b.low_price,
          b.close_price, b.volume, b.close_price * b.volume) for b in bars],
    )
    conn.commit()
    conn.close()

    payload = backtest_coiling(db, start_year=2020, horizons=(5, 10))
    assert payload["sessionRange"]["tickers"] == 1
    assert payload["overall"]["signals"] >= 1
    forward5 = payload["overall"]["forward5"]
    forward10 = payload["overall"]["forward10"]
    assert forward5["samples"] >= 1 and forward10["samples"] >= 1
    assert forward5["winRatePct"] is not None and forward5["avgReturnPct"] is not None
    assert payload["caveats"] and any("Survivorship" in item for item in payload["caveats"])
