"""Tests for the six-layer pre-breakout framework primitives."""
from __future__ import annotations

import json
import sqlite3
import sys
from datetime import date, datetime, timezone
from pathlib import Path
from types import SimpleNamespace

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND / "scripts"))

from institutional_desk import _stat, build_desk, load_seasonality  # noqa: E402
from process_daily_tape import reconcile_traps  # noqa: E402
from quant_modules import (CONFLUENCE_LAYERS, calc_confluence_score, calc_float_turnover,  # noqa: E402
                           calc_pocket_pivot, calc_time_stop, calc_volume_dryup)
from v5_ledger import log_signals  # noqa: E402


def bar(close: float, volume: float):
    return SimpleNamespace(close_price=close, volume=volume)


def tape(closes: list[float], volumes: list[float]):
    return [bar(c, v) for c, v in zip(closes, volumes)]


def flat_tape(sessions: int = 60, volume: float = 100_000, close: float = 100.0):
    return tape([close] * sessions, [volume] * sessions)


def test_dry_up_band_is_twenty_to_thirty_percent_of_the_fifty_day_average():
    bars = flat_tape(60, volume=100_000)
    for i in range(55, 60):
        bars[i] = bar(100.0, 25_000)  # 25% of the 50d average
    result = calc_volume_dryup(bars)
    assert result["dryUp"] is True
    assert 0.20 <= result["dryUpRatio"] <= 0.30

    outside = flat_tape(60, volume=100_000)
    for i in range(55, 60):
        outside[i] = bar(100.0, 5_000)  # 5%: dead tape, below the band
    assert calc_volume_dryup(outside)["dryUp"] is False
    assert calc_volume_dryup(outside)["contracting"] is True


def test_pocket_pivot_needs_an_up_day_above_two_times_average_volume():
    bars = flat_tape(60, volume=100_000)
    bars[-2] = bar(100.0, 300_000)  # a down day with heavy volume
    bars[-1] = bar(102.0, 250_000)  # up day, 2.5x the 50d average, above the down volume
    pivot = calc_pocket_pivot(bars)
    assert pivot["pocketPivot"] is True
    assert pivot["volumeRatio50"] >= 2.0

    weak = flat_tape(60, volume=100_000)
    weak[-1] = bar(102.0, 120_000)  # up, but nowhere near 2x
    assert calc_pocket_pivot(weak)["pocketPivot"] is False


def test_float_turnover_flags_fifteen_percent_distribution():
    ok = calc_float_turnover(1_000_000, 20_000_000)   # 5% of the float
    assert ok["distributionWarning"] is False
    heavy = calc_float_turnover(3_500_000, 20_000_000)  # 17.5% of the float
    assert heavy["distributionWarning"] is True
    assert heavy["floatTurnoverPct"] == 17.5
    assert calc_float_turnover(None, 20_000_000)["floatTurnoverPct"] is None


def test_confluence_score_counts_satisfied_layers_only():
    assert calc_confluence_score({}) == 0
    assert calc_confluence_score({"macroLiquidity": True, "volumeSetup": True}) == 2
    full = {key: True for key, _label in CONFLUENCE_LAYERS}
    assert calc_confluence_score(full) == 6


def test_time_stop_marks_dead_capital_at_thirty_sessions():
    assert calc_time_stop(12)["sessionsRemaining"] == 18
    assert calc_time_stop(12)["deadCapital"] is False
    spent = calc_time_stop(31)
    assert spent["deadCapital"] is True
    assert spent["sessionsRemaining"] == 0


