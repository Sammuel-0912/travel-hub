import io
import json

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import ai_service
from app.config import get_settings
from app.schemas import AskAnswer
from app.verify import code_in_text

EMAIL = """近畿日本鉄道 特急券のご予約確認
予約番号：ＫＮ－４８２９１７
12月3日 大阪難波 9:10発 → 伊勢市 10:52着 しまかぜ 3号車 5A,5B
"""


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("DB_PATH", str(tmp_path / "test.db"))
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    monkeypatch.delenv("APP_TOKEN", raising=False)
    get_settings.cache_clear()
    from app.main import app

    with TestClient(app) as c:
        yield c
    get_settings.cache_clear()


@pytest.fixture
def trip_id(client):
    return client.post("/api/trips", json={"name": "伊勢志摩", "timezone": "Asia/Tokyo"}).json()["id"]


def test_code_in_text_handles_fullwidth_and_separators():
    assert code_in_text("KN482917", EMAIL)
    assert code_in_text("kn-482917", EMAIL)
    assert not code_in_text("KN482918", EMAIL)
    assert not code_in_text("KN", EMAIL)  # 太短不算
    assert not code_in_text("ABC123", None)


def test_ingest_marks_hallucinated_codes_unverified(client, trip_id, monkeypatch):
    async def fake_extract(**kwargs):
        assert kwargs["text"].startswith("近畿日本鉄道")
        assert kwargs["default_tz"] == "Asia/Tokyo"
        base = dict(end_at=None, timezone="Asia/Tokyo", end_timezone=None, location=None, summary="")
        return [
            {**base, "category": "train", "title": "近鐵特急 しまかぜ", "start_at": "2026-12-03T09:10",
             "booking_code": "KN-482917"},
            {**base, "category": "hotel", "title": "幻覺飯店", "start_at": "2026-12-02",
             "booking_code": "ZZ9999"},
        ]

    monkeypatch.setattr(ai_service, "extract_events", fake_extract)
    r = client.post(f"/api/trips/{trip_id}/ingest", data={"text": EMAIL})
    assert r.status_code == 201, r.text
    verified = {e["title"]: e["booking_code_verified"] for e in r.json()["events"]}
    assert verified == {"近鐵特急 しまかぜ": True, "幻覺飯店": False}

    events = client.get(f"/api/trips/{trip_id}/events").json()
    assert [e["start_at"] for e in events] == ["2026-12-02", "2026-12-03T09:10"]

    # 使用者手動修正代號 → 視為已確認
    hotel = events[0]
    r = client.patch(f"/api/events/{hotel['id']}", json={"booking_code": "HT1234"})
    assert r.json()["booking_code_verified"] is True

    assert client.delete(f"/api/events/{hotel['id']}").status_code == 204
    assert len(client.get(f"/api/trips/{trip_id}/events").json()) == 1


def test_ingest_requires_content(client, trip_id):
    assert client.post(f"/api/trips/{trip_id}/ingest", data={"text": "  "}).status_code == 422


def test_ask_returns_db_cards_and_drops_unknown_ids(client, trip_id, monkeypatch):
    async def fake_extract(**kwargs):
        return [{"category": "train", "title": "特急", "start_at": "2026-12-03T09:10", "end_at": None,
                 "timezone": "Asia/Tokyo", "end_timezone": None, "location": None,
                 "booking_code": "KN482917", "summary": ""}]

    monkeypatch.setattr(ai_service, "extract_events", fake_extract)
    event_id = client.post(f"/api/trips/{trip_id}/ingest", data={"text": EMAIL}).json()["events"][0]["id"]

    async def fake_answer(trip, events, question):
        return AskAnswer(answer="明天 9:10 的しまかぜ", event_ids=[event_id, 999, event_id])

    monkeypatch.setattr(ai_service, "answer_question", fake_answer)
    r = client.post(f"/api/trips/{trip_id}/ask", json={"question": "明天幾點的特急？"})
    body = r.json()
    assert [e["id"] for e in body["events"]] == [event_id]
    assert body["events"][0]["booking_code"] == "KN482917"


def test_token_required_when_configured(client, monkeypatch):
    monkeypatch.setenv("APP_TOKEN", "s3cret")
    get_settings.cache_clear()
    assert client.get("/api/trips").status_code == 401
    assert client.get("/api/trips", headers={"Authorization": "Bearer s3cret"}).status_code == 200
    assert client.get("/api/health").status_code == 200


def test_menu_streams_ndjson(client, monkeypatch):
    async def fake_stream(jpeg, note):
        assert jpeg[:2] == b"\xff\xd8"  # 已轉成 JPEG
        yield {"type": "rule", "text": "お通し ¥500"}
        yield {"type": "item", "original_name": "砂肝", "translated_name": "雞胗"}

    monkeypatch.setattr(ai_service, "analyze_menu_stream", fake_stream)
    png = io.BytesIO()
    Image.new("RGB", (3000, 2000), "white").save(png, format="PNG")
    r = client.post("/api/menu", files={"image": ("m.png", png.getvalue(), "image/png")}, data={"note": "2人"})
    lines = [json.loads(line) for line in r.text.splitlines()]
    assert [x["type"] for x in lines] == ["rule", "item", "done"]


def test_parse_menu_line_tolerates_noise():
    assert ai_service.parse_menu_line("```json") is None
    assert ai_service.parse_menu_line('{"type":"rule","text":"現金のみ"},')["text"] == "現金のみ"
    item = ai_service.parse_menu_line('{"type":"item","original_name":"刺身盛り","translated_name":"生魚片拼盤"}')
    assert item["dietary"] == [] and item["is_recommended"] is False
    assert ai_service.parse_menu_line('{"type":"unknown"}') is None


