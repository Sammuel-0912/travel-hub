"""預約代號防幻覺：確認 LLM 萃取的代號真的逐字出現在原文裡。"""

import re
import unicodedata

# 代號常被空白、連字號、中黑點切開（例：ABC-123、ＡＢＣ　１２３）
_SEPARATORS = re.compile(r"[\s\-‐‑–—_/・.]+")


def normalize_code(value: str) -> str:
    # NFKC 會把全形英數轉成半形，日本的確認信很常見
    return _SEPARATORS.sub("", unicodedata.normalize("NFKC", value)).upper()


def code_in_text(code: str | None, text: str | None) -> bool:
    if not code or not text:
        return False
    needle = normalize_code(code)
    return len(needle) >= 3 and needle in normalize_code(text)
