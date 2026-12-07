"""v5_ledger.py - persist every V5 desk call and audit it against the live tape.

`history.json` is the ledger of record: the SQLite table is a scratch store that
is rebuilt from the tape on every run, so a fresh (CI) store re-seeds itself from
the committed ledger instead of truncating it.

The ledger mirrors the front desk's two published boards exactly: the session's
Top 5 institutional setups are the BUY calls and the 5 `distributionAlerts` are
the AVOID calls. A name on the BUY board owns the session, so it is never logged
as an AVOID on the same session. Legacy DFX carry-trap AVOIDs are retired: a
carry trap without institutional distribution or extension confirmation is noise
the desk no longer publishes.

Every run re-audits *all* stored calls, not just the new ones: each row is marked
against the tape from its call session to the latest close, so an old call's
return, max gain, max drawdown and status keep moving as the tape advances.
"""
from __future__ import annotations

import json
import sqlite3
from datetime import date, datetime, timezone
from pathlib import Path

from quant_modules import is_ordinary_equity

LEGACY_AVOID_LABEL = "DFX CARRY TRAP"
TIME_STOP_SESSIONS = 30  # desk's dead-capital clock, same as the time-stop card
AVOID_MATERIAL_PCT = 1.0  # a sub-1% drift is noise, not a confirmed avoid
SCHEMA = ("CREATE TABLE IF NOT EXISTS v5_signal_log (trade_date TEXT NOT NULL, ticker TEXT NOT NULL, "
          "call TEXT NOT NULL, label TEXT, entry REAL, stop REAL, target REAL, poc REAL, vol_z REAL, "
          "mansfield_rs REAL, carry_pct REAL, director INTEGER, PRIMARY KEY (trade_date, ticker, call))")
INSERT = ("INSERT OR REPLACE INTO v5_signal_log (trade_date, ticker, call, label, entry, stop, target, poc, "
          "vol_z, mansfield_rs, carry_pct, director, notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")


def _as_date(value) -> date | None:
    """Session date from a tape stamp (24NOV2026) or an ISO text (2026-11-24)."""
    if not value:
        return None
    text = str(value).strip()
    for raw, fmt in ((text[:10], "%Y-%m-%d"), (text[:9], "%d%b%Y")):
        try:
            return datetime.strptime(raw, fmt).date()
        except ValueError:
            continue
    return None


def _close(cur: sqlite3.Cursor, session: str, ticker: str) -> float | None:
    row = cur.execute("SELECT close_price FROM psx_daily_eod WHERE trade_date=? AND ticker=?",
                      (session, ticker)).fetchone()
    return row[0] if row else None


def _columns(conn: sqlite3.Connection) -> set[str]:
    try:
        return {row[1] for row in conn.execute("PRAGMA table_info(psx_daily_eod)")}
    except sqlite3.OperationalError:
        return set()


def _bars(conn: sqlite3.Connection, ticker: str, history_db: Path | None) -> dict[date, tuple]:
    """Session -> (close, high, low) for one ticker, tape store first.

    The tape store is the desk's own close; the WAL store fills sessions older
    than the tape window so a call placed a month ago still has a full path.
    Test stores carry close only, so a missing OHLC column falls back to close.
    """
    out: dict[date, tuple] = {}
    if history_db and Path(history_db).is_file():
        try:
            hist = sqlite3.connect(Path(history_db), timeout=30)
            try:
                for stamp, close, high, low in hist.execute(
                        "SELECT date, close, high, low FROM daily_eod WHERE ticker=?", (ticker,)):
                    day = _as_date(stamp)
                    if day and close:
                        out[day] = (float(close), float(high or close), float(low or close))
            except sqlite3.OperationalError:
                pass
            finally:
                hist.close()
        except sqlite3.Error:
            pass
    columns = _columns(conn)
    if not columns:
        return out
    high_col = "high_price" if "high_price" in columns else "close_price"
    low_col = "low_price" if "low_price" in columns else "close_price"
    for stamp, close, high, low in conn.execute(
            f"SELECT trade_date, close_price, {high_col}, {low_col} FROM psx_daily_eod WHERE ticker=?",
            (ticker,)):
        day = _as_date(stamp)
        if day and close:
            out[day] = (float(close), float(high or close), float(low or close))
    return out