def test_prepare_image_resizes():
    buf = io.BytesIO()
    Image.new("RGB", (4000, 3000), "red").save(buf, format="PNG")
    out = Image.open(io.BytesIO(ai_service.prepare_image(buf.getvalue())))
    assert out.format == "JPEG" and max(out.size) == 1280


def test_clean_event_normalizes_model_output():
    e = ai_service._clean_event(
        {"category": "Flight", "title": " CI156 ", "start_at": "2026-12-01 8:30:00", "end_at": "2026-12-01T12:45",
         "timezone": "Asia/Taipei", "end_timezone": "Asia/Tokyo", "booking_code": " ", "summary": None},
        "Asia/Tokyo",
    )
    assert e["category"] == "flight" and e["title"] == "CI156"
    assert e["start_at"] == "2026-12-01T08:30" and e["end_timezone"] == "Asia/Tokyo"
    assert e["booking_code"] is None
    bad = ai_service._clean_event({"category": "spaceship", "timezone": "Mars/Base"}, "Asia/Tokyo")
    assert bad["category"] == "other" and bad["timezone"] == "Asia/Tokyo"


class _FakeModels:
    """依序回傳／丟出預先排好的結果，並記錄用了哪些模型。"""

    def __init__(self, outcomes):
        self.outcomes = list(outcomes)
        self.calls = []

    async def generate_content(self, *, model, **_):
        self.calls.append(model)
        out = self.outcomes.pop(0)
        if isinstance(out, Exception):
            raise out
        return type("Resp", (), {"text": out})()

    async def generate_content_stream(self, *, model, **_):
        self.calls.append(model)
        out = self.outcomes.pop(0)
        if isinstance(out, Exception):
            raise out

        async def gen():
            for piece in out:
                yield type("Chunk", (), {"text": piece})()

        return gen()


def _overloaded():
    from google.genai import errors

    return errors.ServerError(503, {"error": {"code": 503, "message": "high demand", "status": "UNAVAILABLE"}})


@pytest.fixture
def fake_models(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "x")
    monkeypatch.setenv("GEMINI_MODEL_TEXT", "primary")
    monkeypatch.setenv("GEMINI_MODEL_TEXT_FALLBACK", "backup")
    monkeypatch.setenv("GEMINI_MODEL_VISION", "v-primary")
    monkeypatch.setenv("GEMINI_MODEL_VISION_FALLBACK", "v-backup")
    get_settings.cache_clear()

    def install(outcomes):
        models = _FakeModels(outcomes)
        fake = type("C", (), {"aio": type("A", (), {"models": models})()})()
        monkeypatch.setattr(ai_service, "_client", fake)
        return models

    yield install
    get_settings.cache_clear()


def test_falls_back_when_primary_overloaded(fake_models):
    import asyncio

    models = fake_models([_overloaded(), '{"answer":"ok","event_ids":[]}'])
    trip = {"name": "t", "timezone": "Asia/Tokyo"}
    result = asyncio.run(ai_service.answer_question(trip, [], "?"))
    assert result.answer == "ok" and models.calls == ["primary", "backup"]


def test_non_overload_errors_do_not_fall_back(fake_models):
    import asyncio

    from google.genai import errors

    models = fake_models([errors.ClientError(400, {"error": {"code": 400, "message": "bad"}})])
    with pytest.raises(ai_service.AIError):
        asyncio.run(ai_service.answer_question({"name": "t", "timezone": "Asia/Tokyo"}, [], "?"))
    assert models.calls == ["primary"]


def test_menu_stream_falls_back_before_first_line(fake_models):
    import asyncio

    models = fake_models([_overloaded(), ['{"type":"rule","text":"お通し"}\n{"type":"sugg', 'estion","text":"x"}']])

    async def collect():
        return [x async for x in ai_service.analyze_menu_stream(b"jpeg", "")]

    assert [x["type"] for x in asyncio.run(collect())] == ["rule", "suggestion"]
    assert models.calls == ["v-primary", "v-backup"]


def test_booking_code_stored_half_width():
    e = ai_service._clean_event({"category": "train", "booking_code": "Ｋ２６－０８３１４"}, "Asia/Tokyo")
    assert e["booking_code"] == "K26-08314"


def test_menu_stream_falls_back_when_primary_hangs(fake_models, monkeypatch):
    import asyncio


    models = fake_models([None, ['{"type":"rule","text":"現金のみ"}']])
    orig = models.generate_content_stream

    async def maybe_hang(*, model, **kw):
        if model == "v-primary":
            models.calls.append(model)
            models.outcomes.pop(0)
            await asyncio.sleep(60)  # 模擬模型卡住
        return await orig(model=model, **kw)

    monkeypatch.setattr(models, "generate_content_stream", maybe_hang)
    monkeypatch.setattr(ai_service, "MENU_FIRST_CHUNK_TIMEOUT_S", 0.05)

    async def collect():
        return [x async for x in ai_service.analyze_menu_stream(b"jpeg", "")]

    assert [x["text"] for x in asyncio.run(collect())] == ["現金のみ"]
    assert models.calls == ["v-primary", "v-backup"]


def test_thinking_level_applied(fake_models, monkeypatch):
    from google.genai import types

    monkeypatch.setenv("GEMINI_THINKING_LEVEL", "low")
    get_settings.cache_clear()
    cfg = ai_service._with_thinking(types.GenerateContentConfig(temperature=0))
    assert cfg.thinking_config.thinking_level == types.ThinkingLevel.LOW