def test_sector_window_covers_a_ticker_the_matrix_cannot_score(tmp_path):
    payload = {"meta": {"currentMonthLabel": "Nov"}, "sectors": [{
        "sector": "Investment Banks", "status": "WATCH", "members": 28, "activeCount": 5,
        "accumulationWindow": {"forward60": {"winRatePct": 58.08, "avgPct": 14.68}},
        "tickers": [{"ticker": "DLL", "sector": "Investment Banks",
                     "status": "ACCUMULATION WINDOW ACTIVE",
                     "position": {"rangePositionPct": 20.0},
                     "accumulationWindowStats": {"forward60": {"winRatePct": 61.0, "avgPct": 9.0}}}]}]}
    path = tmp_path / "seasonality_matrix.json"
    path.write_text(json.dumps(payload), encoding="utf-8")

    by_ticker, month, by_sector = load_seasonality(path)
    assert by_ticker["DLL"]["coverage"] == "TICKER"
    assert "ENGROH" not in by_ticker  # a new listing the matrix cannot score yet
    sector = by_sector["Investment Banks"]
    assert sector["coverage"] == "SECTOR" and sector["status"] == "WATCH"
    assert sector["winRate60Pct"] == 58.08
    assert month == "Nov"


def test_desk_badges_sector_coverage_instead_of_no_coverage():
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE company_fundamentals (ticker TEXT, free_float_pct REAL, "
                 "free_float_shares REAL, pe_ratio REAL, pb_ratio REAL, turnaround_catalyst INTEGER)")
    conn.execute("CREATE TABLE nccpl_flows (trade_date TEXT, participant_type TEXT, sector_name TEXT, "
                 "buy_pkr REAL, sell_pkr REAL, net_pkr REAL)")
    conn.execute("INSERT INTO company_fundamentals VALUES ('ENGROH', 75.0, 1000.0, 38.85, NULL, 1)")
    metrics = {"ENGROH": {"ticker": "ENGROH", "close": 300.0, "sector": "Investment Banks",
                          "atr": 6.0, "poc": 296.0, "stop": 288.0, "quiet": {}, "dryup": {},
                          "pivot": {}, "volume": 500, "aboveSma50": True}}
    sector_season = {"Investment Banks": {"sector": "Investment Banks", "status": "WATCH",
                                          "month": "Nov", "winRate60Pct": 58.08,
                                          "avgForward60Pct": 14.68, "coverage": "SECTOR"}}

    _setups, alerts, _summary = build_desk(conn.cursor(), date(2026, 11, 25), metrics, {}, "Nov", {}, {},
                                           breadth_pct=70.0, sector_season=sector_season)
    assert alerts and alerts[0]["ticker"] == "ENGROH"  # 50% of the free float in one session
    assert alerts[0]["seasonality"]["status"] == "WATCH"
    assert alerts[0]["seasonality"]["coverage"] == "SECTOR"


def test_missing_pb_prints_na_instead_of_an_empty_slot():
    assert _stat(None) == "N/A"
    assert _stat(0.85) == "0.85"


def test_same_session_setup_wins_over_a_contradictory_carry_trap():
    traps = [{"ticker": "AGP", "spotClose": 308.0, "annualizedCarryPct": 22.0},
             {"ticker": "NPL", "spotClose": 40.0, "annualizedCarryPct": 18.0}]
    setups = [{"ticker": "AGP"}]
    kept, suppressed = reconcile_traps(traps, setups)
    assert [row["ticker"] for row in kept] == ["NPL"]
    assert suppressed == [{"ticker": "AGP", "call": "AVOID", "label": "DFX CARRY TRAP",
                           "reason": "active six-layer setup on the same session"}]


def _ledger_conn():
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute("CREATE TABLE psx_daily_eod (trade_date TEXT, ticker TEXT, close_price REAL)")
    return conn


def test_ledger_logs_desk_alerts_as_avoid_calls(tmp_path):
    conn = _ledger_conn()
    conn.execute("INSERT INTO psx_daily_eod VALUES ('27NOV2026', 'TPLL', 210.0)")
    out = tmp_path / "history.json"
    alerts = [{"ticker": "TPLL", "alert": "FREE-FLOAT DISTRIBUTION", "close": 210.0,
               "detail": "17% of the free float turned over in one session."}]

    log_signals(conn, conn.cursor(), "27NOV2026", [], alerts, out)
    entries = json.loads(out.read_text(encoding="utf-8"))["entries"]
    assert len(entries) == 1
    assert entries[0]["call"] == "AVOID"
    assert entries[0]["label"] == "FREE-FLOAT DISTRIBUTION"
    assert "free float" in entries[0]["notes"]


