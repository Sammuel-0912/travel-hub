import asyncio
import io
import logging
import re
import unicodedata
from collections.abc import AsyncIterator, Sequence
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

import pillow_heif
from google import genai
from google.genai import errors, types
from PIL import Image, ImageOps
from pydantic import ValidationError

from app.config import get_settings
from app.schemas import CATEGORIES, AskAnswer, ExtractionResult, menu_line_adapter

pillow_heif.register_heif_opener()  # 讓 Pillow 能開 iPhone 的 HEIC
logger = logging.getLogger(__name__)

WEEKDAYS = "一二三四五六日"


class AIUnavailable(RuntimeError):
    """沒有設定 API key。"""


class AIError(RuntimeError):
    """模型呼叫失敗或回傳格式不對。"""


_client: genai.Client | None = None


def get_client() -> genai.Client:
    global _client
    if _client is None:
        key = get_settings().gemini_api_key
        if not key:
            raise AIUnavailable("GEMINI_API_KEY 未設定")
        _client = genai.Client(api_key=key)
    return _client


def ensure_available() -> None:
    get_client()


# ---- 模型備援：尖峰時段 Gemini 常回 503 或卡住，逾時／滿載就改用備援模型 -----------

RETRYABLE = {429, 500, 503, 504}
# 實測正常值：文字約 1 秒、菜單第一行約 1.5 秒；超過這個時間視為滿載
TEXT_TIMEOUT_S = 15
MENU_FIRST_CHUNK_TIMEOUT_S = 10


def _is_overloaded(exc: BaseException) -> bool:
    if isinstance(exc, TimeoutError):
        return True
    return isinstance(exc, errors.APIError) and exc.code in RETRYABLE


def _with_thinking(config: types.GenerateContentConfig) -> types.GenerateContentConfig:
    """思考階段是延遲主因（菜單：預設 10 秒 → low 1.5 秒），統一降低。"""
    level = get_settings().thinking_level
    if not level or config.thinking_config is not None:
        return config
    return config.model_copy(update={"thinking_config": types.ThinkingConfig(thinking_level=level)})


def _log_fallback(model: str, exc: BaseException, nxt: str) -> None:
    reason = "逾時" if isinstance(exc, TimeoutError) else getattr(exc, "code", type(exc).__name__)
    logger.warning("%s 無法使用（%s），改用 %s", model, reason, nxt)


def _models(kind: str) -> list[str]:
    s = get_settings()
    primary, fallback = (s.model_vision, s.model_vision_fallback) if kind == "vision" else (s.model_text, s.model_text_fallback)
    return [primary] + ([fallback] if fallback and fallback != primary else [])


async def _generate(
    kind: str, *, contents: Any, config: types.GenerateContentConfig
) -> types.GenerateContentResponse:
    models = _models(kind)
    config = _with_thinking(config)
    for i, model in enumerate(models):
        try:
            return await asyncio.wait_for(
                get_client().aio.models.generate_content(model=model, contents=contents, config=config),
                TEXT_TIMEOUT_S,
            )
        except Exception as exc:
            if not _is_overloaded(exc) or i == len(models) - 1:
                raise
            _log_fallback(model, exc, models[i + 1])
    raise AssertionError("unreachable")


# ---- 圖片前處理 ----------------------------------------------------------------

def prepare_image(data: bytes, max_size: int = 1280, quality: int = 80) -> bytes:
    """轉正、縮圖、轉 JPEG。前端通常已壓過，這裡是 HEIC／未壓縮原圖的保底。

    無法辨識的檔案會丟 PIL.UnidentifiedImageError（ValueError 的子類）。
    """
    with Image.open(io.BytesIO(data)) as src:
        img = ImageOps.exif_transpose(src).convert("RGB")
    img.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=quality, optimize=True)
    return buf.getvalue()


# ---- 行程萃取 ------------------------------------------------------------------

EXTRACT_PROMPT = """你是旅遊行程整理助理。從使用者提供的訂位確認信／電子票券／行程資料中，萃取出「每一筆」獨立的行程事件。
規則：
- 一份資料可能包含多筆：來回機票拆成去程、回程兩筆；多段轉乘每段一筆；同一間飯店連住只算一筆（入住到退房）。
- 時間一律使用當地時間。原文沒寫年份時，以今天 {today} 為基準，推斷最近的未來日期。
- 預設時區為 {tz}；若地點明顯在其他時區（例如從台北出發的航班），請改用該地時區。
- booking_code 必須逐字照抄原文；找不到就填 null，不可編造。
- title、summary 一律用繁體中文撰寫，注意事項也要翻成中文；店名、站名、飯店名保留原文漢字寫法，不要轉成羅馬拼音。
- 忽略廣告、會員優惠、推銷內容與退訂說明以外的制式條款。
- 完全沒有行程資訊時回傳空的 events 陣列。"""

