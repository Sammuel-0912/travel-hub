// 離線快取：行程資料存在 IndexedDB，沒網路也能看時間軸與預約代號
import { get, set } from 'idb-keyval'
import type { Trip, TripEvent } from './types'

export interface CachedEvents {
  events: TripEvent[]
  syncedAt: string
}

export const loadTrips = async () => (await get<Trip[]>('trips')) ?? []
export const saveTrips = (trips: Trip[]) => set('trips', trips)
export const loadEvents = (tripId: number) => get<CachedEvents>(`events:${tripId}`)
export const saveEvents = (tripId: number, events: TripEvent[]) =>
  set(`events:${tripId}`, { events, syncedAt: new Date().toISOString() } satisfies CachedEvents)

const TRIP_KEY = 'travelhub.trip'
export const getSelectedTrip = () => Number(localStorage.getItem(TRIP_KEY)) || null
export const setSelectedTrip = (id: number | null) =>
  id == null ? localStorage.removeItem(TRIP_KEY) : localStorage.setItem(TRIP_KEY, String(id))
