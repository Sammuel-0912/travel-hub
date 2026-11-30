import { useState } from 'react'
import { api } from '../api'
import { timeOf } from '../time'
import type { Category, TripEvent } from '../types'

const ICONS: Record<Category, string> = {
  flight: '✈️', train: '🚄', bus: '🚌', hotel: '🏨', restaurant: '🍽️', activity: '🎟️', other: '📌',
}
const TRANSPORT: Category[] = ['flight', 'train', 'bus']

interface Props {
  event: TripEvent
  kind?: 'start' | 'stay' | 'checkout'
  onChanged?: () => void
}

export function EventCard({ event, kind = 'start', onChanged }: Props) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)

  const start = timeOf(event.start_at)
  const end = timeOf(event.end_at)
  const time =
    kind === 'stay' ? '續住' : kind === 'checkout' ? `退房 ${end}`.trim() : event.category === 'hotel' ? `入住 ${start}`.trim() : [start, end].filter(Boolean).join(' – ')

  const copy = async (e: React.MouseEvent) => {
    e.stopPropagation()
    await navigator.clipboard?.writeText(event.booking_code ?? '')
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await fn()
      onChanged?.()
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const editCode = () => {
    const code = prompt('預約代號', event.booking_code ?? '')
    if (code !== null) run(() => api.updateEvent(event.id, { booking_code: code.trim() || null }))
  }

  return (
    <article className={`card ${kind !== 'start' ? 'card-muted' : ''}`} onClick={() => setOpen(!open)}>
      <div className="card-row">
        <span className="card-icon">{ICONS[event.category] ?? '📌'}</span>
        <div className="card-main">
          {time && <div className="card-time">{time}</div>}
          <div className="card-title">{event.title}</div>
          {event.location && (
            <div className="card-loc">
              {TRANSPORT.includes(event.category) ? (
                event.location
              ) : (
                <a
                  href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.location)}`}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => e.stopPropagation()}
                >
                  📍 {event.location}
                </a>
              )}
            </div>
          )}
        </div>
      </div>

      {event.booking_code && kind === 'start' && (
        <button className={`code ${event.booking_code_verified ? '' : 'code-unverified'}`} onClick={copy}>
          <span className="code-value">{event.booking_code}</span>
          <span className="code-hint">
            {copied ? '已複製' : event.booking_code_verified ? '點擊複製' : '⚠ 原文中找不到，請核對'}
          </span>
        </button>
      )}

      {open && (
        <div className="card-detail" onClick={(e) => e.stopPropagation()}>
          {event.summary && <p className="card-summary">{event.summary}</p>}
          {onChanged && (
            <div className="card-actions">
              {event.booking_code && !event.booking_code_verified && (
                <button disabled={busy} onClick={() => run(() => api.updateEvent(event.id, { booking_code_verified: true }))}>
                  代號正確
                </button>
              )}
              <button disabled={busy} onClick={editCode}>
                編輯代號
              </button>
              <button
                className="danger"
                disabled={busy}
                onClick={() => confirm(`刪除「${event.title}」？`) && run(() => api.deleteEvent(event.id))}
              >
                刪除
              </button>
            </div>
          )}
        </div>
      )}
    </article>
  )
}