def _paths(call: str, entry: float | None, stop: float | None, target: float | None,
           bars: dict[date, tuple], entry_day: date | None, as_of: date) -> dict:
    """Mark one call from its session to `as_of`: return, excursions and status.

    A BUY is settled by the first session that trades through its target or its
    stop (stop wins a same-session tie: the conservative read). Unsettled calls
    time-stop after the desk's dead-capital clock, else stay OPEN. An AVOID has
    no trade to exit; it is confirmed when the name is at least 1% below the call
    close and missed when it has rallied at least 1% above it.
    """
    if entry is None or entry <= 0 or entry_day is None:
        return {"status": "OPEN", "returnPct": 0.0, "maxGainPct": 0.0, "maxDrawdownPct": 0.0,
                "sessionsElapsed": 0, "exitPrice": None, "resolvedOn": None,
                "latestPrice": None}
    window = sorted(day for day in bars if entry_day <= day <= as_of)
    walked = [day for day in window if day > entry_day]
    latest_day = window[-1] if window else entry_day
    latest_price = bars[latest_day][0] if latest_day in bars else entry

    if call == "BUY":
        exit_price, resolved_on, status = None, None, "OPEN"
        for day in walked:
            _, high, low = bars[day]
            if stop and low <= stop:
                exit_price, resolved_on, status = stop, day, "STOPPED / INVALIDATED"
                break
            if target and high >= target:
                exit_price, resolved_on, status = target, day, "TARGET HIT"
                break
        sessions = sum(1 for day in walked if resolved_on is None or day <= resolved_on)
        if resolved_on is None and len(walked) >= TIME_STOP_SESSIONS:
            exit_price, resolved_on, status = latest_price, latest_day, "TIME-STOPPED"
        mark = exit_price if exit_price is not None else latest_price
        considered = [day for day in window if resolved_on is None or day <= resolved_on]
        highs = [bars[day][1] for day in considered] or [entry]
        lows = [bars[day][2] for day in considered] or [entry]
        return {"status": status,
                "returnPct": (mark - entry) / entry * 100,
                "maxGainPct": (max(highs) - entry) / entry * 100,
                "maxDrawdownPct": min(0.0, (min(lows) - entry) / entry * 100),
                "sessionsElapsed": sessions,
                "exitPrice": exit_price,
                "resolvedOn": resolved_on,
                "latestPrice": latest_price}

    benefit = (entry - latest_price) / entry * 100
    highs = [bars[day][1] for day in window] or [entry]
    lows = [bars[day][2] for day in window] or [entry]
    if benefit >= AVOID_MATERIAL_PCT:
        status = "AVOID CONFIRMED"
    elif benefit <= -AVOID_MATERIAL_PCT:
        status = "AVOID MISSED"
    else:
        status = "OPEN"
    return {"status": status,
            "returnPct": benefit,  # positive means the drop was avoided
            "maxGainPct": max(0.0, (entry - min(lows)) / entry * 100),
            "maxDrawdownPct": min(0.0, (entry - max(highs)) / entry * 100),
            "sessionsElapsed": len(walked),
            "exitPrice": None,
            "resolvedOn": None,
            "latestPrice": latest_price}


def _prepare(cur: sqlite3.Cursor) -> None:
    cur.execute(SCHEMA)
    try:  # full basis text survives a re-seed; older tables simply gain the column
        cur.execute("ALTER TABLE v5_signal_log ADD COLUMN notes TEXT")
    except sqlite3.OperationalError:
        pass


def _seed_from_ledger(cur: sqlite3.Cursor, out: Path,
                      exclude: set[tuple[str, str]] | None = None) -> int:
    """A fresh store (CI runner) must not wipe the audited history already in git."""
    exclude = exclude or set()
    if cur.execute("SELECT COUNT(*) FROM v5_signal_log").fetchone()[0] or not out.is_file():
        return 0
    try:
        entries = json.loads(out.read_text(encoding="utf-8")).get("entries") or []
    except (OSError, ValueError, AttributeError):
        return 0
    seeded = 0
    for entry in entries:
        try:
            day = datetime.strptime(entry["date"], "%d %b %Y").strftime("%d%b%Y")
            ticker, call = entry["ticker"], entry["call"]
        except (KeyError, ValueError):
            continue
        if not is_ordinary_equity(ticker):
            continue  # preference shares / debt lines never come back into the ledger
        if call == "AVOID" and ((day, ticker) in exclude or entry.get("label") == LEGACY_AVOID_LABEL):
            continue
        entry_price = entry.get("entryPrice", entry.get("entry"))
        cur.execute(INSERT, (day, ticker, call, entry.get("label") or call, entry_price,
                             entry.get("stop"), entry.get("target"), None, None, None, None, 0,
                             entry.get("notes")))
        seeded += 1
    return seeded


