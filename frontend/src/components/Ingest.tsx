import { useState } from 'react'
import { api } from '../api'
import type { Trip, TripEvent } from '../types'
import { EventCard } from './EventCard'

export function Ingest({ trip, onIngested }: { trip: Trip; onIngested: () => void }) {
  const [text, setText] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<TripEvent[]>([])

  const submit = async () => {
    setLoading(true)
    setError(null)
    try {
      const r = await api.ingest(trip.id, file ? { file } : { text })
      setResult(r.events)
      setText('')
      setFile(null)
      onIngested()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="page">
      <p className="hint">貼上訂位確認信全文（機票、飯店、JR／私鐵、餐廳），或上傳 PDF／截圖。一封信有多筆行程也會自動拆開。</p>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={10} placeholder="在這裡貼上確認信…" disabled={!!file} />
      <label className="file">
        {file ? `📎 ${file.name}` : '📎 或選擇檔案（PDF／圖片／文字）'}
        <input type="file" accept="application/pdf,image/*,.txt,.eml" hidden onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </label>
      {file && <button className="link" onClick={() => setFile(null)}>取消檔案</button>}
      <button className="primary" disabled={loading || (!text.trim() && !file)} onClick={submit}>
        {loading ? '解析中…' : '匯入'}
      </button>
      {error && <p className="error">{error}</p>}
      {result.length > 0 && (
        <>
          <h3>已匯入 {result.length} 筆</h3>
          {result.map((e) => <EventCard key={e.id} event={e} />)}
        </>
      )}
    </div>
  )
}
