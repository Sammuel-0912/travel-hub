export const CATEGORIES = ['flight', 'train', 'bus', 'hotel', 'restaurant', 'activity', 'other'] as const

export interface Trip {
  id: number
  name: string
  timezone: string
  created_at: string
}

export interface EventData {
  category: string
  title: string
  start_at: string | null
  end_at: string | null
  timezone: string | null
  end_timezone: string | null
  location: string | null
  booking_code: string | null
  booking_code_verified: boolean
  summary: string
}

export interface TripEvent extends EventData {
  id: number
  trip_id: number
  document_id: number | null
  updated_at: string
}

export const EVENT_FIELDS = [
  'category',
  'title',
  'start_at',
  'end_at',
  'timezone',
  'end_timezone',
  'location',
  'booking_code',
  'booking_code_verified',
  'summary',
] as const satisfies readonly (keyof EventData)[]

type EventRow = Omit<TripEvent, 'booking_code_verified'> & { booking_code_verified: number; created_at: string }

function toEvent(row: EventRow): TripEvent {
  const { created_at: _, ...rest } = row
  return { ...rest, booking_code_verified: !!row.booking_code_verified }
}

const dbValue = (v: unknown) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v)

// ---- trips -------------------------------------------------------------------

export const createTrip = (db: D1Database, name: string, timezone: string) =>
  db.prepare('INSERT INTO trips (name, timezone) VALUES (?, ?) RETURNING *').bind(name, timezone).first<Trip>()

export const getTrip = (db: D1Database, id: number) => db.prepare('SELECT * FROM trips WHERE id = ?').bind(id).first<Trip>()

export const listTrips = async (db: D1Database) =>
  (await db.prepare('SELECT * FROM trips ORDER BY id DESC').all<Trip>()).results

// ---- documents + events --------------------------------------------------------

/** 存原文與萃取出的多筆行程。D1 的 batch 是同一個交易，失敗會一起回滾。 */
export async function insertDocumentWithEvents(
  db: D1Database,
  tripId: number,
  doc: { sourceType: string; filename: string | null; rawText: string | null },
  events: EventData[],
): Promise<{ documentId: number; events: TripEvent[] }> {
  const cols = EVENT_FIELDS.join(', ')
  const marks = EVENT_FIELDS.map(() => '?').join(', ')
  // 用子查詢取剛插入的 document id，讓整批在同一個交易內完成
  const docId = '(SELECT id FROM documents WHERE trip_id = ? ORDER BY id DESC LIMIT 1)'
  const results = await db.batch([
    db
      .prepare('INSERT INTO documents (trip_id, source_type, filename, raw_text) VALUES (?, ?, ?, ?) RETURNING id')
      .bind(tripId, doc.sourceType, doc.filename, doc.rawText),
    ...events.map((e) =>
      db
        .prepare(`INSERT INTO events (trip_id, document_id, ${cols}) VALUES (?, ${docId}, ${marks}) RETURNING *`)
        .bind(tripId, tripId, ...EVENT_FIELDS.map((k) => dbValue(e[k]))),
    ),
  ])
  const documentId = (results[0].results[0] as { id: number }).id
  return { documentId, events: results.slice(1).map((r) => toEvent(r.results[0] as EventRow)) }
}

export async function getEvent(db: D1Database, id: number) {
  const row = await db.prepare('SELECT * FROM events WHERE id = ?').bind(id).first<EventRow>()
  return row ? toEvent(row) : null
}

export async function listEvents(db: D1Database, tripId: number) {
  const { results } = await db
    .prepare('SELECT * FROM events WHERE trip_id = ? ORDER BY start_at IS NULL, start_at, id')
    .bind(tripId)
    .all<EventRow>()
  return results.map(toEvent)
}

export async function updateEvent(db: D1Database, id: number, changes: Partial<EventData>) {
  const keys = EVENT_FIELDS.filter((k) => k in changes)
  if (keys.length) {
    await db
      .prepare(
        `UPDATE events SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?`,
      )
      .bind(...keys.map((k) => dbValue(changes[k])), id)
      .run()
  }
  return getEvent(db, id)
}

export async function deleteEvent(db: D1Database, id: number) {
  const r = await db.prepare('DELETE FROM events WHERE id = ?').bind(id).run()
  return r.meta.changes > 0
}
