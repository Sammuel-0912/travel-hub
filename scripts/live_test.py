"""對真的 Gemini 跑端到端測試：匯入範例信件 → 問答 → 菜單串流，並記錄每一步耗時。

用法（先啟動伺服器）：
    uv run python scripts/live_test.py [http://localhost:8000]
"""

import json
import sys
import time
from pathlib import Path

import httpx

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8000"
SAMPLES = Path(__file__).parent / "samples"
QUESTIONS = [
    "明天搭幾點的飛機？訂位代號？",
    "12/3 搭幾點的特急？予約番号是多少？座位？",
    "這幾天住哪間飯店？確認號碼和 PIN？",
    "壽司店幾點？取消規定？",
    "回程航班劃位了嗎？",
    "12/4 有什麼行程？",
]

c = httpx.Client(base_url=BASE, timeout=120)


def timed(label, fn):
    t = time.perf_counter()
    r = fn()
    print(f"\n=== {label}（{time.perf_counter() - t:.1f}s，HTTP {r.status_code}）")
    return r


trip = c.post("/api/trips", json={"name": f"Live test {time.strftime('%H:%M:%S')}", "timezone": "Asia/Tokyo"}).json()
tid = trip["id"]

for f in sorted(SAMPLES.glob("*.txt")):
    r = timed(f"匯入 {f.name}", lambda: c.post(f"/api/trips/{tid}/ingest", data={"text": f.read_text()}))
    for e in r.json().get("events", []):
        mark = "✓" if e["booking_code_verified"] else "⚠"
        print(f"  [{e['category']}] {e['start_at']} → {e['end_at']} {e['timezone']}/{e['end_timezone']} | {e['title']}"
              f" | {e['location']} | 代號 {e['booking_code']} {mark}\n      {e['summary']}")
    if r.status_code >= 400:
        print("  ", r.text)

for q in QUESTIONS:
    r = timed(f"問：{q}", lambda: c.post(f"/api/trips/{tid}/ask", json={"question": q}))
    body = r.json()
    print("  ", body.get("answer", body))
    print("   引用:", [f"#{e['id']} {e['title']}" for e in body.get("events", [])])

menu = SAMPLES / "menu.jpg"
if menu.exists():
    t0 = time.perf_counter()
    first = None
    print("\n=== 菜單串流")
    with c.stream("POST", "/api/menu", files={"image": ("menu.jpg", menu.read_bytes(), "image/jpeg")},
                  data={"note": "2人，想喝日本酒"}) as r:
        print(f"  HTTP {r.status_code}")
        for line in r.iter_lines():
            if not line:
                continue
            first = first or time.perf_counter() - t0
            item = json.loads(line)
            if item["type"] == "item":
                print(f"  - [{item['category']}] {item['translated_name']}（{item['original_name']}）{item['price']} {item['tax']}"
                      f" {'⭐' if item['is_recommended'] else ''} {item['dietary']}\n      {item['description']}")
            else:
                print(f"  {item}")
    print(f"  首行 {first:.1f}s，總計 {time.perf_counter() - t0:.1f}s" if first else "  無輸出")
