import { GoogleGenAI } from '@google/genai'
import { Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { extractText } from 'unpdf'
import { AIError, type AiDeps, AIUnavailable, analyzeMenuStream, answerQuestion, extractEvents } from './ai'
import { isAuthorized } from './auth'
import * as db from './db'
import { type Env, settingsFrom } from './env'
import { isValidTimeZone, nowIn } from './time'
import { codeInText } from './verify'

const MAX_TEXT_CHARS = 200_000
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'])

class HttpError extends Error {
  status: ContentfulStatusCode
  constructor(status: ContentfulStatusCode, message: string) {
    super(message)
    this.status = status
  }
}

type App = { Bindings: Env }
const app = new Hono<App>()

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ detail: err.message }, err.status)
  if (err instanceof AIUnavailable) return c.json({ detail: 'AI 未設定（缺少 GEMINI_API_KEY）' }, 503)
  if (err instanceof AIError) return c.json({ detail: err.message }, 502)
  console.error(err)
  return c.json({ detail: '伺服器錯誤' }, 500)
})

app.use('/api/*', async (c, next) => {
  if (c.req.path !== '/api/health' && !(await isAuthorized(c.req.raw, c.env))) {
    return c.json({ detail: 'unauthorized' }, 401)
  }
  await next()
})

// ---- helpers -------------------------------------------------------------------

function aiDeps(env: Env): AiDeps {
  if (!env.GEMINI_API_KEY) throw new AIUnavailable()
  return { models: new GoogleGenAI({ apiKey: env.GEMINI_API_KEY }).models, settings: settingsFrom(env) }
}

function intParam(v: string): number {
  const n = Number(v)
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(404, '找不到')
  return n
}

async function tripOr404(env: Env, id: number) {
  const trip = await db.getTrip(env.DB, id)
  if (!trip) throw new HttpError(404, '找不到這趟旅程')
  return trip
}

async function readFile(env: Env, file: File): Promise<Uint8Array> {
  const { maxUploadBytes } = settingsFrom(env)
  if (file.size > maxUploadBytes) throw new HttpError(413, `檔案超過 ${maxUploadBytes / 1024 / 1024} MB`)
  return new Uint8Array(await file.arrayBuffer())
}

function imageType(file: File): string {
  const name = file.name.toLowerCase()
  const type = file.type.toLowerCase() || (name.endsWith('.heic') ? 'image/heic' : name.endsWith('.heif') ? 'image/heif' : '')
  if (!IMAGE_TYPES.has(type)) throw new HttpError(415, '不支援這種圖片格式')
  return type
}

async function pdfText(data: Uint8Array): Promise<string | null> {
  try {
    // unpdf 會轉移 buffer 所有權，傳一份複本
    const { text } = await extractText(data.slice(), { mergePages: true })
    return text.trim() || null // 掃描檔沒有文字層 → null，代號會標成待確認
  } catch (e) {
    console.warn('PDF 文字抽取失敗', e)
    return null
  }
}

const isFile = (v: unknown): v is File => v instanceof File && v.size > 0

// ---- routes --------------------------------------------------------------------

app.get('/api/health', (c) => c.json({ ok: true, ai: !!c.env.GEMINI_API_KEY }))

app.get('/api/trips', async (c) => c.json(await db.listTrips(c.env.DB)))

app.post('/api/trips', async (c) => {
  const body = await c.req.json<{ name?: unknown; timezone?: unknown }>().catch(() => ({}) as Record<string, unknown>)
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 100) throw new HttpError(422, '旅程名稱必須是 1～100 個字')
  const tz = body.timezone ?? 'Asia/Tokyo'
  if (!isValidTimeZone(tz)) throw new HttpError(422, `未知的時區：${tz}`)
  return c.json(await db.createTrip(c.env.DB, name, tz), 201)
})

app.get('/api/trips/:id/events', async (c) => {
  const id = intParam(c.req.param('id'))
  await tripOr404(c.env, id)
  return c.json(await db.listEvents(c.env.DB, id))
})

app.post('/api/trips/:id/ingest', async (c) => {
  const trip = await tripOr404(c.env, intParam(c.req.param('id')))
  const form = await c.req.parseBody()
  const file = form.file
  const text = typeof form.text === 'string' ? form.text.trim() : ''

  let sourceType: string
  let rawText: string | null
  let filename: string | null = null
  const input: Parameters<typeof extractEvents>[1] = { today: nowIn(trip.timezone).date, defaultTz: trip.timezone }

  if (isFile(file)) {
    const data = await readFile(c.env, file)
    filename = file.name
    const name = file.name.toLowerCase()
    if (file.type === 'application/pdf' || name.endsWith('.pdf')) {
      sourceType = 'pdf'
      rawText = await pdfText(data)
      input.pdf = data
    } else if (file.type.startsWith('image/') || /\.(heic|heif)$/.test(name)) {
      sourceType = 'image' // 沒有原文可比對 → 代號一律待確認
      rawText = null
      input.image = { data, mimeType: imageType(file) }
    } else {
      sourceType = 'text'
      rawText = new TextDecoder().decode(data)
      input.text = rawText
    }
  } else if (text) {
    sourceType = 'text'
    rawText = text
    input.text = text
  } else {
    throw new HttpError(422, '請貼上文字或上傳檔案')
  }
  if (rawText && rawText.length > MAX_TEXT_CHARS) throw new HttpError(413, '內容太長，請只貼上確認信的主要部分')

  const extracted = await extractEvents(aiDeps(c.env), input)
  if (!extracted.length) throw new HttpError(422, '沒有從內容中找到行程資訊')

  const saved = await db.insertDocumentWithEvents(
    c.env.DB,
    trip.id,
    { sourceType, filename, rawText },
    extracted.map((e) => ({ ...e, booking_code_verified: codeInText(e.booking_code, rawText) })),
  )
  return c.json({ document_id: saved.documentId, events: saved.events }, 201)
})

