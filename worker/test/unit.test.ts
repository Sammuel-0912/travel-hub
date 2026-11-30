import { ApiError, type GenerateContentParameters, type GenerateContentResponse } from '@google/genai'
import { describe, expect, it, vi } from 'vitest'
import {
  type AiDeps,
  analyzeMenuStream,
  answerQuestion,
  buildAskContext,
  cleanEvent,
  normDt,
  parseMenuLine,
  TIMEOUTS,
  toBase64,
} from '../src/ai'
import { settingsFrom } from '../src/env'
import { isValidTimeZone, nowIn } from '../src/time'
import { codeInText } from '../src/verify'

const EMAIL = `近畿日本鉄道 特急券のご予約確認
予約番号：ＫＮ－４８２９１７
12月3日 大阪難波 9:10発 → 伊勢市 10:52着`

describe('codeInText', () => {
  it('handles full-width characters and separators', () => {
    expect(codeInText('KN482917', EMAIL)).toBe(true)
    expect(codeInText('kn-482917', EMAIL)).toBe(true)
    expect(codeInText('KN482918', EMAIL)).toBe(false)
    expect(codeInText('KN', EMAIL)).toBe(false) // 太短不算
    expect(codeInText('ABC123', null)).toBe(false)
  })
})

describe('cleanEvent', () => {
  it('normalizes model output', () => {
    const e = cleanEvent(
      { category: 'Flight', title: ' CI156 ', start_at: '2026-12-01 8:30:00', end_at: '2026-12-01T12:45',
        timezone: 'Asia/Taipei', end_timezone: 'Asia/Tokyo', booking_code: ' ', summary: null },
      'Asia/Tokyo',
    )
    expect(e).toMatchObject({ category: 'flight', title: 'CI156', start_at: '2026-12-01T08:30', end_timezone: 'Asia/Tokyo', booking_code: null, summary: '' })
  })
  it('falls back on unknown category and timezone', () => {
    const e = cleanEvent({ category: 'spaceship', timezone: 'Mars/Base' }, 'Asia/Tokyo')
    expect(e.category).toBe('other')
    expect(e.timezone).toBe('Asia/Tokyo')
    expect(e.title).toBe('未命名行程')
  })
  it('stores booking codes half-width', () => {
    expect(cleanEvent({ booking_code: 'Ｋ２６－０８３１４' }, 'Asia/Tokyo').booking_code).toBe('K26-08314')
  })
  it('drops end_timezone equal to timezone', () => {
    expect(cleanEvent({ timezone: 'Asia/Tokyo', end_timezone: 'Asia/Tokyo' }, 'Asia/Tokyo').end_timezone).toBeNull()
  })
  it('normDt rejects garbage', () => {
    expect(normDt('明天')).toBeNull()
    expect(normDt('2026-12-03')).toBe('2026-12-03')
  })
})

describe('parseMenuLine', () => {
  it('tolerates noise', () => {
    expect(parseMenuLine('```json')).toBeNull()
    expect(parseMenuLine('{"type":"rule","text":"現金のみ"},')).toEqual({ type: 'rule', text: '現金のみ' })
    expect(parseMenuLine('{"type":"unknown"}')).toBeNull()
    expect(parseMenuLine('{"type":"item","original_name":"刺身盛り"}')).toBeNull() // 缺必要欄位
  })
  it('fills item defaults', () => {
    const item = parseMenuLine('{"type":"item","original_name":"刺身盛り","translated_name":"生魚片拼盤"}')
    expect(item).toMatchObject({ category: '其他', dietary: [], is_recommended: false, price: null })
  })
})

describe('time', () => {
  it('computes the local date in the trip timezone', () => {
    // 台北 2026-11-30 23:30 = 東京 2026-12-01 00:30（星期二）
    const n = nowIn('Asia/Tokyo', new Date('2026-11-30T15:30:00Z'))
    expect(n).toEqual({ date: '2026-12-01', time: '00:30', weekday: 2 })
    expect(isValidTimeZone('Asia/Tokyo')).toBe(true)
    expect(isValidTimeZone('Mars/Base')).toBe(false)
  })
  it('puts the local time into the ask context', () => {
    const ctx = buildAskContext({ id: 1, name: 't', timezone: 'Asia/Tokyo', created_at: '' }, [], new Date('2026-11-30T15:30:00Z'))
    expect(ctx).toContain('現在時間：2026-12-01 00:30（星期二，Asia/Tokyo）')
    expect(ctx).toContain('尚無任何行程')
  })
})

