import { useEffect, useRef } from 'react'
import { dateIn, dayLabel, groupByDay } from '../time'
import type { Trip, TripEvent } from '../types'
import { EventCard } from './EventCard'

interface Props {
  trip: Trip
  events: TripEvent[]
  onChanged: () => void
}

export function Timeline({ trip, events, onChanged }: Props) {
  const today = dateIn(trip.timezone)
  const days = groupByDay(events)
  const anchor = useRef<HTMLElement>(null)
  const scrolled = useRef(false)

  // 第一次有資料時捲到今天（或之後最近的一天）
  useEffect(() => {
    if (!scrolled.current && anchor.current) {
      anchor.current.scrollIntoView({ block: 'start' })
      scrolled.current = true
    }
  }, [days.length])

  if (!events.length) return <p className="empty">還沒有行程。到「匯入」貼上訂位確認信吧。</p>

  const anchorDate = days.find((d) => d.date && d.date >= today)?.date

  return (
    <div className="timeline">
      {days.map((day) => (
        <section
          key={day.date ?? 'undated'}
          ref={day.date === anchorDate ? anchor : undefined}
          className={`day ${day.date === today ? 'day-today' : ''} ${day.date && day.date < today ? 'day-past' : ''}`}
        >
          <h2 className="day-label">{day.date ? dayLabel(day.date, trip.timezone) : '日期未定'}</h2>
          {day.entries.map(({ event, kind }) => (
            <EventCard key={`${event.id}-${kind}`} event={event} kind={kind} onChanged={onChanged} />
          ))}
        </section>
      ))}
    </div>
  )
}
