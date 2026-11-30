import {
  ApiError,
  type GenerateContentConfig,
  type GenerateContentParameters,
  type GenerateContentResponse,
  type Part,
  ThinkingLevel,
  Type,
} from '@google/genai'
import { CATEGORIES, type EventData, type Trip, type TripEvent } from './db'
import type { Settings } from './env'
import { isValidTimeZone, nowIn, WEEKDAYS_ZH } from './time'

export class AIUnavailable extends Error {}
export class AIError extends Error {}
class Timeout extends Error {}

/** 只用到 SDK 的這兩個方法；測試時可以換成假的 */
export interface GenAIModels {
  generateContent(params: GenerateContentParameters): Promise<GenerateContentResponse>
  generateContentStream(params: GenerateContentParameters): Promise<AsyncGenerator<GenerateContentResponse>>
}

export interface AiDeps {
  models: GenAIModels
  settings: Settings
}

// ---- 模型備援：尖峰時段 Gemini 常回 503 或卡住，逾時／滿載就改用備援模型 -------------

const RETRYABLE = new Set([429, 500, 503, 504])
/** 實測正常值：文字約 1 秒、菜單第一行約 1.5 秒；超過就視為滿載 */
export const TIMEOUTS = { textMs: 15_000, menuFirstChunkMs: 10_000 }

const isOverloaded = (e: unknown) => e instanceof Timeout || (e instanceof ApiError && RETRYABLE.has(e.status))

async function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const ctl = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctl.abort()
      reject(new Timeout(`逾時 ${ms}ms`))
    }, ms)
  })
  try {
    return await Promise.race([run(ctl.signal), timeout])
  } finally {
    clearTimeout(timer)
  }
}

function modelsFor(kind: 'text' | 'vision', s: Settings): string[] {
  const [primary, fallback] = kind === 'vision' ? [s.modelVision, s.fallbackVision] : [s.modelText, s.fallbackText]
  return fallback && fallback !== primary ? [primary, fallback] : [primary]
}

/** 思考階段是延遲主因（菜單：預設 10 秒 → low 1.5 秒），統一降低 */
function withThinking(config: GenerateContentConfig, s: Settings): GenerateContentConfig {
  if (!s.thinkingLevel || config.thinkingConfig) return config
  return { ...config, thinkingConfig: { thinkingLevel: s.thinkingLevel.toUpperCase() as ThinkingLevel } }
}

function logFallback(model: string, e: unknown, next: string) {
  const reason = e instanceof Timeout ? '逾時' : e instanceof ApiError ? e.status : String(e)
  console.warn(`${model} 無法使用（${reason}），改用 ${next}`)
}

async function generate(
  deps: AiDeps,
  kind: 'text' | 'vision',
  contents: GenerateContentParameters['contents'],
  config: GenerateContentConfig,
): Promise<GenerateContentResponse> {
  const models = modelsFor(kind, deps.settings)
  const cfg = withThinking(config, deps.settings)
  for (const [i, model] of models.entries()) {
    try {
      return await withTimeout(
        (signal) => deps.models.generateContent({ model, contents, config: { ...cfg, abortSignal: signal } }),
        TIMEOUTS.textMs,
      )
    } catch (e) {
      if (!isOverloaded(e) || i === models.length - 1) throw e
      logFallback(model, e, models[i + 1])
    }
  }
  throw new Error('unreachable')
}

export function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

const inline = (data: Uint8Array, mimeType: string): Part => ({ inlineData: { data: toBase64(data), mimeType } })

// ---- 行程萃取 ------------------------------------------------------------------

const EXTRACT_PROMPT = `你是旅遊行程整理助理。從使用者提供的訂位確認信／電子票券／行程資料中，萃取出「每一筆」獨立的行程事件。
規則：
- 一份資料可能包含多筆：來回機票拆成去程、回程兩筆；多段轉乘每段一筆；同一間飯店連住只算一筆（入住到退房）。
- 時間一律使用當地時間。原文沒寫年份時，以今天 {today} 為基準，推斷最近的未來日期。
- 預設時區為 {tz}；若地點明顯在其他時區（例如從台北出發的航班），請改用該地時區。
- booking_code 必須逐字照抄原文；找不到就填 null，不可編造。
- title、summary 一律用繁體中文撰寫，注意事項也要翻成中文；店名、站名、飯店名保留原文漢字寫法，不要轉成羅馬拼音。
- 忽略廣告、會員優惠、推銷內容與退訂說明以外的制式條款。
- 完全沒有行程資訊時回傳空的 events 陣列。`

