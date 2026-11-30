import { useState } from 'react'
import { api } from '../api'
import type { Trip, TripEvent } from '../types'
import { EventCard } from './EventCard'

const SUGGESTIONS = ['明天的行程是什麼？', '今晚住哪裡？地址和訂房代號？', '下一班車是幾點？', '回程航班資訊']

export function Ask({ trip }: { trip: Trip }) {
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState<{ text: string; events: TripEvent[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const submit = async (q: string) => {
    if (!q.trim()) return
    setQuestion(q)
    setLoading(true)
    setError(null)
    try {
      const r = await api.ask(trip.id, q.trim())
      setAnswer({ text: r.answer, events: r.events })
    } catch (e) {
      setError(navigator.onLine ? (e instanceof Error ? e.message : String(e)) : '目前離線，問答需要網路。行程與代號可在「行程」頁離線查看。')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="page">
      <form
        className="ask-form"
        onSubmit={(e) => {
          e.preventDefault()
          submit(question)
        }}
      >
        <input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="明天搭幾點的特急？代號多少？" enterKeyHint="send" />
        <button disabled={loading || !question.trim()}>{loading ? '…' : '問'}</button>
      </form>
      <div className="chips">
        {SUGGESTIONS.map((s) => (
          <button key={s} className="chip" onClick={() => submit(s)} disabled={loading}>
            {s}
          </button>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
      {answer && (
        <div className="answer">
          <p className="answer-text">{answer.text}</p>
          {answer.events.map((e) => (
            <EventCard key={e.id} event={e} />
          ))}
        </div>
      )}
    </div>
  )
}
