# Travel Hub

## 專案目標

給自由行旅客用的私人行程中樞，以手機 PWA 為主：

- 匯入訂位確認信（文字、PDF、截圖），由 Gemini 拆成多筆行程。
- 離線時間軸：IndexedDB 同步，沒訊號也能看預約代號。
- 行程問答：不做 RAG，把整趟行程和旅程當地時間一起放進 prompt。
- 日文菜單解析：以 JSON Lines 串流，依序輸出規則、菜色、點餐建議。

核心原則：**預約代號不能錯**。萃取出的代號要和原文比對（`verify`），問答卡片上的代號一律取自資料庫，不採用模型的文字。

## 結構

- `worker/`：正式環境（Cloudflare Workers + Hono + D1），部署在自訂網域，前面有 Cloudflare Access。
- `app/`：自架版（FastAPI + SQLite），API 必須和 `worker/` 保持一致。
- `frontend/`：React 19 + Vite + vite-plugin-pwa，兩個後端共用。
- 修改 API 時，`worker/src/index.ts` 和 `app/main.py` 都要改，並更新兩邊的測試。

## 常用指令

```bash
cd frontend && npm install && npm run build                          # 前端建置（worker 會服務 dist/）
cd worker && npm test && npm run typecheck                           # Worker 單元測試與型別檢查
cd worker && npx wrangler d1 migrations apply travel-hub --local      # 本機 D1
cd worker && npm run dev                                             # http://localhost:8787
cd worker && npm run deploy                                          # 建置前端並部署到 Cloudflare
uv run pytest                                                        # 自架版測試（AI 已 mock）
uv run python scripts/live_test.py http://localhost:8787             # 對真的 Gemini 跑端到端測試
```

## 模型

- 一律使用完整模型 ID，`-latest` 別名會回 404。
- 設定 `thinking_level=low`。
- 主模型遇到 429／5xx 或逾時時，切換到備援模型。
- 模型設定在 `worker/wrangler.jsonc` 的 vars 和 `app/config.py`。

## 安全規則

- 不可以印出、記錄或寫入任何 token、API Key、密碼。
- 機密資料一律放在 .env 或系統鑰匙圈，.env 要加進 .gitignore。
  - 本專案的機密放在 `.env`（自架版）、`worker/.dev.vars`（本機 Worker）和 Cloudflare Secret（正式環境），前兩者都已列入 `.gitignore`。
- 讀取其他工具的設定或登入資訊時只能讀取，不可以修改。
- 不可以在正式環境設定 `ALLOW_UNAUTHENTICATED`；Access 相關變數缺少時，API 必須拒絕請求（fail closed）。
- `workers_dev` 和 `preview_urls` 必須維持關閉，避免有人繞過 Access。
- 不要把使用者輸入或外部資料拼進 shell 指令。
- 截圖和範例只能用 `scripts/samples/` 裡的虛構資料。
- 新增對外連線時，要同步更新 README 的「資料與權限」。