const str = (description: string, nullable = false) => ({ type: Type.STRING, description, ...(nullable && { nullable: true }) })

const EXTRACTION_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    events: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          category: str('flight / train / bus / hotel / restaurant / activity / other 其中之一'),
          title: str('簡短標題，例如「近鐵特急 難波→伊勢市」「東橫INN 京都四條烏丸」'),
          start_at: str('開始時間（當地時間）YYYY-MM-DDTHH:MM；只知道日期填 YYYY-MM-DD；未知填 null。飯店填入住時間', true),
          end_at: str('結束時間，格式同上。航班填抵達時間（抵達地當地時間），飯店填退房時間；未知填 null', true),
          timezone: str('start_at 的 IANA 時區，例如 Asia/Tokyo、Asia/Taipei', true),
          end_timezone: str('end_at 的 IANA 時區；與 timezone 相同則填 null', true),
          location: str('地點或地址；交通類填「出發站 → 抵達站」', true),
          booking_code: str('預約代號／確認碼／票號，必須從原文逐字照抄；原文沒有就填 null，絕對不可自行編造', true),
          summary: str('繁體中文精煉摘要：班次、車廂座位、人數、房型、餐點方案、取消期限、注意事項'),
        },
        required: ['category', 'title', 'start_at', 'end_at', 'timezone', 'end_timezone', 'location', 'booking_code', 'summary'],
      },
    },
  },
  required: ['events'],
}

const DT = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{1,2}):(\d{2}))?/

/** 統一成 'YYYY-MM-DD' 或 'YYYY-MM-DDTHH:MM'，看不懂就丟掉 */
export function normDt(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null
  const m = DT.exec(value.trim())
  if (!m) return null
  const [, date, hh, mm] = m
  return hh ? `${date}T${hh.padStart(2, '0')}:${mm}` : date
}

const normTz = (v: unknown) => (isValidTimeZone(v) ? v : null)
const trimOrNull = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)

export type ExtractedEvent = Omit<EventData, 'booking_code_verified'>

export function cleanEvent(raw: Record<string, unknown>, defaultTz: string): ExtractedEvent {
  const category = String(raw.category ?? '').trim().toLowerCase()
  const tz = normTz(raw.timezone) ?? defaultTz
  const endTz = normTz(raw.end_timezone)
  return {
    category: (CATEGORIES as readonly string[]).includes(category) ? category : 'other',
    title: trimOrNull(raw.title) ?? '未命名行程',
    start_at: normDt(raw.start_at),
    end_at: normDt(raw.end_at),
    timezone: tz,
    end_timezone: endTz !== tz ? endTz : null,
    location: trimOrNull(raw.location),
    // 全形轉半形（Ｋ２６－０８３１４ → K26-08314），方便複製貼上；比對原文時另做正規化
    booking_code: trimOrNull(typeof raw.booking_code === 'string' ? raw.booking_code.normalize('NFKC') : null),
    summary: trimOrNull(raw.summary) ?? '',
  }
}

function parseJson<T>(text: string | undefined): T {
  try {
    return JSON.parse(text ?? '') as T
  } catch (e) {
    throw new AIError(`模型回傳格式錯誤：${e}`)
  }
}

function wrap(e: unknown): never {
  if (e instanceof AIError) throw e
  console.error(e)
  throw new AIError(`模型呼叫失敗：${e instanceof Error ? e.message : e}`)
}

