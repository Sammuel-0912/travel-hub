# Travel Hub：旅途中的私人行程管家

> 把訂位確認信貼進來，就能在手機上看到整趟行程的時間軸、直接用中文問「明天幾點的車？代號多少？」，還能拍日文菜單、看中文翻譯和點餐建議。

<p>
  <img src="docs/images/timeline.png" width="240" alt="行程時間軸">
  <img src="docs/images/ask.png" width="240" alt="行程問答">
  <img src="docs/images/menu.png" width="240" alt="菜單解析">
</p>

## 解決什麼問題

**適合誰**：自己規劃行程去日本（或其他國家）自由行的人，特別是機票、飯店、鐵路、餐廳分別在不同網站訂的人。

**沒有這個工具時的不方便**：

- 確認信散在信箱、App、PDF 裡。到了車站閘門前，才在一堆信件裡翻「予約番号」。
- 地下鐵、山區沒訊號時，雲端信箱打不開。
- 同行的人一直問「明天幾點出發？」，每次都要重新找信。
- 居酒屋的菜單是手寫日文，看不懂哪些是生食、有沒有低消或小菜費，翻譯 App 只能逐字翻。

如果你也遇過這些狀況，這個工具就是為你做的。

## 功能特色

| 功能 | 說明 | 比原本的做法好在哪裡 |
|---|---|---|
| 📥 匯入確認信 | 貼上信件文字，或上傳 PDF／截圖，AI 自動拆成多筆行程（航班、飯店、鐵路、餐廳…） | 不用自己整理成表格；一封信裡有去回程也會自動拆開 |
| 🗓️ 行程時間軸 | 依「旅程當地時間」按日期排列，飯店會顯示入住／續住／退房，代號點一下就複製 | 一個畫面看完整趟旅程；跨時區航班不會算錯日期 |
| 📴 離線可用 | 行程同步到手機（IndexedDB），可加到主畫面當 App 用 | 沒訊號時一樣能看時間軸與代號 |
| 💬 行程問答 | 用中文問「12/3 搭幾點的特急？」，回答下方會附上對應的行程卡片 | 不用自己翻信；問「明天」時會用旅程當地的日期判斷 |
| 🛡️ 代號防幻覺 | AI 抽出的預約代號會和原文逐字比對，比對不到就標成 ⚠ 待確認；問答卡片上的代號一律取自資料庫，不採用 AI 轉述的版本 | 避免 AI 把代號抄錯，到了現場才發現對不上 |
| 🍱 日文菜單解析 | 拍菜單後，先列出點餐規則（稅拔、小菜費、低消、L.O.），再逐道列出中文名稱、價格、生食／酒精標籤，最後依你的需求（人數、不吃生食…）給點餐建議 | 結果邊解析邊顯示，不用等整份完成；會主動提醒容易漏看的店規 |

<p>
  <img src="docs/images/menu-suggestion.png" width="240" alt="菜單點餐建議">
</p>

## 使用方式

### 需求