def test_ledger_logs_the_desk_setup_board_as_buy_calls(tmp_path):
    conn = _ledger_conn()
    conn.execute("INSERT INTO psx_daily_eod VALUES ('27NOV2026', 'AGP', 308.0)")
    out = tmp_path / "history.json"
    setups = [{"ticker": "AGP", "strategy": "FIPI/LIPI ABSORPTION", "close": 308.0,
               "entryZone": {"low": 302.0, "high": 308.0}, "invalidationPrice": 292.0}]

    log_signals(conn, conn.cursor(), "27NOV2026", setups, [], out)
    entries = json.loads(out.read_text(encoding="utf-8"))["entries"]
    assert len(entries) == 1
    buy = entries[0]
    assert buy["call"] == "BUY" and buy["label"] == "FIPI/LIPI ABSORPTION"
    assert buy["entry"] == 302.0 and buy["stop"] == 292.0
    assert buy["target"] == round(308.0 * 1.12, 2)
    assert buy["latestClose"] == 308.0


def test_ledger_retires_legacy_carry_trap_avoids(tmp_path):
    conn = _ledger_conn()
    out = tmp_path / "history.json"
    out.write_text(json.dumps({"sessionDate": "25NOV2026", "entries": [
        {"date": "25 Nov 2026", "ticker": "GHNI", "call": "AVOID", "label": "DFX CARRY TRAP",
         "entry": 40.0, "stop": None, "target": None,
         "notes": "Carry 22.0% vs SBP 12.0%"}]}), encoding="utf-8")

    log_signals(conn, conn.cursor(), "27NOV2026", [], [], out)
    assert json.loads(out.read_text(encoding="utf-8"))["entries"] == []


def test_ledger_drops_an_avoid_suppressed_by_the_same_session_setup(tmp_path):
    conn = _ledger_conn()
    conn.execute("INSERT INTO psx_daily_eod VALUES ('27NOV2026', 'AGP', 310.0)")
    out = tmp_path / "history.json"
    alerts = [{"ticker": "AGP", "alert": "INSTITUTIONAL DISTRIBUTION", "close": 308.0,
               "detail": "Institutions sold five straight sessions."}]

    log_signals(conn, conn.cursor(), "27NOV2026", [], alerts, out)
    assert any(e["ticker"] == "AGP" and e["call"] == "AVOID"
               for e in json.loads(out.read_text(encoding="utf-8"))["entries"])

    log_signals(conn, conn.cursor(), "27NOV2026", [], alerts, out,
                exclude={("27NOV2026", "AGP")})
    assert json.loads(out.read_text(encoding="utf-8"))["entries"] == []


def test_ledger_rerun_converges_on_the_current_board(tmp_path):
    """A refreshed tape republishes the session: dropped names leave the ledger."""
    conn = _ledger_conn()
    out = tmp_path / "history.json"
    first = [{"ticker": "PRL", "alert": "INSTITUTIONAL DISTRIBUTION", "close": 20.0, "detail": "z"}]
    log_signals(conn, conn.cursor(), "07DEC2026", [], first, out)

    second = [{"ticker": "TREET", "alert": "INSTITUTIONAL DISTRIBUTION", "close": 30.0, "detail": "z"}]
    log_signals(conn, conn.cursor(), "07DEC2026", [], second, out)

    entries = json.loads(out.read_text(encoding="utf-8"))["entries"]
    assert [entry["ticker"] for entry in entries] == ["TREET"]