def _buy_row(session: str, item: dict) -> tuple:
    """One BUY insert from a desk setup, or a raw sweep/leader the re-seed replays.

    A six-layer setup carries an entry zone and an invalidation price, a raw sweep
    carries poc/stopLoss; both collapse onto the ledger's entry/stop/target so the
    audited row is the board the desk actually published.
    """
    close = item.get("close") or 0.0
    zone = item.get("entryZone") or {}
    poc = item.get("poc") or zone.get("low")
    label = (item.get("strategy") or item.get("label")
             or ("LIQUIDITY SWEEP BUY" if "stopLoss" in item else "RS ACCUMULATION WATCH"))
    return (session, item["ticker"], "BUY", label, poc or close,
            item.get("invalidationPrice") or item.get("stopLoss") or round(close * 0.93, 2),
            item.get("target") or round(close * 1.12, 2), poc, item.get("volZScore"),
            item.get("mansfieldRs"), None, int(bool(item.get("directorFootprint"))), None)


def _summary(entries: list[dict]) -> dict:
    """Audit header: closed-signal rates only, so small samples stay honest."""
    buys = [e for e in entries if e["call"] == "BUY"]
    avoids = [e for e in entries if e["call"] == "AVOID"]
    closed_buys = [e for e in buys if e["status"] in ("TARGET HIT", "STOPPED / INVALIDATED", "TIME-STOPPED")]
    wins = [e for e in closed_buys if e["status"] == "TARGET HIT"]
    confirmed = [e for e in avoids if e["status"] == "AVOID CONFIRMED"]
    missed = [e for e in avoids if e["status"] == "AVOID MISSED"]
    resolved_avoids = confirmed + missed
    avg = lambda rows: round(sum(e["returnPct"] for e in rows) / len(rows), 2) if rows else None  # noqa: E731
    open_rows = [e for e in entries if e["status"] == "OPEN"]
    return {
        "total": len(entries),
        "buys": len(buys),
        "avoids": len(avoids),
        "open": len(open_rows),
        "buyResolved": len(closed_buys),
        "buyWins": len(wins),
        "buyLosses": len(closed_buys) - len(wins),
        "buyHitRatePct": round(len(wins) / len(closed_buys) * 100, 1) if closed_buys else None,
        "avoidResolved": len(resolved_avoids),
        "avoidConfirmed": len(confirmed),
        "avoidMissed": len(missed),
        "avoidRatePct": round(len(confirmed) / len(resolved_avoids) * 100, 1) if resolved_avoids else None,
        "avgBuyReturnPct": avg(buys),
        "avgAvoidReturnPct": avg(avoids),
        "avgReturnPct": avg([e for e in entries if e["status"] != "OPEN"]),
        "bestBuyReturnPct": max((e["returnPct"] for e in buys), default=None),
        "worstBuyReturnPct": min((e["returnPct"] for e in buys), default=None),
    }


