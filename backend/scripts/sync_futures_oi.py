"""sync_futures_oi.py - deliverable futures basis board from the certified tape.

The session tape carries every DFX contract the exchange printed (`PSO-DEC`,
`PSO-JAN` ...) next to the spot row of the same name, so the board is built from
the tape and nothing is typed in by hand:

    psx_futures_eod(trade_date, ticker, open, high, low, close, volume)
    psx_daily_eod  (trade_date, ticker, ...)                     <- spot close

Only contracts that actually traded (volume > 0) are published: a zero-volume
row repeats the previous settle and would fake a live basis. Open interest is
not in the tape, so it is published as null instead of an invented number.
"""
from __future__ import annotations

import json
import sqlite3
from datetime import datetime
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent.parent
TAPE_DB = BASE_DIR / "data" / "portfolio.db"
OI_DB = BASE_DIR / "backend" / "psx_history.db"
FUTURES_JSON = BASE_DIR / "frontend" / "public" / "data" / "futures.json"

SCHEMA = ("CREATE TABLE IF NOT EXISTS futures_oi (date TEXT, ticker TEXT, spot_price REAL, "
          "futures_price REAL, basis_spread_pct REAL, open_interest REAL, oi_status TEXT, "
          "PRIMARY KEY (date, ticker))")
INSERT = ("INSERT OR REPLACE INTO futures_oi (date, ticker, spot_price, futures_price, "
          "basis_spread_pct, open_interest, oi_status) VALUES (?,?,?,?,?,?,?)")


def latest_session(conn: sqlite3.Connection) -> str | None:
    """Newest tape session that has futures rows, in the tape's 09DEC2026 form."""
    stamps = [row[0] for row in conn.execute("SELECT DISTINCT trade_date FROM psx_futures_eod")]
    if not stamps:
        return None
    return max(stamps, key=lambda stamp: datetime.strptime(str(stamp), "%d%b%Y"))


def basis_status(spread_pct: float) -> str:
    """A basis inside +/-0.25% is noise, not a premium or a discount."""
    if spread_pct > 0.25:
        return "PREMIUM"
    if spread_pct < -0.25:
        return "DISCOUNT"
    return "FLAT"


def build_contracts(conn: sqlite3.Connection, session: str) -> list[dict]:
    """Traded DFX contracts for one session, with the spot close of their scrip."""
    spot = {ticker: close for ticker, close in conn.execute(
        "SELECT ticker, close_price FROM psx_daily_eod WHERE trade_date=? AND close_price>0",
        (session,))}
    rows = conn.execute(
        "SELECT ticker, close_price, volume FROM psx_futures_eod WHERE trade_date=? "
        "AND close_price>0 AND COALESCE(volume,0)>0 ORDER BY close_price*volume DESC",
        (session,)).fetchall()
    contracts = []
    for ticker, futures_price, volume in rows:
        underlying = str(ticker).split("-")[0]
        if not underlying or underlying not in spot:
            continue
        spread_pct = round((futures_price - spot[underlying]) / spot[underlying] * 100, 2)
        contracts.append({
            "ticker": ticker,
            "underlying": underlying,
            "spot": round(spot[underlying], 2),
            "futures": round(futures_price, 2),
            "spreadPct": spread_pct,
            "volume": int(volume or 0),
            "openInterest": None,
            "status": basis_status(spread_pct),
            "isBullish": spread_pct > 0,
        })
    return contracts


def store(contracts: list[dict], session: str) -> int:
    """Mirror the board into the futures_oi scratch table (ISO session date)."""
    day = datetime.strptime(session, "%d%b%Y").date().isoformat()
    conn = sqlite3.connect(OI_DB, timeout=30)
    written = 0
    try:
        conn.execute(SCHEMA)
        for row in contracts:
            conn.execute(INSERT, (day, row["ticker"], row["spot"], row["futures"],
                                  row["spreadPct"], None, row["status"]))
            written += 1
        conn.commit()
    finally:
        conn.close()
    return written


def sync() -> dict:
    """Publish futures.json for the newest tape session and store its rows."""
    conn = sqlite3.connect(TAPE_DB, timeout=30)
    try:
        session = latest_session(conn)
        contracts = build_contracts(conn, session) if session else []
    finally:
        conn.close()
    if not session:
        raise SystemExit("no futures tape rows - run process_daily_tape.py first")
    stored = store(contracts, session)
    FUTURES_JSON.parent.mkdir(parents=True, exist_ok=True)
    payload = {"date": datetime.strptime(session, "%d%b%Y").date().isoformat(),
               "sessionDate": datetime.strptime(session, "%d%b%Y").date().isoformat(),
               "source": "market_summary_tape",
               "totalContractsAudited": len(contracts),
               "contracts": contracts}
    FUTURES_JSON.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return {"sessionDate": payload["date"], "contracts": len(contracts), "stored": stored}


def main() -> int:
    stats = sync()
    print(f"[DELIVERABLE FUTURES] {stats['sessionDate']}: {stats['contracts']} traded contracts "
          f"published, {stats['stored']} stored in futures_oi.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
