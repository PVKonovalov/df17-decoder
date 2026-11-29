import { putReference } from './reference'
import type { HistoryFlight } from './types'

type Keys<T> = Record<keyof T, true>

/** history.WatchEntry: one watched aircraft (GET /api/watchlist, the "watchlist" WebSocket message). */
export interface WatchEntry {
  icao: string
  note?: string
  added: string
}

/** history.WatchedAircraft: totals over all time, flights/daysSeen/maxDistanceNm within the range. */
export interface WatchedAircraft extends WatchEntry {
  country?: string
  callsign?: string
  firstSeen?: string
  lastSeen?: string
  totalFlights: number
  live: boolean
  flights: number
  daysSeen: number
  maxDistanceNm?: number
}

/** history.WatchDay: watched aircraft seen on a local day. */
export interface WatchDay {
  day: string
  aircraft: number
  partial: boolean
}

/** history.WatchStats: GET /api/stats/watchlist?from=&to= */
export interface WatchStats {
  timezone: string
  aircraft: WatchedAircraft[]
  days: WatchDay[]
  recent: HistoryFlight[]
}

export const watchEntryKeys = { icao: true, note: true, added: true } satisfies Keys<WatchEntry>
export const watchedAircraftKeys = {
  ...watchEntryKeys,
  country: true,
  callsign: true,
  firstSeen: true,
  lastSeen: true,
  totalFlights: true,
  live: true,
  flights: true,
  daysSeen: true,
  maxDistanceNm: true,
} satisfies Keys<WatchedAircraft>
export const watchDayKeys = { day: true, aircraft: true, partial: true } satisfies Keys<WatchDay>
export const watchStatsKeys = { timezone: true, aircraft: true, days: true, recent: true } satisfies Keys<WatchStats>

export const watchUrl = (icao: string) => `/api/watchlist/${encodeURIComponent(icao)}`

/** setWatched adds icao to the watchlist (with note) or removes it; the server pushes the new list to every tab. */
export async function setWatched(icao: string, watched: boolean, note = ''): Promise<void> {
  if (watched) {
    await putReference<WatchEntry>(watchUrl(icao), { note })
    return
  }
  const r = await fetch(watchUrl(icao), { method: 'DELETE' })
  if (!r.ok) {
    throw new Error(`HTTP ${r.status}`)
  }
}