_DT = re.compile(r"^(\d{4}-\d{2}-\d{2})(?:[T ](\d{1,2}):(\d{2}))?")


def _norm_dt(value: str | None) -> str | None:
    """統一成 'YYYY-MM-DD' 或 'YYYY-MM-DDTHH:MM'，看不懂就丟掉。"""
    if not value:
        return None
    m = _DT.match(value.strip())
    if not m:
        return None
    date, hh, mm = m.groups()
    return f"{date}T{int(hh):02d}:{mm}" if hh else date


def _norm_tz(value: str | None) -> str | None:
    if not value:
        return None
    try:
        ZoneInfo(value)
        return value
    except Exception:
        return None


def _clean_event(raw: dict[str, Any], default_tz: str) -> dict[str, Any]:
    category = (raw.get("category") or "").strip().lower()
    tz = _norm_tz(raw.get("timezone")) or default_tz
    end_tz = _norm_tz(raw.get("end_timezone"))
    # 全形轉半形（Ｋ２６－０８３１４ → K26-08314），方便複製貼上；比對原文時另做正規化
    code = unicodedata.normalize("NFKC", raw.get("booking_code") or "").strip() or None
    return {
        "category": category if category in CATEGORIES else "other",
        "title": (raw.get("title") or "").strip() or "未命名行程",
        "start_at": _norm_dt(raw.get("start_at")),
        "end_at": _norm_dt(raw.get("end_at")),
        "timezone": tz,
        "end_timezone": end_tz if end_tz != tz else None,
        "location": (raw.get("location") or "").strip() or None,
        "booking_code": code,
        "summary": (raw.get("summary") or "").strip(),
    }


async def extract_events(
    *,
    today: str,
    default_tz: str,
    text: str | None = None,
    pdf: bytes | None = None,
    image: bytes | None = None,
) -> list[dict[str, Any]]:
    get_client()
    prompt = EXTRACT_PROMPT.replace("{today}", today).replace("{tz}", default_tz)

    contents: list[Any] = [prompt]
    if pdf is not None:
        contents.append(types.Part.from_bytes(data=pdf, mime_type="application/pdf"))
    if image is not None:
        contents.append(types.Part.from_bytes(data=image, mime_type="image/jpeg"))
    if text:
        contents.append(f"--- 資料開始 ---\n{text}\n--- 資料結束 ---")

    try:
        resp = await _generate(
            "vision" if image is not None else "text",
            contents=contents,
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=ExtractionResult,
                temperature=0,
            ),
        )
        result = ExtractionResult.model_validate_json(resp.text or "")
    except (ValidationError, ValueError) as exc:
        raise AIError(f"模型回傳格式錯誤：{exc}") from exc
    except Exception as exc:
        logger.exception("extract_events failed")
        raise AIError(f"模型呼叫失敗：{exc}") from exc

    return [_clean_event(e.model_dump(), default_tz) for e in result.events]


# ---- 行程問答（整趟行程塞進 context，不做 RAG） --------------------------------

ASK_SYSTEM = """你是使用者的私人旅遊行程助理，只根據提供的「行程資料」回答。
- 用繁體中文，簡短直接：先給答案（時間、班次、地點、預約代號），再補充必要提醒（例如提早到站、退房時間）。
- 「今天／明天／待會／下一個」一律以「現在時間」換算。
- 資料裡沒有的就明說查不到，不要猜測或編造。
- 預約代號照資料原樣寫出。
- event_ids 列出回答時用到的行程編號。"""


def _format_event(e: dict[str, Any]) -> str:
    parts = [f"#{e['id']}", e["category"], e["title"]]
    when = e["start_at"] or "日期未定"
    if e["end_at"]:
        when += f" ～ {e['end_at']}"
        if e.get("end_timezone"):
            when += f"（{e['end_timezone']}）"
    parts.append(f"時間 {when}（{e['timezone'] or '時區未定'}）")
    if e["location"]:
        parts.append(f"地點 {e['location']}")
    if e["booking_code"]:
        parts.append(f"代號 {e['booking_code']}")
    if e["summary"]:
        parts.append(f"摘要 {e['summary']}")
    return "｜".join(parts)


def build_ask_context(trip: dict[str, Any], events: Sequence[dict[str, Any]], now: datetime) -> str:
    lines = "\n".join(_format_event(e) for e in events) or "（尚無任何行程）"
    return (
        f"現在時間：{now:%Y-%m-%d %H:%M}（星期{WEEKDAYS[now.weekday()]}，{trip['timezone']}）\n"
        f"旅程：{trip['name']}\n\n行程資料：\n{lines}"
    )


