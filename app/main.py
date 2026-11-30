import hmac
import io
import json
import logging
import sqlite3
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Annotated, Any
from zoneinfo import ZoneInfo

from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pypdf import PdfReader

from app import ai_service, db
from app.ai_service import AIError, AIUnavailable
from app.config import get_settings
from app.schemas import AskIn, AskOut, Event, EventPatch, IngestOut, Trip, TripIn
from app.verify import code_in_text

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

MAX_TEXT_CHARS = 200_000


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    db.init_db(get_settings().db_path)
    yield


app = FastAPI(title="Travel Hub", lifespan=lifespan)


@app.middleware("http")
async def require_token(request: Request, call_next):
    """選用的第二道防線；主要的存取控制建議交給 Tailscale / Cloudflare Access。"""
    token = get_settings().app_token
    path = request.url.path
    if token and path.startswith("/api/") and path != "/api/health":
        given = request.headers.get("authorization", "").encode()
        if not hmac.compare_digest(given, f"Bearer {token}".encode()):
            return JSONResponse({"detail": "unauthorized"}, status_code=401)
    return await call_next(request)


def get_conn() -> Iterator[sqlite3.Connection]:
    conn = db.connect(get_settings().db_path)
    try:
        yield conn
    finally:
        conn.close()


Conn = Annotated[sqlite3.Connection, Depends(get_conn)]


def _trip_or_404(conn: sqlite3.Connection, trip_id: int) -> dict[str, Any]:
    trip = db.get_trip(conn, trip_id)
    if trip is None:
        raise HTTPException(404, "找不到這趟旅程")
    return trip


def _ai_http_error(exc: Exception) -> HTTPException:
    if isinstance(exc, AIUnavailable):
        return HTTPException(503, "AI 未設定（缺少 GEMINI_API_KEY）")
    return HTTPException(502, str(exc))


async def _read_upload(file: UploadFile) -> bytes:
    limit = get_settings().max_upload_mb * 1024 * 1024
    data = await file.read(limit + 1)
    if len(data) > limit:
        raise HTTPException(413, f"檔案超過 {get_settings().max_upload_mb} MB")
    return data


async def _prepare_image(data: bytes) -> bytes:
    try:
        return await run_in_threadpool(ai_service.prepare_image, data)
    except Exception as exc:
        raise HTTPException(415, "無法讀取這張圖片") from exc


def _pdf_text(data: bytes) -> str | None:
    try:
        reader = PdfReader(io.BytesIO(data))
        text = "\n".join(page.extract_text() or "" for page in reader.pages).strip()
        return text or None  # 掃描檔沒有文字層 → None，代號會標成待確認
    except Exception:
        logger.warning("PDF 文字抽取失敗", exc_info=True)
        return None


# ---- routes ----------------------------------------------------------------

@app.get("/api/health")
def health() -> dict[str, bool]:
    return {"ok": True, "ai": bool(get_settings().gemini_api_key)}


@app.get("/api/trips", response_model=list[Trip])
def list_trips(conn: Conn):
    return db.list_trips(conn)


@app.post("/api/trips", response_model=Trip, status_code=201)
def create_trip(body: TripIn, conn: Conn):
    trip = db.create_trip(conn, body.name.strip(), body.timezone)
    conn.commit()
    return trip


@app.get("/api/trips/{trip_id}/events", response_model=list[Event])
def list_events(trip_id: int, conn: Conn):
    _trip_or_404(conn, trip_id)
    return db.list_events(conn, trip_id)


