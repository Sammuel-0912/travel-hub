from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field, TypeAdapter, field_validator

CATEGORIES = ("flight", "train", "bus", "hotel", "restaurant", "activity", "other")


def _check_tz(value: str | None) -> str | None:
    if value is not None:
        try:
            ZoneInfo(value)
        except Exception as exc:  # ZoneInfoNotFoundError / ValueError
            raise ValueError(f"未知的時區：{value}") from exc
    return value


# ---- 給 Gemini 的結構化輸出 schema -------------------------------------------

class ExtractedEvent(BaseModel):
    category: str = Field(description="flight / train / bus / hotel / restaurant / activity / other 其中之一")
    title: str = Field(description="簡短標題，例如「近鐵特急 難波→伊勢市」「東橫INN 京都四條烏丸」")
    start_at: str | None = Field(
        description="開始時間（當地時間）YYYY-MM-DDTHH:MM；只知道日期填 YYYY-MM-DD；未知填 null。飯店填入住時間"
    )
    end_at: str | None = Field(
        description="結束時間，格式同上。航班填抵達時間（抵達地當地時間），飯店填退房時間；未知填 null"
    )
    timezone: str | None = Field(description="start_at 的 IANA 時區，例如 Asia/Tokyo、Asia/Taipei")
    end_timezone: str | None = Field(description="end_at 的 IANA 時區；與 timezone 相同則填 null")
    location: str | None = Field(description="地點或地址；交通類填「出發站 → 抵達站」")
    booking_code: str | None = Field(
        description="預約代號／確認碼／票號，必須從原文逐字照抄；原文沒有就填 null，絕對不可自行編造"
    )
    summary: str = Field(
        description="繁體中文精煉摘要：班次、車廂座位、人數、房型、餐點方案、取消期限、注意事項"
    )


class ExtractionResult(BaseModel):
    events: list[ExtractedEvent]


class AskAnswer(BaseModel):
    answer: str = Field(description="給使用者的回答，繁體中文，先講結論")
    event_ids: list[int] = Field(description="回答時引用到的行程編號（資料中 # 後的數字）")


# ---- 菜單串流（JSON Lines，一行一個物件） ----------------------------------------

class MenuRule(BaseModel):
    type: Literal["rule"]
    text: str


class MenuItem(BaseModel):
    type: Literal["item"]
    original_name: str
    translated_name: str
    category: str = "其他"
    price: str | None = None
    tax: str | None = None  # 税込 / 税抜
    description: str = ""
    dietary: list[str] = []
    is_recommended: bool = False


class MenuSuggestion(BaseModel):
    type: Literal["suggestion"]
    text: str


MenuLine = Annotated[MenuRule | MenuItem | MenuSuggestion, Field(discriminator="type")]
menu_line_adapter: TypeAdapter[MenuRule | MenuItem | MenuSuggestion] = TypeAdapter(MenuLine)


# ---- API 輸入輸出 -------------------------------------------------------------

class TripIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    timezone: str = "Asia/Tokyo"

    _tz = field_validator("timezone")(_check_tz)


class Trip(BaseModel):
    id: int
    name: str
    timezone: str
    created_at: str


class Event(BaseModel):
    id: int
    trip_id: int
    document_id: int | None
    category: str
    title: str
    start_at: str | None
    end_at: str | None
    timezone: str | None
    end_timezone: str | None
    location: str | None
    booking_code: str | None
    booking_code_verified: bool
    summary: str
    updated_at: str


class EventPatch(BaseModel):
    category: Literal[CATEGORIES] | None = None  # type: ignore[valid-type]
    title: str | None = Field(default=None, min_length=1)
    start_at: str | None = None
    end_at: str | None = None
    timezone: str | None = None
    end_timezone: str | None = None
    location: str | None = None
    booking_code: str | None = None
    booking_code_verified: bool | None = None
    summary: str | None = None

    _tz = field_validator("timezone", "end_timezone")(_check_tz)


class IngestOut(BaseModel):
    document_id: int
    events: list[Event]


class AskIn(BaseModel):
    question: str = Field(min_length=1, max_length=500)


class AskOut(BaseModel):
    answer: str
    events: list[Event]