async def answer_question(
    trip: dict[str, Any], events: Sequence[dict[str, Any]], question: str
) -> AskAnswer:
    get_client()
    now = datetime.now(ZoneInfo(trip["timezone"]))
    try:
        resp = await _generate(
            "text",
            contents=[build_ask_context(trip, events, now), f"問題：{question}"],
            config=types.GenerateContentConfig(
                system_instruction=ASK_SYSTEM,
                response_mime_type="application/json",
                response_schema=AskAnswer,
                temperature=0.2,
            ),
        )
        return AskAnswer.model_validate_json(resp.text or "")
    except (ValidationError, ValueError) as exc:
        raise AIError(f"模型回傳格式錯誤：{exc}") from exc
    except Exception as exc:
        logger.exception("answer_question failed")
        raise AIError(f"模型呼叫失敗：{exc}") from exc


# ---- 菜單解析（JSON Lines 串流，邊生成邊顯示） ----------------------------------

MENU_PROMPT = """你是精通日本飲食文化（居酒屋、料亭、拉麵、壽司、燒肉、咖啡廳）的美食嚮導，請解析這張菜單照片。

輸出格式：JSON Lines —— 每一行是一個獨立完整的 JSON 物件。不要任何說明文字、不要 markdown 程式碼框、不要包成陣列。
依照以下順序輸出：
1. 點餐規則（0 到多行）：{"type":"rule","text":"..."}
   特別留意角落小字：お通し／席料（小菜費、座位費）、ワンドリンク制（低消一杯飲料）、時間制、ラストオーダー、套餐限制、服務費、只收現金等。
2. 每道菜一行：{"type":"item","original_name":"日文原名","translated_name":"繁體中文名","category":"前菜|刺身|燒物|炸物|煮物|主食|麵類|甜點|酒水|飲料|其他","price":"¥680 或 null","tax":"税込|税抜|null","description":"食材、部位、烹調方式的白話說明","dietary":["生食","豬肉","牛肉","海鮮","酒精","辣"],"is_recommended":false}
   dietary 只列適用的項目；看不清楚的字依上下文推測，並在 description 註明「推測」。
   is_recommended 只在店家標示招牌／おすすめ，或是在地特色時填 true。
3. 最後一行：{"type":"suggestion","text":"依使用者需求給的點餐搭配建議（主菜與配菜、酒水平衡、大約總價）"}

使用者需求：{note}"""


def parse_menu_line(line: str) -> dict[str, Any] | None:
    line = line.strip().rstrip(",")
    if not line.startswith("{"):
        return None  # 模型偶爾會吐 ``` 或空行
    try:
        return menu_line_adapter.validate_json(line).model_dump()
    except ValidationError:
        logger.warning("無法解析的菜單行：%s", line[:200])
        return None


async def analyze_menu_stream(image_jpeg: bytes, note: str) -> AsyncIterator[dict[str, Any]]:
    client = get_client()
    prompt = MENU_PROMPT.replace("{note}", note.strip() or "無特別需求，以 2 人份估算")
    contents = [types.Part.from_bytes(data=image_jpeg, mime_type="image/jpeg"), prompt]
    config = _with_thinking(types.GenerateContentConfig(temperature=0.2))

    async def open_stream(model: str) -> tuple[Any, AsyncIterator[Any]]:
        stream = await client.aio.models.generate_content_stream(model=model, contents=contents, config=config)
        it = aiter(stream)
        return await anext(it), it

    async def chunks(first: Any, rest: AsyncIterator[Any]) -> AsyncIterator[Any]:
        yield first
        async for c in rest:
            yield c

    models = _models("vision")
    for i, model in enumerate(models):
        yielded = False
        try:
            # 等第一個 chunk 設上限：模型卡住時（實測曾卡 6 分鐘）及早換備援
            first, rest = await asyncio.wait_for(open_stream(model), MENU_FIRST_CHUNK_TIMEOUT_S)
            buf = ""
            async for chunk in chunks(first, rest):
                buf += chunk.text or ""
                while "\n" in buf:
                    line, buf = buf.split("\n", 1)
                    if (item := parse_menu_line(line)) is not None:
                        yielded = True
                        yield item
            if (item := parse_menu_line(buf)) is not None:
                yield item
            return
        except Exception as exc:
            # 已經開始輸出就不能換模型重來（前端會重複顯示），直接報錯
            if yielded or not _is_overloaded(exc) or i == len(models) - 1:
                raise
            _log_fallback(model, exc, models[i + 1])
