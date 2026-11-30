import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS trips (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    timezone TEXT NOT NULL DEFAULT 'Asia/Tokyo',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- 原始來源（貼上的信件文字、PDF 抽出的文字），保留原文供核對與日後重新萃取
CREATE TABLE IF NOT EXISTS documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    source_type TEXT NOT NULL,              -- 'text' | 'pdf' | 'image'
    filename TEXT,
    raw_text TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- 時間軸上的每一筆行程；一份 document 可拆出多筆
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    document_id INTEGER REFERENCES documents(id) ON DELETE CASCADE,
    category TEXT NOT NULL,                 -- flight/train/bus/hotel/restaurant/activity/other
    title TEXT NOT NULL,
    start_at TEXT,                          -- 當地時間 'YYYY-MM-DDTHH:MM' 或 'YYYY-MM-DD'
    end_at TEXT,
    timezone TEXT,                          -- start_at 的 IANA 時區
    end_timezone TEXT,                      -- end_at 的時區（跨時區航班）
    location TEXT,
    booking_code TEXT,
    booking_code_verified INTEGER NOT NULL DEFAULT 0,
    summary TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_events_trip_start ON events(trip_id, start_at);
"""

EVENT_FIELDS = (
    "category",
    "title",
    "start_at",
    "end_at",
    "timezone",
    "end_timezone",
    "location",
    "booking_code",
    "booking_code_verified",
    "summary",
)


def connect(path: Path) -> sqlite3.Connection:
    # check_same_thread=False：FastAPI 的 dependency 與 async endpoint 可能跑在不同執行緒
    conn = sqlite3.connect(path, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 5000")
    return conn


def init_db(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(connect(path)) as conn:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.executescript(SCHEMA)
        conn.commit()


def _one(row: sqlite3.Row | None) -> dict[str, Any] | None:
    return dict(row) if row is not None else None


# ---- trips -----------------------------------------------------------------

def create_trip(conn: sqlite3.Connection, name: str, timezone: str) -> dict[str, Any]:
    cur = conn.execute("INSERT INTO trips (name, timezone) VALUES (?, ?)", (name, timezone))
    return get_trip(conn, cur.lastrowid)  # type: ignore[return-value]


def get_trip(conn: sqlite3.Connection, trip_id: int) -> dict[str, Any] | None:
    return _one(conn.execute("SELECT * FROM trips WHERE id = ?", (trip_id,)).fetchone())


def list_trips(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    return [dict(r) for r in conn.execute("SELECT * FROM trips ORDER BY id DESC")]


# ---- documents -------------------------------------------------------------

def insert_document(
    conn: sqlite3.Connection,
    trip_id: int,
    source_type: str,
    filename: str | None,
    raw_text: str | None,
) -> int:
    cur = conn.execute(
        "INSERT INTO documents (trip_id, source_type, filename, raw_text) VALUES (?, ?, ?, ?)",
        (trip_id, source_type, filename, raw_text),
    )
    return cur.lastrowid  # type: ignore[return-value]


# ---- events ----------------------------------------------------------------

def insert_event(
    conn: sqlite3.Connection, trip_id: int, document_id: int | None, data: dict[str, Any]
) -> dict[str, Any]:
    values = {k: data.get(k) for k in EVENT_FIELDS}
    values["booking_code_verified"] = int(bool(values["booking_code_verified"]))
    values["summary"] = values["summary"] or ""
    cols = ", ".join(("trip_id", "document_id", *values))
    marks = ", ".join("?" * (len(values) + 2))
    cur = conn.execute(
        f"INSERT INTO events ({cols}) VALUES ({marks})",
        (trip_id, document_id, *values.values()),
    )
    return get_event(conn, cur.lastrowid)  # type: ignore[return-value,arg-type]


def get_event(conn: sqlite3.Connection, event_id: int) -> dict[str, Any] | None:
    return _one(conn.execute("SELECT * FROM events WHERE id = ?", (event_id,)).fetchone())


def list_events(conn: sqlite3.Connection, trip_id: int) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT * FROM events WHERE trip_id = ? ORDER BY start_at IS NULL, start_at, id",
        (trip_id,),
    )
    return [dict(r) for r in rows]


def update_event(
    conn: sqlite3.Connection, event_id: int, changes: dict[str, Any]
) -> dict[str, Any] | None:
    changes = {k: v for k, v in changes.items() if k in EVENT_FIELDS}
    if "booking_code_verified" in changes:
        changes["booking_code_verified"] = int(bool(changes["booking_code_verified"]))
    if changes:
        sets = ", ".join(f"{k} = ?" for k in changes)
        conn.execute(
            f"UPDATE events SET {sets}, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') "
            "WHERE id = ?",
            (*changes.values(), event_id),
        )
    return get_event(conn, event_id)


def delete_event(conn: sqlite3.Connection, event_id: int) -> bool:
    return conn.execute("DELETE FROM events WHERE id = ?", (event_id,)).rowcount > 0