def test_feed_health_flags_an_artifact_older_than_the_session(tmp_path):
    """A brief written for an earlier session keeps its own date and reads stale."""
    from process_daily_tape import feed_health

    (tmp_path / "daily_alpha_brief.json").write_text(
        json.dumps({"sessionDate": "2026-11-25", "marketRegime": {}}), encoding="utf-8")
    (tmp_path / "signals.json").write_text(
        json.dumps({"sessionDate": "2026-12-07"}), encoding="utf-8")
    conn = sqlite3.connect(":memory:")
    for table in ("nccpl_flows", "psx_disclosures", "psx_futures_eod", "company_fundamentals",
                  "active_right_issues"):
        conn.execute(f"CREATE TABLE {table} (trade_date TEXT, updated_at TEXT)")

    health = feed_health(tmp_path, conn.cursor(), date(2026, 12, 7), {"close": 171835.65})
    feeds = {feed["id"]: feed for feed in health["feeds"]}

    assert feeds["daily_alpha_brief"]["asOf"] == "2026-11-25"
    assert feeds["daily_alpha_brief"]["stale"] is True
    assert feeds["signals_scan"]["stale"] is False
    assert feeds["tape"]["stale"] is False
    assert "daily_alpha_brief" in health["staleFeeds"]
    assert "signals_scan" not in health["staleFeeds"]
    assert health["sessionDate"] == "2026-12-07"


def test_feed_health_measures_freshness_against_the_session_it_must_certify(tmp_path):
    """A missing Tuesday print never re-labels Monday's tape as today's session."""
    from process_daily_tape import feed_health

    (tmp_path / "signals.json").write_text(json.dumps({"sessionDate": "2026-12-08"}),
                                            encoding="utf-8")
    conn = sqlite3.connect(":memory:")
    for table in ("nccpl_flows", "psx_disclosures", "psx_futures_eod", "company_fundamentals",
                  "active_right_issues"):
        conn.execute(f"CREATE TABLE {table} (trade_date TEXT, updated_at TEXT)")
    conn.execute("INSERT INTO nccpl_flows VALUES ('2026-12-07', NULL)")
    conn.execute("INSERT INTO psx_futures_eod VALUES ('07DEC2026', NULL)")

    health = feed_health(tmp_path, conn.cursor(), date(2026, 12, 7), {"close": 170000.0},
                         date(2026, 12, 8))
    feeds = {feed["id"]: feed for feed in health["feeds"]}

    assert health["sessionDate"] == "2026-12-07"
    assert health["expectedSessionDate"] == "2026-12-08"
    assert health["sessionFresh"] is False
    assert feeds["tape"]["asOf"] == "2026-12-07"
    assert feeds["tape"]["stale"] is True
    assert feeds["indices"]["stale"] is True
    assert feeds["nccplFlows"]["asOf"] == "2026-12-07"
    assert feeds["nccplFlows"]["stale"] is True
    assert feeds["futures"]["asOf"] == "2026-12-07"
    assert feeds["futures"]["stale"] is True
    assert feeds["signals_scan"]["stale"] is False  # an artifact already on today


def test_expected_session_is_karachi_today_and_can_be_pinned(monkeypatch):
    """The certified day is the Karachi weekday, or SYNC_SESSION_DATE when pinned."""
    from process_daily_tape import expected_session

    monkeypatch.delenv("SYNC_SESSION_DATE", raising=False)
    tuesday = datetime(2026, 12, 8, 17, 1, tzinfo=timezone.utc)   # 22:01 PKT
    assert expected_session(tuesday) == date(2026, 12, 8)
    saturday = datetime(2026, 12, 12, 9, 0, tzinfo=timezone.utc)
    assert expected_session(saturday) == date(2026, 12, 11)      # last weekday close

    monkeypatch.setenv("SYNC_SESSION_DATE", "2026-12-04")
    assert expected_session(tuesday) == date(2026, 12, 4)


def test_undated_artifact_is_never_stamped_with_the_file_mtime(tmp_path):
    """Re-saving an old snapshot today must not make it today's data."""
    from process_daily_tape import feed_health

    (tmp_path / "backtest_metrics.json").write_text(json.dumps({"winRate": 0.5}), encoding="utf-8")
    conn = sqlite3.connect(":memory:")
    for table in ("nccpl_flows", "psx_disclosures", "psx_futures_eod", "company_fundamentals",
                  "active_right_issues"):
        conn.execute(f"CREATE TABLE {table} (trade_date TEXT, updated_at TEXT)")

    health = feed_health(tmp_path, conn.cursor(), date(2026, 12, 8), {"close": 170000.0},
                         date(2026, 12, 8))
    feeds = {feed["id"]: feed for feed in health["feeds"]}

    assert feeds["backtest_lab"]["asOf"] is None
    assert feeds["backtest_lab"]["stale"] is True
    assert "backtest_lab" in health["staleFeeds"]