@app.post("/api/trips/{trip_id}/ingest", response_model=IngestOut, status_code=201)
async def ingest(
    trip_id: int,
    conn: Conn,
    text: Annotated[str | None, Form()] = None,
    file: Annotated[UploadFile | None, File()] = None,
):
    trip = _trip_or_404(conn, trip_id)
    kwargs: dict[str, Any] = {}
    filename: str | None = None

    if file is not None and file.filename:
        data = await _read_upload(file)
        filename = file.filename
        ctype, name = (file.content_type or "").lower(), filename.lower()
        if ctype == "application/pdf" or name.endswith(".pdf"):
            source_type, raw_text = "pdf", _pdf_text(data)
            kwargs["pdf"] = data
        elif ctype.startswith("image/") or name.endswith((".heic", ".heif")):
            source_type, raw_text = "image", None  # 沒有原文可比對 → 代號一律待確認
            kwargs["image"] = await _prepare_image(data)
        else:
            source_type, raw_text = "text", data.decode("utf-8", errors="replace")
            kwargs["text"] = raw_text
    elif text and text.strip():
        source_type, raw_text = "text", text.strip()
        kwargs["text"] = raw_text
    else:
        raise HTTPException(422, "請貼上文字或上傳檔案")

    if raw_text and len(raw_text) > MAX_TEXT_CHARS:
        raise HTTPException(413, "內容太長，請只貼上確認信的主要部分")

    today = datetime.now(ZoneInfo(trip["timezone"])).date().isoformat()
    try:
        extracted = await ai_service.extract_events(
            today=today, default_tz=trip["timezone"], **kwargs
        )
    except (AIUnavailable, AIError) as exc:
        raise _ai_http_error(exc) from exc
    if not extracted:
        raise HTTPException(422, "沒有從內容中找到行程資訊")

    doc_id = db.insert_document(conn, trip_id, source_type, filename, raw_text)
    events = [
        db.insert_event(
            conn,
            trip_id,
            doc_id,
            {**e, "booking_code_verified": code_in_text(e["booking_code"], raw_text)},
        )
        for e in extracted
    ]
    conn.commit()
    return {"document_id": doc_id, "events": events}


@app.patch("/api/events/{event_id}", response_model=Event)
def update_event(event_id: int, body: EventPatch, conn: Conn):
    if db.get_event(conn, event_id) is None:
        raise HTTPException(404, "找不到這筆行程")
    changes = body.model_dump(exclude_unset=True)
    # 使用者親手改的代號就視為已確認
    if "booking_code" in changes and "booking_code_verified" not in changes:
        changes["booking_code_verified"] = True
    event = db.update_event(conn, event_id, changes)
    conn.commit()
    return event


@app.delete("/api/events/{event_id}", status_code=204)
def delete_event(event_id: int, conn: Conn):
    if not db.delete_event(conn, event_id):
        raise HTTPException(404, "找不到這筆行程")
    conn.commit()
    return Response(status_code=204)


@app.post("/api/trips/{trip_id}/ask", response_model=AskOut)
async def ask(trip_id: int, body: AskIn, conn: Conn):
    trip = _trip_or_404(conn, trip_id)
    events = db.list_events(conn, trip_id)
    try:
        result = await ai_service.answer_question(trip, events, body.question)
    except (AIUnavailable, AIError) as exc:
        raise _ai_http_error(exc) from exc
    # 卡片內容（尤其是代號）一律取自資料庫，不採用模型轉述的版本
    by_id = {e["id"]: e for e in events}
    cited = [by_id[i] for i in dict.fromkeys(result.event_ids) if i in by_id]
    return {"answer": result.answer, "events": cited}


@app.post("/api/menu")
async def analyze_menu(
    image: Annotated[UploadFile, File()],
    note: Annotated[str, Form(max_length=300)] = "",
):
    """回傳 application/x-ndjson：rule… → item… → suggestion → done（或 error）。"""
    try:
        ai_service.ensure_available()
    except AIUnavailable as exc:
        raise _ai_http_error(exc) from exc
    jpeg = await _prepare_image(await _read_upload(image))

    async def lines() -> AsyncIterator[str]:
        try:
            async for item in ai_service.analyze_menu_stream(jpeg, note):
                yield json.dumps(item, ensure_ascii=False) + "\n"
            yield '{"type":"done"}\n'
        except Exception:
            logger.exception("menu stream failed")
            yield json.dumps({"type": "error", "message": "菜單解析失敗，請重試"}, ensure_ascii=False) + "\n"

    return StreamingResponse(
        lines(),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


# ---- 前端靜態檔（Docker 映像內為 /srv/static） --------------------------------

_static = get_settings().static_dir
if _static.is_dir():
    app.mount("/", StaticFiles(directory=_static, html=True), name="static")