const PATCH_STRING_FIELDS = ['start_at', 'end_at', 'location', 'booking_code', 'summary'] as const

app.patch('/api/events/:id', async (c) => {
  const id = intParam(c.req.param('id'))
  if (!(await db.getEvent(c.env.DB, id))) throw new HttpError(404, '找不到這筆行程')
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>)
  const changes: Partial<db.EventData> = {}

  if ('category' in body) {
    if (!(db.CATEGORIES as readonly unknown[]).includes(body.category)) throw new HttpError(422, '未知的分類')
    changes.category = body.category as string
  }
  if ('title' in body) {
    if (typeof body.title !== 'string' || !body.title.trim()) throw new HttpError(422, '標題不可空白')
    changes.title = body.title.trim()
  }
  for (const k of PATCH_STRING_FIELDS) {
    if (!(k in body)) continue
    if (body[k] !== null && typeof body[k] !== 'string') throw new HttpError(422, `${k} 必須是字串或 null`)
    // summary 不可為 null，清空時存空字串
    ;(changes as Record<string, unknown>)[k] = k === 'summary' ? (body[k] ?? '') : body[k]
  }
  for (const k of ['timezone', 'end_timezone'] as const) {
    if (!(k in body)) continue
    if (body[k] !== null && !isValidTimeZone(body[k])) throw new HttpError(422, `未知的時區：${body[k]}`)
    changes[k] = body[k] as string | null
  }
  if ('booking_code_verified' in body) {
    if (typeof body.booking_code_verified !== 'boolean') throw new HttpError(422, 'booking_code_verified 必須是布林值')
    changes.booking_code_verified = body.booking_code_verified
  } else if ('booking_code' in changes) {
    changes.booking_code_verified = true // 使用者親手改的代號就視為已確認
  }
  return c.json(await db.updateEvent(c.env.DB, id, changes))
})

app.delete('/api/events/:id', async (c) => {
  if (!(await db.deleteEvent(c.env.DB, intParam(c.req.param('id'))))) throw new HttpError(404, '找不到這筆行程')
  return c.body(null, 204)
})

app.post('/api/trips/:id/ask', async (c) => {
  const trip = await tripOr404(c.env, intParam(c.req.param('id')))
  const body = await c.req.json<{ question?: unknown }>().catch(() => ({}) as Record<string, unknown>)
  const question = typeof body.question === 'string' ? body.question.trim() : ''
  if (!question || question.length > 500) throw new HttpError(422, '問題必須是 1～500 個字')

  const events = await db.listEvents(c.env.DB, trip.id)
  const result = await answerQuestion(aiDeps(c.env), trip, events, question)
  // 卡片內容（尤其是代號）一律取自資料庫，不採用模型轉述的版本
  const byId = new Map(events.map((e) => [e.id, e]))
  const cited = [...new Set(result.event_ids)].flatMap((i) => byId.get(i) ?? [])
  return c.json({ answer: result.answer, events: cited })
})

/** 回傳 application/x-ndjson：rule… → item… → suggestion → done（或 error） */
app.post('/api/menu', async (c) => {
  const deps = aiDeps(c.env)
  const form = await c.req.parseBody()
  const image = form.image
  if (!isFile(image)) throw new HttpError(422, '請上傳菜單照片')
  const note = typeof form.note === 'string' ? form.note.slice(0, 300) : ''
  const img = { data: await readFile(c.env, image), mimeType: imageType(image) }

  const enc = new TextEncoder()
  const line = (o: unknown) => enc.encode(`${JSON.stringify(o)}\n`)
  const body = new ReadableStream({
    async start(controller) {
      try {
        for await (const item of analyzeMenuStream(deps, img, note)) controller.enqueue(line(item))
        controller.enqueue(line({ type: 'done' }))
      } catch (e) {
        console.error('menu stream failed', e)
        controller.enqueue(line({ type: 'error', message: '菜單解析失敗，請重試' }))
      } finally {
        controller.close()
      }
    },
  })
  return new Response(body, {
    headers: { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' },
  })
})

app.all('/api/*', (c) => c.json({ detail: 'not found' }, 404))

export default app
