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
"""
from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

LEGACY_AVOID_LABEL = "DFX CARRY TRAP"
SCHEMA = ("CREATE TABLE IF NOT EXISTS v5_signal_log (trade_date TEXT NOT NULL, ticker TEXT NOT NULL, "
          "call TEXT NOT NULL, label TEXT, entry REAL, stop REAL, target REAL, poc REAL, vol_z REAL, "
          "mansfield_rs REAL, carry_pct REAL, director INTEGER, PRIMARY KEY (trade_date, ticker, call))")
INSERT = ("INSERT OR REPLACE INTO v5_signal_log (trade_date, ticker, call, label, entry, stop, target, poc, "
          "vol_z, mansfield_rs, carry_pct, director, notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")


def _close(cur: sqlite3.Cursor, session: str, ticker: str) -> float | None:
    row = cur.execute("SELECT close_price FROM psx_daily_eod WHERE trade_date=? AND ticker=?",
                      (session, ticker)).fetchone()
    return row[0] if row else None


def _audit(call: str, entry: float | None, stop: float | None, target: float | None,
           live: float | None) -> tuple[float, str]:
    """Mark a call to market: BUY rides price up, AVOID profits when spot falls."""
    if not entry or not live:
        return 0.0, "IN PLAY"
    if call == "BUY":
        pnl = (live - entry) / entry * 100
        if target and live >= target:
            return pnl, "TARGET HIT"
        if stop and live <= stop:
            return pnl, "STOPPED OUT"
        return pnl, "IN PLAY"
    pnl = (entry - live) / entry * 100
    if abs(live - entry) < 1e-9:
        return pnl, "IN PLAY"
    return pnl, ("AVOID WORKED" if live < entry else "AVOID FAILED")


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
        if call == "AVOID" and ((day, ticker) in exclude or entry.get("label") == LEGACY_AVOID_LABEL):
            continue
        cur.execute(INSERT, (day, ticker, call, entry.get("label") or call, entry.get("entry"),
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


def log_signals(conn: sqlite3.Connection, cur: sqlite3.Cursor, session: str, buys: list[dict],
                alerts: list[dict], out: Path,
                exclude: set[tuple[str, str]] | None = None) -> int:
    """Upsert today's calls, then rewrite history.json with live P&L for every past call.

    `buys` are the desk's Top 5 institutional setups and `alerts` its 5
    distribution/extension AVOID calls, so the ledger mirrors both front-desk
    boards.     `exclude` names (session, ticker) pairs a same-session BUY setup
    overrides: they are dropped from the store, from the re-seed and from the
    ledger. A re-run is idempotent: this session's rows converge on the boards
    written by the latest pass, so a name the desk dropped cannot linger.
    Legacy carry-trap AVOIDs are purged from the store.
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

    entries = []
    # fetchall first: _close() reuses this cursor and would cut the iteration short
    for row in cur.execute("SELECT * FROM v5_signal_log ORDER BY trade_date DESC, call, mansfield_rs DESC").fetchall():
        live = _close(cur, session, row["ticker"]) or row["entry"]
        pnl, status = _audit(row["call"], row["entry"], row["stop"], row["target"], live)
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
        entries.append({"date": datetime.strptime(row["trade_date"], "%d%b%Y").strftime("%d %b %Y"),
                        "ticker": row["ticker"], "call": row["call"], "label": row["label"],
                        "entry": round(row["entry"], 2) if row["entry"] else None,
                        "stop": round(row["stop"], 2) if row["stop"] else None,
                        "target": round(row["target"], 2) if row["target"] else None,
                        "latestClose": round(live, 2) if live else None, "pnlPct": round(pnl, 2),
                        "status": status, "notes": row["notes"] or " · ".join(tags)})

    try:  # publish the ledger header in the same ISO form as latest.json
        session_label = datetime.strptime(session, "%d%b%Y").strftime("%Y-%m-%d")
    except ValueError:
        session_label = session
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({"sessionDate": session_label, "generatedAt": datetime.now(timezone.utc).isoformat(),
                               "entries": entries}, indent=2), encoding="utf-8")
    if seeded:
        print(f"[INFO] ledger seeded from {out.name}: {seeded} historical calls restored")
    return len(entries)