| 項目 | 版本／說明 |
|---|---|
| 作業系統 | Linux、macOS，或 Windows（建議使用 WSL2） |
| Node.js | 22 以上（含 npm） |
| Gemini API key | 到 [Google AI Studio](https://aistudio.google.com/apikey) 申請。建議使用付費 tier，因為免費額度送出的資料可能被用於改進模型 |
| Cloudflare 帳號 | 只有部署到網路上時需要（免費方案即可）；在本機試用不需要 |
| （選用）Python 3.12 + [uv](https://docs.astral.sh/uv/)、Docker | 只有要用自架版（`app/`）時需要 |

### 在本機試用（約 5 分鐘）

```bash
git clone https://github.com/Sammuel-0912/travel-hub.git
cd travel-hub
```

```bash
cd frontend && npm install && npm run build && cd ..
```

```bash
cd worker && npm install
cp .dev.vars.example .dev.vars    # 用編輯器打開，填入 GEMINI_API_KEY，並把 ALLOW_UNAUTHENTICATED 設成 1（只限本機）
npx wrangler d1 migrations apply travel-hub --local
npm run dev
```

打開 http://localhost:8787 ：

1. 在「設定」建立一趟旅程（時區預設 `Asia/Tokyo`）。
2. 到「匯入」貼上 `scripts/samples/` 裡的範例確認信（都是虛構資料）。
3. 回到「行程」看時間軸，到「問」提問，或到「菜單」上傳 `scripts/samples/menu.jpg`。

### 部署到 Cloudflare（自己的網域＋登入保護）

1. 在 Cloudflare 建立 D1 資料庫：`npx wrangler d1 create travel-hub`，把拿到的 `database_id` 填進 `worker/wrangler.jsonc`。
2. 把 `wrangler.jsonc` 的 `routes` 改成你自己的網域。
3. 在 Cloudflare Zero Trust → Access → Applications 為這個網域建立應用程式，只允許你自己的 Email 登入；再把 Team domain 和 Application Audience (AUD) 填進 `ACCESS_TEAM_DOMAIN`、`ACCESS_AUD`。
4. 執行以下指令：

```bash
cd worker
npx wrangler d1 migrations apply travel-hub --remote
npx wrangler secret put GEMINI_API_KEY
npm run deploy
```

部署完成後，用手機打開你的網域，從瀏覽器選單選「加入主畫面」，就能當 App 用。

- 備份：`npx wrangler d1 export travel-hub --remote --output backup.sql`
- 資料庫結構變更：在 `worker/migrations/` 新增 SQL 檔，再執行 `--remote` 的 migrations apply。

### 自架版（FastAPI + Docker）

不想用 Cloudflare 的話，`app/` 是 API 完全相同的 Python 版本，可以放在 VPS 或自己的電腦上：

```bash
cp .env.example .env   # 填入 GEMINI_API_KEY
docker compose up -d --build
```

容器只綁定 `127.0.0.1:8000`，資料庫在 `./data/travel.db`。建議用 Tailscale 從手機連線（`tailscale serve --bg 8000`），這樣不會暴露在公網上。

## 技術選型

| 層 | 選擇 | 為什麼 |
|---|---|---|
| 前端 | React 19 + Vite + TypeScript + vite-plugin-pwa | PWA 可加到主畫面、離線可用，不必上架 App Store；iPhone 和 Android 共用同一套 |
| 離線資料 | IndexedDB（idb-keyval） | 整趟行程存在手機裡，沒訊號也能看 |
| 後端（正式環境） | Cloudflare Workers + Hono + D1（SQLite） | 免費方案就夠用；不用管伺服器；同一個網域同時提供前端靜態檔和 API |
| 存取控制 | Cloudflare Access + Worker 內再驗一次 JWT（jose） | 不用自己寫帳號密碼系統；就算 Access 設定出錯，API 也會拒絕（fail closed） |
| 後端（自架版） | FastAPI + SQLite + Docker | 給不想用 Cloudflare 的人；同一份前端可直接使用 |
| AI | Google Gemini（`@google/genai`／`google-genai`） | 一個模型就能讀文字、PDF、照片；支援 JSON Schema 結構化輸出和串流；Flash-Lite 版本便宜又快 |
| PDF | unpdf | 能在 Workers 上執行，用來抽出 PDF 文字層、比對代號 |

**刻意不做的事**：沒有做 RAG（向量檢索）。一趟旅行頂多幾十筆行程，直接整趟放進 prompt，比較不會因為「沒檢索到」而漏答，架構也簡單很多。

### 系統畫面

本機執行測試與健康檢查：

<img src="docs/images/system-terminal.png" width="600" alt="終端機執行結果">

在桌面瀏覽器開啟的樣子：

<img src="docs/images/system-desktop.png" width="600" alt="桌面瀏覽器畫面">

### 運作概念

```mermaid
flowchart LR
    subgraph phone["📱 手機（PWA）"]
        UI["行程 / 問 / 菜單 / 匯入"]
        IDB[("IndexedDB<br/>離線行程")]
    end
    subgraph cf["☁️ Cloudflare"]
        ACC["Access<br/>登入驗證"]
        W["Worker（Hono）<br/>再驗 JWT"]
        D1[("D1<br/>trips / documents / events")]
    end
    G["Google Gemini API"]

    UI -- "確認信文字 / PDF / 截圖" --> ACC --> W
    W -- "萃取行程（JSON Schema）" --> G
    G -- "行程 JSON" --> W
    W -- "代號與原文逐字比對" --> D1
    D1 -- "整趟行程" --> W -- "同步" --> IDB --> UI
    UI -- "問題" --> W -- "整趟行程＋當地時間＋問題" --> G
    UI -- "菜單照片（壓縮後約 100 KB）" --> W -- "串流 JSON Lines" --> G
    W -. "NDJSON 逐行回傳" .-> UI
```

1. **匯入**：確認信送到 Worker，交給 Gemini 依 JSON Schema 拆成多筆行程，再把每個預約代號拿回原文比對，然後存進 D1。
2. **同步**：手機開啟 App、恢復連線、切回前景時，會把整趟行程下載到 IndexedDB。
3. **問答**：Worker 把整趟行程和「旅程當地的現在時間」一起交給 Gemini。回答引用的行程卡片從資料庫取出，不採用 AI 寫的版本。
4. **菜單**：照片先在手機上壓縮，Gemini 以 JSON Lines 串流輸出，Worker 每解析出一行就立刻傳給手機顯示。

## 開發過程

整個專案是用 **Claude Code**（Anthropic 的 AI Agent，在終端機／桌面 App 中執行）一步步完成的。我負責提出需求、做決策和實際試用，AI 負責設計、寫程式、測試和部署。

| 階段 | 我請 AI 做什麼 |
|---|---|
| 1. 架構討論 | 貼上最初的構想（RAG、向量資料庫…），請它評估。它建議先拿掉 RAG，改成把整趟行程放進 prompt |
| 2. 骨架 | 「先把這個精簡版的骨架建起來」→ FastAPI＋SQLite＋React PWA，附 pytest |
| 3. 真實資料測試 | 加上 API key 後，用虛構的確認信和手繪風菜單跑端到端測試 |
| 4. 手機試用 | 用 Tailscale 讓手機連到電腦上的服務，實際操作 |
| 5. 部署 | 「部署到我的 Cloudflare」→ 改寫成 Workers＋D1 版本，接上自己的網域和 Cloudflare Access |

### 遇到的問題與解法

| 問題 | 怎麼請 AI 協助 | 結果 |
|---|---|---|
| 模型名稱 `gemini-flash-latest` 回傳 404 | 把錯誤訊息丟給它，請它查這把 key 能用哪些模型 | 它列出可用模型，改用完整的模型 ID |
| 新模型常回 503，甚至有一次卡了 6 分鐘 | 請它讓服務「不要因為模型塞車就壞掉」 | 加上備援模型，並設定逾時（文字 15 秒、菜單第一行 10 秒） |
| 菜單第一行要等 25 秒 | 請它找出慢在哪裡 | 原因是模型預設會先「思考」，設成 `thinking_level=low` 後降到約 1.5 秒 |
| 近鐵車站名被轉成羅馬拼音（ōsaka-namba） | 截圖給它看 | 調整 prompt：保留日文漢字，摘要用中文 |
| 擔心 AI 把預約代號抄錯 | 跟它討論「怎麼讓人信任這個代號」 | 做了原文逐字比對與 ⚠ 標記，問答卡片也改成一律從資料庫取值 |
| 第一次打開 App 停在「設定」頁 | 回報手機上的狀況 | 改成一律先顯示時間軸 |
| 部署後擔心有人繞過登入 | 請它從資安角度檢查 | 關閉 `workers.dev` 與預覽網址，Worker 內再驗一次 Access JWT；並用偽造標頭測試，確認請求會被擋下 |

**給想自己動手做的人**：每次只請 AI 做一小步，做完就用真實（或擬真）資料跑一次，把錯誤訊息和截圖原封不動貼給它，比描述「好像怪怪的」有效得多。

## 資料與權限

### 會讀取的檔案或登入資訊

| 項目 | 用途 |
|---|---|
| `GEMINI_API_KEY` | 呼叫 Gemini。正式環境存在 Cloudflare Secret；本機放在 `worker/.dev.vars` 或 `.env`，兩者都已列入 `.gitignore`。程式只在記憶體中使用，不會印出或寫進 log |
| Cloudflare Access 的登入憑證（`Cf-Access-Jwt-Assertion` 標頭） | Worker 驗證你是否已登入，只讀取不保存 |
| `APP_TOKEN`（自架版，選用） | 自架版的第二道防線。你在「設定」頁輸入後，會存在**你自己手機瀏覽器**的 localStorage，並在每次呼叫 API 時放進 `Authorization` 標頭 |
| 你上傳的確認信、PDF、照片 | 只在你主動按「匯入」或「拍菜單」時才會讀取 |

本工具**不會**讀取或修改其他程式的設定檔或登入資訊，也不會讀取你的信箱（確認信需要你自己貼上）。

### 會連到的網址

| 網址 | 由誰連線 | 送出什麼 |
|---|---|---|
| `generativelanguage.googleapis.com`（Google Gemini API） | Worker／自架後端 | 匯入時：確認信文字或檔案。問答時：整趟行程與你的問題。菜單：壓縮後的照片與需求備註 |
| `<你的 team>.cloudflareaccess.com/cdn-cgi/access/certs` | Worker | 不送出個人資料，只下載公鑰來驗證登入憑證 |
| 你部署的網域（例如 `travel.example.com`） | 手機 | 你在 App 內的所有操作 |
| `www.google.com/maps/search/` | 手機（只有你點地址時才會開啟） | 該筆行程的地址 |

除此之外沒有任何分析、追蹤或第三方 SDK。

### 資料存放在哪裡

- **伺服器**（Cloudflare D1，或自架版的 `data/travel.db`）：旅程、行程、確認信原文（用來核對代號）。菜單照片**不會**儲存。
- **手機**：行程的離線副本（IndexedDB）、目前選擇的旅程，以及自架版的 `APP_TOKEN`（localStorage）。
- `worker/wrangler.jsonc` 中的 D1 `database_id`、Access team domain 和 AUD 都是設定值，不是機密：沒有你的 Cloudflare 帳號權限就無法使用 D1，而 AUD 只用來確認登入憑證是發給這個 App 的。

## 專案結構

```
worker/          正式環境：Cloudflare Workers + Hono + D1
  src/index.ts     API 路由
  src/ai.ts        Gemini 呼叫（萃取、問答、菜單串流、備援與逾時）
  src/auth.ts      Cloudflare Access JWT 驗證
  migrations/      D1 資料庫結構
app/             自架版：FastAPI + SQLite（API 與 worker 相同）
frontend/        React PWA（兩個後端共用）
scripts/         端到端測試、虛構範例資料
tests/           pytest（AI 呼叫已 mock）
docs/images/     README 截圖（皆為虛構資料）
```

測試：`cd worker && npm test`（16 項）、`uv run pytest`（15 項）。