def _ohlc_ledger_conn():
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute("CREATE TABLE psx_daily_eod (trade_date TEXT, ticker TEXT, open_price REAL, "
                 "high_price REAL, low_price REAL, close_price REAL, volume INTEGER)")
    return conn


def test_ledger_reaudits_history_on_every_run(tmp_path):
    """An old call is re-scored from its session to the newest close on each run."""
    conn = _ohlc_ledger_conn()
    conn.executemany("INSERT INTO psx_daily_eod VALUES (?,?,?,?,?,?,?)", [
        ("01DEC2026", "AGP", 100, 101, 99, 100, 1000),
        ("02DEC2026", "AGP", 100, 107, 96, 105, 1000),
        ("03DEC2026", "AGP", 105, 113, 104, 112, 1000),
        ("04DEC2026", "AGP", 112, 114, 108, 110, 1000),
    ])
    setups = [{"ticker": "AGP", "strategy": "POCKET PIVOT", "close": 100.0,
               "entryZone": {"low": 100.0, "high": 101.0}, "invalidationPrice": 90.0}]
    out = tmp_path / "history.json"

    log_signals(conn, conn.cursor(), "01DEC2026", setups, [], out)
    first = json.loads(out.read_text(encoding="utf-8"))["entries"][0]
    assert first["status"] == "OPEN" and first["sessionsElapsed"] == 0

    # The tape advances without a new call; the next run must re-audit the old row.
    log_signals(conn, conn.cursor(), "04DEC2026", [], [], out)
    payload = json.loads(out.read_text(encoding="utf-8"))
    entry = payload["entries"][0]
    assert entry["target"] == 112.0 and entry["exitPrice"] == 112.0
    assert entry["status"] == "TARGET HIT"
    assert entry["returnPct"] == 12.0 and entry["pnlPct"] == 12.0
    assert entry["sessionsElapsed"] == 2
    assert entry["maxGainPct"] == 13.0
    assert entry["maxDrawdownPct"] == -4.0
    assert entry["resolvedOn"] == "2026-12-03"
    assert payload["summary"]["buyWins"] == 1
    assert payload["summary"]["buyHitRatePct"] == 100.0


def test_ledger_marks_an_avoid_confirmed_when_the_tape_falls(tmp_path):
    conn = _ohlc_ledger_conn()
    conn.executemany("INSERT INTO psx_daily_eod VALUES (?,?,?,?,?,?,?)", [
        ("01DEC2026", "TPLL", 200, 201, 199, 200, 1000),
        ("04DEC2026", "TPLL", 196, 197, 193, 194, 1000),
    ])
    alerts = [{"ticker": "TPLL", "alert": "INSTITUTIONAL DISTRIBUTION", "close": 200.0,
               "detail": "Funds sold five straight sessions."}]
    out = tmp_path / "history.json"

    log_signals(conn, conn.cursor(), "01DEC2026", [], alerts, out)
    log_signals(conn, conn.cursor(), "04DEC2026", [], [], out)
    payload = json.loads(out.read_text(encoding="utf-8"))
    entry = payload["entries"][0]
    assert entry["call"] == "AVOID" and entry["status"] == "AVOID CONFIRMED"
    assert entry["returnPct"] == 3.0  # the drop the desk avoided
    assert entry["maxDrawdownPct"] == -0.5  # best rally against the call
    assert payload["summary"]["avoidConfirmed"] == 1


def test_ordinary_equity_universe_drops_preference_shares_and_debt():
    """CPS/PS preference shares, sukuk certificates and TFC/govt lines are not equity."""
    from quant_modules import is_ordinary_equity

    for symbol in ("AGLNCPS", "ASLCPS", "CLCPS", "ASLPS", "EPCLPS", "POWERPS",
                   "BIPLSC", "FABLSC", "THCCLSC", "BAFLTFC6", "BAFLTFC9", "P01GHS020927",
                   "OGDC-DEC", "786", "", None):
        assert is_ordinary_equity(symbol) is False, symbol
    for symbol in ("OGDC", "SYS", "TREET", "PNSC", "FCSC", "ASC", "MAPS", "agp"):
        assert is_ordinary_equity(symbol) is True, symbol


