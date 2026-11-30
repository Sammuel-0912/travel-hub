import os
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    db_path: Path
    static_dir: Path
    gemini_api_key: str | None
    # 可用模型：uv run python -c "from google import genai; [print(m.name) for m in genai.Client().models.list()]"
    model_text: str
    model_vision: str
    # 主模型 503／429（尖峰滿載）時自動改用的備援模型；留空停用
    model_text_fallback: str | None
    model_vision_fallback: str | None
    thinking_level: str | None  # minimal/low/medium/high；留空用模型預設
    app_token: str | None
    max_upload_mb: int


@lru_cache
def get_settings() -> Settings:
    return Settings(
        db_path=Path(os.getenv("DB_PATH", "data/travel.db")),
        static_dir=Path(os.getenv("STATIC_DIR", "frontend/dist")),
        gemini_api_key=os.getenv("GEMINI_API_KEY") or None,
        model_text=os.getenv("GEMINI_MODEL_TEXT", "gemini-3.5-flash-lite"),
        model_vision=os.getenv("GEMINI_MODEL_VISION", "gemini-3.5-flash"),
        model_text_fallback=os.getenv("GEMINI_MODEL_TEXT_FALLBACK", "gemini-3.1-flash-lite") or None,
        model_vision_fallback=os.getenv("GEMINI_MODEL_VISION_FALLBACK", "gemini-3.5-flash-lite") or None,
        thinking_level=os.getenv("GEMINI_THINKING_LEVEL", "low") or None,
        app_token=os.getenv("APP_TOKEN") or None,
        max_upload_mb=int(os.getenv("MAX_UPLOAD_MB", "15")),
    )
