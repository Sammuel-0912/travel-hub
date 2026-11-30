# Travel Hub — 私人旅遊情報中樞

手機上的離線行程時間軸、行程問答、日文菜單解析。React PWA + Gemini。

後端有兩個版本，API 完全相同、共用同一個前端：

- **`worker/`（正式環境）**：Cloudflare Workers + D1，前面有 Cloudflare Access。網址 https://travel.samyy.info
- **`app/`（自架版）**：FastAPI + SQLite + Docker，可放在 VPS 或自己的電腦，用 Tailscale 存取。

## Cloudflare 部署（worker/）

```bash
cd worker
npm install
npm test                                   # 單元測試
cp .dev.vars.example .dev.vars             # 填入 GEMINI_API_KEY
npx wrangler d1 migrations apply travel-hub --local
npm run dev                                # http://localhost:8787（本機略過 Access）
npm run deploy                             # 建置前端並部署
```

- 資料庫結構變更：在 `worker/migrations/` 新增 SQL，然後執行 `npx wrangler d1 migrations apply travel-hub --remote`
- Gemini key：`npx wrangler secret put GEMINI_API_KEY`
- 存取控制：Cloudflare Access（Zero Trust → Access → Applications → Travel Hub）。Worker 也會再驗一次 Access 的 JWT（`ACCESS_TEAM_DOMAIN`、`ACCESS_AUD`），沒設定時 API 一律拒絕。
- `workers_dev` 與 `preview_urls` 已關閉，只能從自訂網域進入，無法繞過 Access。
- 備份：`npx wrangler d1 export travel-hub --remote --output backup.sql`
- 實測：`scripts/live_test.py` 可以對 `wrangler dev`（http://localhost:8787）跑完整流程

以下是自架版（app/）的說明。

## 設計重點

- **不做 RAG**：一趟旅行的行程數量不多，問答時把整趟行程和「現在時間（旅程時區）」一起放進 prompt，不會因為檢索沒撈到而漏答。
- **離線優先**：行程同步到手機的 IndexedDB，地下鐵、山區沒訊號時也能看時間軸和預約代號。
- **代號防幻覺**：萃取出的預約代號會和原文逐字比對（全形／連字號會先正規化），比對不到的標成 ⚠ 待確認。問答卡片上的代號一律取自資料庫。
- **先壓縮再上傳**：菜單照片在手機上先壓到長邊 1280px，上傳約 200 KB；後端再補做 HEIC 轉檔與 EXIF 轉正。
- **菜單串流**：模型輸出 JSON Lines，點餐規則和菜色會陸續顯示，不必等整份解析完。

## 目錄

```
app/
  main.py        API 路由、上傳處理、靜態檔
  db.py          SQLite schema（trips / documents / events）與存取
  schemas.py     Gemini 結構化輸出與 API 模型
  ai_service.py  行程萃取、問答、菜單串流、圖片前處理
  verify.py      預約代號原文比對
  config.py      環境變數
frontend/        React + Vite + vite-plugin-pwa
tests/           pytest（AI 呼叫已 mock）
```

## API

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/health` | 健康檢查（不需 token） |
| GET/POST | `/api/trips` | 列出／建立旅程 `{name, timezone}` |
| GET | `/api/trips/{id}/events` | 整趟行程（前端用來離線同步） |
| POST | `/api/trips/{id}/ingest` | multipart：`text` 或 `file`（PDF／圖片／文字）→ 拆成多筆 events |
| PATCH/DELETE | `/api/events/{id}` | 修改（改代號會視為已確認）／刪除 |
| POST | `/api/trips/{id}/ask` | `{question}` → `{answer, events}` |
| POST | `/api/menu` | multipart：`image`、`note` → NDJSON 串流：`rule…` → `item…` → `suggestion` → `done` |

## 本機開發

```bash
cp .env.example .env   # 填入 GEMINI_API_KEY
uv sync
set -a; . ./.env; set +a; uv run uvicorn app.main:app --reload
```

另開一個終端機：

```bash
cd frontend && npm install && npm run dev
```

Vite 開發伺服器會把 `/api` 轉到 `localhost:8000`。測試：

```bash
uv run pytest
```

## 部署到 VPS

```bash
cp .env.example .env   # 填入 GEMINI_API_KEY
docker compose up -d --build
```

容器只綁定 `127.0.0.1:8000`，資料庫在 `./data/travel.db`，備份這個資料夾即可。

### 存取控制（建議 Tailscale）

PWA 的 Service Worker 需要 HTTPS。最簡單的做法是讓 VPS 和手機都加入 Tailscale，再在 VPS 上執行：

```bash
tailscale serve --bg 8000
```

這樣會得到 `https://<機器名>.<tailnet>.ts.net`，憑證自動處理，而且服務不會暴露在公網。也可以改用 Caddy + Cloudflare Access。

`APP_TOKEN` 是選用的第二道防線。設定後，到前端「設定」頁填入同一組 token。不建議用 HTTP Basic Auth，因為 iOS 加到主畫面後的認證體驗很差。

## 模型

預設使用 `gemini-flash-lite-latest`（行程萃取、問答）和 `gemini-flash-latest`（菜單、截圖）。要鎖定版本，請在 `.env` 設定 `GEMINI_MODEL_TEXT` / `GEMINI_MODEL_VISION`。建議使用付費 tier，因為免費額度送出的資料可能被用於改進模型。

## 之後可以加的

- 轉寄信件自動匯入（Gmail 篩選器轉寄到專用信箱，或用 Gmail API 輪詢）
- 跨多趟旅行的搜尋（資料量大到放不進 context 時，再加 FTS5 trigram 或 sqlite-vec）
- 行程異動提醒（班次前 N 分鐘推播）