def log_signals(conn: sqlite3.Connection, cur: sqlite3.Cursor, session: str, buys: list[dict],
                alerts: list[dict], out: Path,
                exclude: set[tuple[str, str]] | None = None,
                history_db: Path | None = None) -> int:
    """Upsert today's calls, then re-audit every stored call against the latest tape.

    `buys` are the desk's Top 5 institutional setups and `alerts` its 5
    distribution/extension AVOID calls, so the ledger mirrors both front-desk
    boards.     `exclude` names (session, ticker) pairs a same-session BUY setup
    overrides: they are dropped from the store, from the re-seed and from the
    ledger. A re-run is idempotent: this session's rows converge on the boards
    written by the latest pass, so a name the desk dropped cannot linger.
    Legacy carry-trap AVOIDs are purged from the store.

    Every row - old or new - is then re-scored from its own session close to
    `session`, so entry/exit price, return, max gain, max drawdown, sessions
    elapsed and status always describe the latest tape, not the day it was filed.
    """
    exclude = exclude or set()
    _prepare(cur)
    seeded = _seed_from_ledger(cur, out, exclude)
    for item in buys:
        cur.execute(INSERT, _buy_row(session, item))
    for item in alerts:
        if (session, item["ticker"]) in exclude:
            continue  # a same-session BUY setup owns the name; never a duplicate AVOID
        cur.execute(INSERT, (session, item["ticker"], "AVOID",
                             item.get("alert") or "INSTITUTIONAL DISTRIBUTION",
                             item.get("close"), None, None, None, None, None, None, 0,
                             item.get("detail")))
    # Retire legacy carry-trap AVOIDs: the desk's distribution board is the authority.
    cur.execute("DELETE FROM v5_signal_log WHERE call='AVOID' AND label=?", (LEGACY_AVOID_LABEL,))
    # Purge non-equity calls written before the universe was filtered (AGLNCPS,
    # ASLPS, FABLSC ...): the ledger is ordinary-share calls only.
    for day, ticker in cur.execute("SELECT DISTINCT trade_date, ticker FROM v5_signal_log").fetchall():
        if not is_ordinary_equity(ticker):
            cur.execute("DELETE FROM v5_signal_log WHERE trade_date=? AND ticker=?", (day, ticker))
    for day, ticker in exclude:  # reconcile a contradictory AVOID written by an earlier run
        cur.execute("DELETE FROM v5_signal_log WHERE trade_date=? AND ticker=? AND call='AVOID'",
                    (day, ticker))
    # A refreshed tape (later NCCPL flows, a re-scored desk) republishes the session's
    # boards, so earlier same-session rows the desk no longer calls are retired here.
    current = {(session, item["ticker"]) for item in buys} | {(session, item["ticker"]) for item in alerts}
    for day, ticker in cur.execute("SELECT DISTINCT trade_date, ticker FROM v5_signal_log "
                                   "WHERE trade_date=?", (session,)).fetchall():
        if (day, ticker) not in current:
            cur.execute("DELETE FROM v5_signal_log WHERE trade_date=? AND ticker=?", (day, ticker))
    conn.commit()

    as_of = _as_date(session) or datetime.now().date()
    entries, cache = [], {}
    # fetchall first: _close() reuses this cursor and would cut the iteration short
    for row in cur.execute("SELECT * FROM v5_signal_log ORDER BY trade_date DESC, call, mansfield_rs DESC").fetchall():
        ticker = row["ticker"]
        if not is_ordinary_equity(ticker):
            continue
        if ticker not in cache:
            cache[ticker] = _bars(conn, ticker, history_db)
        entry_day = _as_date(row["trade_date"])
        entry_price = row["entry"]
        if entry_price is None and entry_day:
            # An alert on a name that printed no close (stale / non-traded) still has
            # a real reference: the tape's last print on or before the call session.
            prior = [day for day in cache[ticker] if day <= entry_day]
            if prior:
                entry_price = cache[ticker][max(prior)][0]
        audit = _paths(row["call"], entry_price, row["stop"], row["target"], cache[ticker],
                       entry_day, as_of)
        tags = [row["label"] or row["call"]]
        if row["poc"]:
            tags.append(f"POC {row['poc']:.2f}")
        if row["vol_z"] is not None:
            tags.append(f"Vol Z {row['vol_z']:.2f}")
        if row["mansfield_rs"] is not None:
            tags.append(f"Mansfield RS {row['mansfield_rs']:+.2f}%")
        if row["carry_pct"] is not None:
            tags.append(f"Carry {row['carry_pct']:.1f}% vs SBP 12.0%")
        if row["director"]:
            tags.append("Director footprint")
        round2 = lambda value: round(value, 2) if value is not None else None  # noqa: E731
        entries.append({
            "date": datetime.strptime(row["trade_date"], "%d%b%Y").strftime("%d %b %Y"),
            "session": _as_date(row["trade_date"]).isoformat() if _as_date(row["trade_date"]) else None,
            "ticker": ticker, "call": row["call"], "label": row["label"],
            "entry": round2(entry_price), "entryPrice": round2(entry_price),
            "stop": round2(row["stop"]), "target": round2(row["target"]),
            "latestPrice": round2(audit["latestPrice"]), "latestClose": round2(audit["latestPrice"]),
            "exitPrice": round2(audit["exitPrice"]),
            "returnPct": round(audit["returnPct"], 2), "pnlPct": round(audit["returnPct"], 2),
            "maxGainPct": round(audit["maxGainPct"], 2),
            "maxDrawdownPct": round(audit["maxDrawdownPct"], 2),
            "sessionsElapsed": audit["sessionsElapsed"],
            "resolvedOn": audit["resolvedOn"].isoformat() if audit["resolvedOn"] else None,
            "status": audit["status"],
            "notes": row["notes"] or " · ".join(tags),
        })

    try:  # publish the ledger header in the same ISO form as latest.json
        session_label = datetime.strptime(session, "%d%b%Y").strftime("%Y-%m-%d")
    except ValueError:
        session_label = session
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({"sessionDate": session_label,
                               "generatedAt": datetime.now(timezone.utc).isoformat(),
                               "summary": _summary(entries),
                               "entries": entries}, indent=2), encoding="utf-8")
    if seeded:
        print(f"[INFO] ledger seeded from {out.name}: {seeded} historical calls restored")
    return len(entries)
