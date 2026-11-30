import type { MenuLine, Trip, TripEvent } from './types'

const TOKEN_KEY = 'travelhub.token'
export const getToken = () => localStorage.getItem(TOKEN_KEY) ?? ''
export const setToken = (token: string) =>
  token ? localStorage.setItem(TOKEN_KEY, token) : localStorage.removeItem(TOKEN_KEY)

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  const token = getToken()
  if (token) headers.set('Authorization', `Bearer ${token}`)
  // Cloudflare Access 登入過期時會把 API 請求轉址到登入頁；不跟隨轉址，改成明確的錯誤
  const res = await fetch(path, { ...init, headers, redirect: 'manual' })
  if (res.type === 'opaqueredirect') throw new ApiError(401, '登入已過期，請重新整理頁面再登入')
  if (!res.ok) {
    let message = `HTTP ${res.status}`
    try {
      const body = await res.json()
      if (typeof body.detail === 'string') message = body.detail
      else if (body.detail) message = JSON.stringify(body.detail)
    } catch {
      /* 非 JSON 錯誤頁 */
    }
    if (res.status === 401) message = '未授權：請重新整理頁面登入（自架版請到「設定」填入 Token）'
    throw new ApiError(res.status, message)
  }
  return res
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  return (await request(path, init)).json() as Promise<T>
}

const jsonBody = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

export const api = {
  listTrips: () => json<Trip[]>('/api/trips'),
  createTrip: (name: string, timezone: string) => json<Trip>('/api/trips', jsonBody('POST', { name, timezone })),
  listEvents: (tripId: number) => json<TripEvent[]>(`/api/trips/${tripId}/events`),

  ingest(tripId: number, input: { text?: string; file?: File }) {
    const form = new FormData()
    if (input.text) form.append('text', input.text)
    if (input.file) form.append('file', input.file)
    return json<{ document_id: number; events: TripEvent[] }>(`/api/trips/${tripId}/ingest`, {
      method: 'POST',
      body: form,
    })
  },

  updateEvent: (id: number, patch: Partial<TripEvent>) => json<TripEvent>(`/api/events/${id}`, jsonBody('PATCH', patch)),
  deleteEvent: async (id: number) => {
    await request(`/api/events/${id}`, { method: 'DELETE' })
  },

  ask: (tripId: number, question: string) =>
    json<{ answer: string; events: TripEvent[] }>(`/api/trips/${tripId}/ask`, jsonBody('POST', { question })),

  /** 菜單解析：讀 NDJSON 串流，每解析出一行就 yield 一次 */
  async *menu(image: Blob, note: string): AsyncGenerator<MenuLine> {
    const form = new FormData()
    form.append('image', image, 'menu.jpg')
    form.append('note', note)
    const res = await request('/api/menu', { method: 'POST', body: form })
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
    let buf = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += value
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (line) yield JSON.parse(line) as MenuLine
      }
    }
    if (buf.trim()) yield JSON.parse(buf) as MenuLine
  },
}