it('toBase64 handles large buffers', () => {
  const bytes = new Uint8Array(100_000).map((_, i) => i % 256)
  expect(Buffer.from(toBase64(bytes), 'base64').equals(Buffer.from(bytes))).toBe(true)
})

// ---- 模型備援 ------------------------------------------------------------------

type Outcome = string | string[] | Error | 'hang'

function fakeDeps(outcomes: Outcome[]) {
  const calls: { model: string; config: GenerateContentParameters['config'] }[] = []
  const next = async (p: GenerateContentParameters) => {
    calls.push({ model: p.model, config: p.config })
    const out = outcomes.shift()!
    if (out === 'hang') return new Promise<never>(() => {})
    if (out instanceof Error) throw out
    return out
  }
  const deps: AiDeps = {
    settings: settingsFrom({
      GEMINI_MODEL_TEXT: 'primary', GEMINI_MODEL_TEXT_FALLBACK: 'backup',
      GEMINI_MODEL_VISION: 'v-primary', GEMINI_MODEL_VISION_FALLBACK: 'v-backup',
    }),
    models: {
      async generateContent(p) {
        return { text: (await next(p)) as string } as GenerateContentResponse
      },
      async generateContentStream(p) {
        const pieces = (await next(p)) as string[]
        return (async function* () {
          for (const text of pieces) yield { text } as GenerateContentResponse
        })()
      },
    },
  }
  return { deps, calls }
}

const overloaded = () => new ApiError({ message: 'high demand', status: 503 })
const trip = { id: 1, name: 't', timezone: 'Asia/Tokyo', created_at: '' }
const collect = async <T>(g: AsyncGenerator<T>) => {
  const out: T[] = []
  for await (const x of g) out.push(x)
  return out
}
const img = { data: new Uint8Array([1, 2, 3]), mimeType: 'image/jpeg' }

describe('fallback', () => {
  it('falls back when the primary model is overloaded', async () => {
    const { deps, calls } = fakeDeps([overloaded(), '{"answer":"ok","event_ids":[3,"x"]}'])
    expect(await answerQuestion(deps, trip, [], '?')).toEqual({ answer: 'ok', event_ids: [3] })
    expect(calls.map((c) => c.model)).toEqual(['primary', 'backup'])
  })

  it('does not fall back on client errors', async () => {
    const { deps, calls } = fakeDeps([new ApiError({ message: 'bad', status: 400 })])
    await expect(answerQuestion(deps, trip, [], '?')).rejects.toThrow('模型呼叫失敗')
    expect(calls.map((c) => c.model)).toEqual(['primary'])
  })

  it('applies low thinking by default', async () => {
    const { deps, calls } = fakeDeps(['{"answer":"ok","event_ids":[]}'])
    await answerQuestion(deps, trip, [], '?')
    expect(calls[0].config?.thinkingConfig?.thinkingLevel).toBe('LOW')
  })

  it('menu stream falls back before the first line', async () => {
    const { deps, calls } = fakeDeps([overloaded(), ['{"type":"rule","text":"お通し"}\n{"type":"sugg', 'estion","text":"x"}']])
    expect((await collect(analyzeMenuStream(deps, img, ''))).map((x) => x.type)).toEqual(['rule', 'suggestion'])
    expect(calls.map((c) => c.model)).toEqual(['v-primary', 'v-backup'])
  })

  it('menu stream falls back when the primary hangs', async () => {
    vi.spyOn(TIMEOUTS, 'menuFirstChunkMs', 'get').mockReturnValue(20)
    const { deps, calls } = fakeDeps(['hang', ['{"type":"rule","text":"現金のみ"}']])
    expect(await collect(analyzeMenuStream(deps, img, ''))).toEqual([{ type: 'rule', text: '現金のみ' }])
    expect(calls.map((c) => c.model)).toEqual(['v-primary', 'v-backup'])
    vi.restoreAllMocks()
  })
})