export async function extractEvents(
  deps: AiDeps,
  input: { today: string; defaultTz: string; text?: string; pdf?: Uint8Array; image?: { data: Uint8Array; mimeType: string } },
): Promise<ExtractedEvent[]> {
  const parts: Part[] = [{ text: EXTRACT_PROMPT.replace('{today}', input.today).replace('{tz}', input.defaultTz) }]
  if (input.pdf) parts.push(inline(input.pdf, 'application/pdf'))
  if (input.image) parts.push(inline(input.image.data, input.image.mimeType))
  if (input.text) parts.push({ text: `--- 資料開始 ---\n${input.text}\n--- 資料結束 ---` })

  let resp: GenerateContentResponse
  try {
    resp = await generate(deps, input.image ? 'vision' : 'text', [{ role: 'user', parts }], {
      responseMimeType: 'application/json',
      responseSchema: EXTRACTION_SCHEMA,
      temperature: 0,
    })
  } catch (e) {
    wrap(e)
  }
  const result = parseJson<{ events?: Record<string, unknown>[] }>(resp.text)
  if (!Array.isArray(result.events)) throw new AIError('模型回傳格式錯誤：缺少 events')
  return result.events.map((e) => cleanEvent(e, input.defaultTz))
}

// ---- 行程問答（整趟行程塞進 context，不做 RAG） ----------------------------------

const ASK_SYSTEM = `你是使用者的私人旅遊行程助理，只根據提供的「行程資料」回答。
- 用繁體中文，簡短直接：先給答案（時間、班次、地點、預約代號），再補充必要提醒（例如提早到站、退房時間）。
- 「今天／明天／待會／下一個」一律以「現在時間」換算。
- 資料裡沒有的就明說查不到，不要猜測或編造。
- 預約代號照資料原樣寫出。
- event_ids 列出回答時用到的行程編號。`

const ASK_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    answer: str('給使用者的回答，繁體中文，先講結論'),
    event_ids: { type: Type.ARRAY, items: { type: Type.INTEGER }, description: '回答時引用到的行程編號（資料中 # 後的數字）' },
  },
  required: ['answer', 'event_ids'],
}

function formatEvent(e: TripEvent): string {
  const parts = [`#${e.id}`, e.category, e.title]
  let when = e.start_at ?? '日期未定'
  if (e.end_at) when += ` ～ ${e.end_at}${e.end_timezone ? `（${e.end_timezone}）` : ''}`
  parts.push(`時間 ${when}（${e.timezone ?? '時區未定'}）`)
  if (e.location) parts.push(`地點 ${e.location}`)
  if (e.booking_code) parts.push(`代號 ${e.booking_code}`)
  if (e.summary) parts.push(`摘要 ${e.summary}`)
  return parts.join('｜')
}

export function buildAskContext(trip: Trip, events: TripEvent[], now = new Date()): string {
  const n = nowIn(trip.timezone, now)
  const lines = events.map(formatEvent).join('\n') || '（尚無任何行程）'
  return `現在時間：${n.date} ${n.time}（星期${WEEKDAYS_ZH[n.weekday]}，${trip.timezone}）\n旅程：${trip.name}\n\n行程資料：\n${lines}`
}

export async function answerQuestion(
  deps: AiDeps,
  trip: Trip,
  events: TripEvent[],
  question: string,
): Promise<{ answer: string; event_ids: number[] }> {
  let resp: GenerateContentResponse
  try {
    resp = await generate(deps, 'text', [{ role: 'user', parts: [{ text: buildAskContext(trip, events) }, { text: `問題：${question}` }] }], {
      systemInstruction: ASK_SYSTEM,
      responseMimeType: 'application/json',
      responseSchema: ASK_SCHEMA,
      temperature: 0.2,
    })
  } catch (e) {
    wrap(e)
  }
  const r = parseJson<{ answer?: unknown; event_ids?: unknown }>(resp.text)
  if (typeof r.answer !== 'string') throw new AIError('模型回傳格式錯誤：缺少 answer')
  const ids = Array.isArray(r.event_ids) ? r.event_ids.filter((x): x is number => Number.isInteger(x)) : []
  return { answer: r.answer, event_ids: ids }
}

// ---- 菜單解析（JSON Lines 串流，邊生成邊顯示） ----------------------------------

