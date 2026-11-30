import { useCallback, useEffect, useState } from 'react'
import { api } from './api'
import { getSelectedTrip, loadEvents, loadTrips, saveEvents, saveTrips, setSelectedTrip } from './store'
import type { Trip, TripEvent } from './types'

/** 先讀離線快取、再嘗試同步；有網路時自動更新快取。 */
export function useTripData() {
  const [trips, setTrips] = useState<Trip[]>([])
  const [tripId, setTripIdState] = useState<number | null>(getSelectedTrip)
  const [events, setEvents] = useState<TripEvent[]>([])
  const [syncedAt, setSyncedAt] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [syncError, setSyncError] = useState<string | null>(null)

  const setTripId = useCallback((id: number | null) => {
    setSelectedTrip(id)
    setTripIdState(id)
  }, [])

  useEffect(() => {
    loadTrips().then(setTrips)
  }, [])

  useEffect(() => {
    if (tripId == null) {
      setEvents([])
      setSyncedAt(null)
      return
    }
    loadEvents(tripId).then((cached) => {
      setEvents(cached?.events ?? [])
      setSyncedAt(cached?.syncedAt ?? null)
    })
  }, [tripId])

  const sync = useCallback(async () => {
    setSyncing(true)
    setSyncError(null)
    try {
      const fresh = await api.listTrips()
      setTrips(fresh)
      await saveTrips(fresh)
      let id = tripId
      if (id == null || !fresh.some((t) => t.id === id)) {
        id = fresh[0]?.id ?? null
        setTripId(id)
      }
      if (id != null) {
        const evs = await api.listEvents(id)
        await saveEvents(id, evs)
        setEvents(evs)
        setSyncedAt(new Date().toISOString())
      }
    } catch (e) {
      setSyncError(e instanceof Error ? e.message : String(e))
    } finally {
      setSyncing(false)
    }
  }, [tripId, setTripId])

  useEffect(() => {
    sync()
    const onVisible = () => document.visibilityState === 'visible' && sync()
    window.addEventListener('online', sync)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('online', sync)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [sync])

  const trip = trips.find((t) => t.id === tripId) ?? null
  return { trips, trip, tripId, setTripId, events, syncedAt, syncing, syncError, sync }
}