def test_liquid_universe_never_scores_preference_shares():
    """A preference share can clear every turnover gate and still not be a setup."""
    from process_daily_tape import liquid

    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute("CREATE TABLE psx_daily_eod (trade_date TEXT, ticker TEXT, close_price REAL, "
                 "low_price REAL, volume INTEGER)")
    window = [f"{day:02d}DEC2026" for day in range(1, 16)]
    rows = []
    for stamp in window:
        rows.append((stamp, "OGDC", 200.0, 198.0, 1_000_000))    # PKR 200M a session
        rows.append((stamp, "EPCLPS", 17.0, 16.9, 5_000_000))    # preference share, PKR 85M
        rows.append((stamp, "FABLSC", 100.0, 99.9, 5_000_000))   # sukuk certificate at par
    conn.executemany("INSERT INTO psx_daily_eod VALUES (?,?,?,?,?)", rows)

    assert [row["ticker"] for row in liquid(conn.cursor(), window, window[-1])] == ["OGDC"]


def test_stale_board_skips_preference_shares():
    """A non-traded preference share is not a dead-capital alert on a real stock."""
    from institutional_desk import stale_tickers

    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE psx_daily_eod (trade_date TEXT, ticker TEXT, volume INTEGER)")
    conn.executemany("INSERT INTO psx_daily_eod VALUES (?,?,?)", [
        ("04DEC2026", "AGLNCPS", 5000), ("07DEC2026", "AGLNCPS", 0),
        ("04DEC2026", "TREET", 9000), ("07DEC2026", "TREET", 0)])

    assert stale_tickers(conn.cursor(), "07DEC2026", ["04DEC2026", "07DEC2026"]) == [
        {"ticker": "TREET", "lastSession": "2026-12-07", "volume": 0}]


def test_ledger_purges_preference_share_calls(tmp_path):
    """The audited ledger keeps ordinary-share calls only, old rows included."""
    conn = _ledger_conn()
    conn.execute("INSERT INTO psx_daily_eod VALUES ('07DEC2026', 'AGLNCPS', 43.94)")
    out = tmp_path / "history.json"
    out.write_text(json.dumps({"sessionDate": "2026-12-04", "entries": [
        {"date": "04 Dec 2026", "ticker": "AGLNCPS", "call": "AVOID",
         "label": "STALE / NON-TRADED", "entry": 44.0, "stop": None, "target": None,
         "notes": "no volume"}]}), encoding="utf-8")
    alerts = [{"ticker": "AGLNCPS", "alert": "STALE / NON-TRADED", "close": 43.94, "detail": "z"},
              {"ticker": "TREET", "alert": "INSTITUTIONAL DISTRIBUTION", "close": 30.0, "detail": "z"}]

    log_signals(conn, conn.cursor(), "07DEC2026", [], alerts, out)
    entries = json.loads(out.read_text(encoding="utf-8"))["entries"]
    assert [entry["ticker"] for entry in entries] == ["TREET"]


def test_index_board_parses_the_kse100_row():
    """The current indices board carries numbers as data-order cells, not text."""
    from process_daily_tape import parse_index_board

    html = ('<tr><td><a class="link" href="javascript:;" data-code="KSE100"><b>KSE100</b></a></td>'
            '<td class="right" data-order="172296.63">172,296.63</td>'
            '<td class="right" data-order="168976.34">168,976.34</td>'
            '<td class="right" data-order="171835.65">171,835.65</td>'
            '<td class="right change__text--neg" data-order="-1953.6499999999942">-1,953.65</td>'
            '<td class="right change__text--neg" data-order="-1.1241486098396127">-1.12%</td></tr>')
    assert parse_index_board(html) == {"close": 171835.65, "changePct": -1.12}
    assert parse_index_board("<html>no index board</html>") == {"close": None, "changePct": None}