const MENU_PROMPT = `你是精通日本飲食文化（居酒屋、料亭、拉麵、壽司、燒肉、咖啡廳）的美食嚮導，請解析這張菜單照片。

輸出格式：JSON Lines —— 每一行是一個獨立完整的 JSON 物件。不要任何說明文字、不要 markdown 程式碼框、不要包成陣列。
依照以下順序輸出：
1. 點餐規則（0 到多行）：{"type":"rule","text":"..."}
   特別留意角落小字：お通し／席料（小菜費、座位費）、ワンドリンク制（低消一杯飲料）、時間制、ラストオーダー、套餐限制、服務費、只收現金等。
2. 每道菜一行：{"type":"item","original_name":"日文原名","translated_name":"繁體中文名","category":"前菜|刺身|燒物|炸物|煮物|主食|麵類|甜點|酒水|飲料|其他","price":"¥680 或 null","tax":"税込|税抜|null","description":"食材、部位、烹調方式的白話說明","dietary":["生食","豬肉","牛肉","海鮮","酒精","辣"],"is_recommended":false}
   dietary 只列適用的項目；看不清楚的字依上下文推測，並在 description 註明「推測」。
   is_recommended 只在店家標示招牌／おすすめ，或是在地特色時填 true。
3. 最後一行：{"type":"suggestion","text":"依使用者需求給的點餐搭配建議（主菜與配菜、酒水平衡、大約總價）"}

使用者需求：{note}`

export type MenuLine =
  | { type: 'rule'; text: string }
  | { type: 'suggestion'; text: string }
  | {
      type: 'item'
      original_name: string
      translated_name: string
      category: string
      price: string | null
      tax: string | null
      description: string
      dietary: string[]
      is_recommended: boolean
    }

const s = (v: unknown) => (typeof v === 'string' ? v : null)

/** 驗證並補齊一行；模型偶爾會吐 ``` 、空行或缺欄位，無效的回傳 null */
export function parseMenuLine(line: string): MenuLine | null {
  line = line.trim().replace(/,$/, '')
  if (!line.startsWith('{')) return null
  let o: Record<string, unknown>
  try {
    o = JSON.parse(line)
  } catch {
    console.warn('無法解析的菜單行：', line.slice(0, 200))
    return null
  }
  if ((o.type === 'rule' || o.type === 'suggestion') && typeof o.text === 'string') return { type: o.type, text: o.text }
  if (o.type === 'item' && typeof o.original_name === 'string' && typeof o.translated_name === 'string') {
    return {
      type: 'item',
      original_name: o.original_name,
      translated_name: o.translated_name,
      category: s(o.category) ?? '其他',
      price: s(o.price),
      tax: s(o.tax),
      description: s(o.description) ?? '',
      dietary: Array.isArray(o.dietary) ? o.dietary.filter((d): d is string => typeof d === 'string') : [],
      is_recommended: o.is_recommended === true,
    }
  }
  return null
}

export async function* analyzeMenuStream(
  deps: AiDeps,
  image: { data: Uint8Array; mimeType: string },
  note: string,
): AsyncGenerator<MenuLine> {
  const prompt = MENU_PROMPT.replace('{note}', note.trim() || '無特別需求，以 2 人份估算')
  const contents = [{ role: 'user', parts: [inline(image.data, image.mimeType), { text: prompt }] }]
  const config = withThinking({ temperature: 0.2 }, deps.settings)
  const models = modelsFor('vision', deps.settings)

  for (const [i, model] of models.entries()) {
    let yielded = false
    try {
      // 等第一個 chunk 設上限：模型卡住時（實測曾卡 6 分鐘）及早換備援
      const { first, rest } = await withTimeout(async (signal) => {
        const stream = await deps.models.generateContentStream({ model, contents, config: { ...config, abortSignal: signal } })
        const rest = stream[Symbol.asyncIterator]()
        return { first: await rest.next(), rest }
      }, TIMEOUTS.menuFirstChunkMs)

      let buf = ''
      for (let r = first; !r.done; r = await rest.next()) {
        buf += r.value.text ?? ''
        let nl: number
        while ((nl = buf.indexOf('\n')) >= 0) {
          const item = parseMenuLine(buf.slice(0, nl))
          buf = buf.slice(nl + 1)
          if (item) {
            yielded = true
            yield item
          }
        }
      }
      const last = parseMenuLine(buf)
      if (last) yield last
      return
    } catch (e) {
      // 已經開始輸出就不能換模型重來（前端會重複顯示），直接報錯
      if (yielded || !isOverloaded(e) || i === models.length - 1) throw e
      logFallback(model, e, models[i + 1])
    }
  }
}
