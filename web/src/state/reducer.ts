import { MAX_TRACK_IDS } from '../api/history'
import type { Aircraft, Coverage, CoverageGrid, MapConfig, Playback, Receiver, Stats, TrackPoint } from '../api/types'
import type { WatchEntry } from '../api/watchlist'
import { dataNow } from '../map/style'
import { emergencyOf, newAgeMs } from '../table/rows'

/** Trail window until the server's "trails" message arrives. */
export const DEFAULT_TRAIL_WINDOW_MS = 10 * 60 * 1000

export type ConnState = 'connecting' | 'connected' | 'reconnecting' | 'down'

export type TrailPoint = TrackPoint

/** Toasts shown at once; older ones are dropped. */
export const MAX_WATCH_ALERTS = 5

/** WatchAlert is a toast for a watched aircraft that appeared live. */
/** WatchAlert is a toast: a watched aircraft that appeared, or (emergency set) an aircraft that declared one. */
export interface WatchAlert {
  id: number
  icao: string
  callsign?: string
  note?: string
  emergency?: string // the emergency text, e.g. "7700 (general)"
}

export interface State {
  conn: ConnState
  receiver: Receiver | null
  map: MapConfig | null
  coverage: Coverage | null
  coverageGrid: CoverageGrid | null
  stats: Stats | null
  aircraft: ReadonlyMap<string, Aircraft> // keyed by ICAO, in server order (sorted by ICAO)
  trails: ReadonlyMap<string, readonly TrailPoint[]> // from the server's track buffer, by ICAO
  trailWindowMs: number // data time kept before each trail's newest point
  selected: string | null
  historyIcao: string | null // an aircraft not on the map, shown from the history only (search, ?history=)
  historyFor: string | null // the aircraft whose stored flights historyTracks shows
  historyTracks: readonly number[] // flight ids shown on the map, at most MAX_TRACK_IDS
  historyProfile: number | null // the flight of historyFor whose profile is open
  historyFitted: string | null // the aircraft the map was last fitted to automatically
  fitSeq: number // incremented when the map should fit the shown tracks
  editing: string | null // the aircraft whose reference data is being edited (selected or history-only); its selection outlives it
  held: Aircraft | null // last known data of the edited aircraft after it left the snapshots
  pendingSelect: string | null // aircraft to select once a snapshot contains it (from a shared link)
  pendingAfterSeek: boolean // pendingSelect waits for the snapshots after a seek (the next full trails message)
  panSeq: number // incremented when the map should pan to the selection (selection from the table)
  playback: Playback | null // tape counter state; null when the server has no playback
  playbackError: string | null // the last error the server returned for a playback command
  watchlist: ReadonlyMap<string, WatchEntry> | null // by ICAO; null until the server sends it (history off)
  watchAlerts: readonly WatchAlert[] // oldest first
  watchAlerted: ReadonlySet<string> // icao@firstSeen of the watched aircraft present, alerted or there before
  alertSeq: number // id of the newest alert
  emergencies: ReadonlySet<string> | null // icao@code of the live emergencies; null until the first live snapshot
}

export type Action =
  | { type: 'connection'; conn: ConnState }
  | { type: 'receiver'; receiver: Receiver }
  | { type: 'map'; map: MapConfig }
  | { type: 'coverage'; coverage: Coverage }
  | { type: 'coverageGrid'; grid: CoverageGrid }
  | { type: 'stats'; stats: Stats }
  | { type: 'playback'; playback: Playback }
  | { type: 'playbackError'; message: string }
  | { type: 'clearPlaybackError' }
  | { type: 'trails'; windowMs: number; trails: Record<string, TrailPoint[]> }
  | { type: 'trailPoints'; points: Record<string, TrailPoint[]> }
  | { type: 'snapshot'; aircraft: Aircraft[] }
  | { type: 'select'; icao: string; pan?: boolean }
  | { type: 'showHistory'; icao: string }
  | { type: 'clearSelection' } // closes the panel; the shown tracks stay
  | { type: 'clearTracks' }
  | { type: 'selectAfterSeek'; icao: string }
  | { type: 'editing'; icao: string | null }
  | { type: 'historyTracks'; icao: string; ids: readonly number[] }
  | { type: 'fitTracks' }
  | { type: 'historyProfile'; icao: string; id: number | null }
  | { type: 'watchlist'; list: readonly WatchEntry[] }
  | { type: 'dismissAlert'; id: number }

export const initialState: State = {
  conn: 'connecting',
  receiver: null,
  map: null,
  coverage: null,
  coverageGrid: null,
  stats: null,
  aircraft: new Map(),
  trails: new Map(),
  trailWindowMs: DEFAULT_TRAIL_WINDOW_MS,
  selected: null,
  historyIcao: null,
  historyFor: null,
  historyTracks: [],
  historyProfile: null,
  historyFitted: null,
  fitSeq: 0,
  editing: null,
  held: null,
  pendingSelect: null,
  pendingAfterSeek: false,
  panSeq: 0,
  playback: null,
  playbackError: null,
  watchlist: null,
  watchAlerts: [],
  watchAlerted: new Set(),
  alertSeq: 0,
  emergencies: null,
}

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'connection':
      // a dropped connection ends its playback session: the server starts the next one live
      return state.conn === action.conn
        ? state
        : { ...state, conn: action.conn, playback: action.conn === 'connected' ? state.playback : null }
    case 'receiver':
      return { ...state, receiver: action.receiver }
    case 'map':
      return { ...state, map: action.map }
    case 'coverage':
      return { ...state, coverage: action.coverage }
    case 'coverageGrid':
      return { ...state, coverageGrid: action.grid }
    case 'stats':
      return { ...state, stats: action.stats }
    case 'playback':
      // alerts from the first snapshot of a session (sent before its status) are not live
      return {
        ...state,
        playback: action.playback,
        ...(action.playback.mode === 'playback' && state.playback?.mode !== 'playback' && { watchAlerts: [] }),
      }
    case 'playbackError':
      return { ...state, playbackError: action.message }
    case 'clearPlaybackError':
      return state.playbackError === null ? state : { ...state, playbackError: null }
    case 'trails': {
      const trails = new Map<string, readonly TrailPoint[]>()
      for (const [icao, points] of Object.entries(action.trails)) {
        const trail = appendTrail([], points, action.windowMs)
        if (trail.length > 0) {
          trails.set(icao, trail)
        }
      }
      // a full trails message follows every seek: a selection waiting for it may now apply
      return { ...state, trails, trailWindowMs: action.windowMs, pendingAfterSeek: false }
    }
    case 'trailPoints':
      return applyTrailPoints(state, action.points)
    case 'snapshot':
      return emergencyAlerts(watchAlerts(applySnapshot(state, action.aircraft), true))
    case 'watchlist': {
      const watchlist = new Map(action.list.map((e) => [e.icao, e]))
      // an aircraft watched while it is on the map is not an arrival
      return watchAlerts({ ...state, watchlist }, false)
    }
    case 'dismissAlert':
      return { ...state, watchAlerts: state.watchAlerts.filter((a) => a.id !== action.id) }
    case 'select':
      if (!state.aircraft.has(action.icao)) {
        return state
      }
      return {
        ...state,
        selected: action.icao,
        historyIcao: null,
        ...tracksFor(state, action.icao),
        ...(action.icao !== state.selected && { editing: null, held: null }),
        pendingSelect: null,
        pendingAfterSeek: false,
        panSeq: action.pan === true ? state.panSeq + 1 : state.panSeq,
      }
    case 'showHistory': {
      // an aircraft on the map is selected as from the table; any other is shown from its history
      const a = state.aircraft.get(action.icao)
      if (a !== undefined) {
        return reducer(state, { type: 'select', icao: action.icao, pan: a.hasPosition })
      }
      return {
        ...state,
        selected: null,
        historyIcao: action.icao,
        ...tracksFor(state, action.icao),
        editing: null,
        held: null,
        pendingSelect: null,
        pendingAfterSeek: false,
      }
    }
    case 'clearSelection':
      return state.selected === null &&
        state.pendingSelect === null &&
        state.historyIcao === null &&
        state.historyProfile === null
        ? state
        : {
            ...state,
            selected: null,
            historyIcao: null,
            historyProfile: null,
            historyFor: state.historyTracks.length > 0 ? state.historyFor : null,
            editing: null,
            held: null,
            pendingSelect: null,
            pendingAfterSeek: false,
          }
    case 'clearTracks':
      return state.historyTracks.length === 0 && state.historyProfile === null
        ? state
        : { ...state, historyTracks: [], historyProfile: null, historyFor: null, historyFitted: null }
    case 'selectAfterSeek':
      // the aircraft's history shows until it appears on the map, which may be after the seek point
      return {
        ...state,
        selected: null,
        historyIcao: state.historyFor === action.icao ? action.icao : null,
        ...tracksFor(state, action.icao),
        editing: null,
        held: null,
        pendingSelect: action.icao,
        pendingAfterSeek: true,
      }
    case 'editing':
      if (action.icao !== null) {
        // the live panel or the panel of an aircraft shown from its history
        return action.icao === state.selected || action.icao === state.historyIcao ? { ...state, editing: action.icao } : state
      }
      // the edit ends: an aircraft that is no longer received closes with it
      return state.held === null
        ? { ...state, editing: null }
        : { ...state, editing: null, held: null, selected: null }
    case 'historyTracks': {
      const ids = [...new Set(action.ids)].slice(0, MAX_TRACK_IDS)
      const fit = ids.length > 0 && state.historyFitted !== action.icao
      const profile = state.historyFor === action.icao ? state.historyProfile : null
      return {
        ...state,
        historyFor: ids.length > 0 || profile !== null ? action.icao : null,
        historyTracks: ids,
        historyProfile: profile,
        ...(fit && { historyFitted: action.icao, fitSeq: state.fitSeq + 1 }),
      }
    }
    case 'historyProfile': {
      // opening a profile also shows its track when there is room, so the chart's hover has a point on the map
      const own = state.historyFor === action.icao
      const tracks = own ? state.historyTracks : []
      if (action.id === null) {
        return { ...state, historyProfile: null, historyFor: tracks.length > 0 ? action.icao : null, historyTracks: tracks }
      }
      const owned = { ...state, historyFor: action.icao, historyTracks: tracks }
      const add = !tracks.includes(action.id) && tracks.length < MAX_TRACK_IDS
      const next = add
        ? reducer(owned, { type: 'historyTracks', icao: action.icao, ids: [...tracks, action.id] })
        : owned
      return { ...next, historyFor: action.icao, historyProfile: action.id }
    }
    case 'fitTracks':
      return state.historyTracks.length === 0 ? state : { ...state, fitSeq: state.fitSeq + 1 }
  }
}

/**
 * watchAlerts records the watched aircraft present (by icao@firstSeen) and, with alert, adds a toast for each one not
 * recorded before that was first seen under NEW_ROW_MS ago (data time): an aircraft that appeared, or expired and
 * came back. Nothing changes in playback, so the live set survives a session.
 */
function watchAlerts(state: State, alert: boolean): State {
  if (state.watchlist === null || state.playback?.mode === 'playback') {
    return state
  }
  const now = dataNow(state.aircraft.values())
  const present = new Set<string>()
  const added: WatchAlert[] = []
  let seq = state.alertSeq
  for (const icao of state.watchlist.keys()) {
    const a = state.aircraft.get(icao)
    if (a === undefined) {
      continue
    }
    const key = `${icao}@${a.firstSeen}`
    present.add(key)
    if (alert && !state.watchAlerted.has(key) && newAgeMs(a, now) !== undefined) {
      seq++
      const note = state.watchlist.get(icao)?.note
      added.push({ id: seq, icao, ...(a.callsign !== undefined && { callsign: a.callsign }), ...(note !== undefined && { note }) })
    }
  }
  if (added.length === 0 && present.size === state.watchAlerted.size && [...present].every((k) => state.watchAlerted.has(k))) {
    return state
  }
  return {
    ...state,
    watchAlerted: present,
    alertSeq: seq,
    watchAlerts: added.length === 0 ? state.watchAlerts : [...state.watchAlerts, ...added].slice(-MAX_WATCH_ALERTS),
  }
}

/**
 * emergencyAlerts adds a toast for each live emergency (by icao@code) not present in the previous snapshot: an
 * aircraft that declared one, or arrived with one. The first live snapshot only records them, and nothing changes
 * in playback.
 */
function emergencyAlerts(state: State): State {
  if (state.playback?.mode === 'playback') {
    return state
  }
  const present = new Set<string>()
  const added: WatchAlert[] = []
  let seq = state.alertSeq
  for (const a of state.aircraft.values()) {
    const e = emergencyOf(a)
    if (e === undefined) {
      continue
    }
    const key = `${a.icao}@${e.code}`
    present.add(key)
    if (state.emergencies !== null && !state.emergencies.has(key)) {
      seq++
      added.push({ id: seq, icao: a.icao, ...(a.callsign !== undefined && { callsign: a.callsign }), emergency: e.text })
    }
  }
  const prev = state.emergencies
  if (prev !== null && added.length === 0 && present.size === prev.size && [...present].every((k) => prev.has(k))) {
    return state
  }
  return {
    ...state,
    emergencies: present,
    alertSeq: seq,
    watchAlerts: added.length === 0 ? state.watchAlerts : [...state.watchAlerts, ...added].slice(-MAX_WATCH_ALERTS),
  }
}

/** tracksFor keeps the shown tracks when icao is the aircraft they belong to and clears them otherwise. */
function tracksFor(state: State, icao: string | null): Partial<State> {
  return icao !== null && icao === state.historyFor
    ? {}
    : {
        historyFor: null,
        historyTracks: [],
        historyProfile: null,
        historyFitted: icao === state.historyFitted ? icao : null,
      }
}

/**
 * applySnapshot replaces the aircraft table with a full snapshot and drops trails and the selection of aircraft
 * that are gone, except an aircraft being edited: its selection stays, with its last known data in held. A pending
 * selection is applied (with a pan when the aircraft has a position) once the aircraft is in the snapshot, and a
 * history-only aircraft becomes the selection when it appears. A gone selection with stored tracks shown becomes
 * history-only.
 */
function applySnapshot(state: State, list: Aircraft[]): State {
  const aircraft = new Map<string, Aircraft>()
  for (const a of list) {
    aircraft.set(a.icao, a)
  }
  let trails = state.trails
  if ([...trails.keys()].some((icao) => !aircraft.has(icao))) {
    trails = new Map([...trails].filter(([icao]) => aircraft.has(icao)))
  }
  const pending =
    state.pendingSelect === null || state.pendingAfterSeek ? undefined : aircraft.get(state.pendingSelect)
  if (pending !== undefined) {
    return {
      ...state,
      aircraft,
      trails,
      selected: pending.icao,
      historyIcao: null,
      ...tracksFor(state, pending.icao),
      editing: null,
      held: null,
      pendingSelect: null,
      panSeq: pending.hasPosition ? state.panSeq + 1 : state.panSeq,
    }
  }
  // a history-only aircraft that appears on the map becomes the selection
  const back = state.historyIcao === null ? undefined : aircraft.get(state.historyIcao)
  if (back !== undefined) {
    return { ...state, aircraft, trails, selected: back.icao, historyIcao: null }
  }
  if (state.selected === null || aircraft.has(state.selected)) {
    return { ...state, aircraft, trails, held: null }
  }
  if (state.editing === state.selected) {
    const held = state.aircraft.get(state.selected) ?? state.held
    return { ...state, aircraft, trails, held }
  }
  // a gone aircraft whose stored tracks are shown stays open from its history
  if (state.historyFor === state.selected && (state.historyTracks.length > 0 || state.historyProfile !== null)) {
    return { ...state, aircraft, trails, selected: null, historyIcao: state.selected, editing: null, held: null }
  }
  return { ...state, aircraft, trails, selected: null, editing: null, held: null }
}

/** applyTrailPoints appends new server points to the trails; the state is unchanged when nothing is new. */
function applyTrailPoints(state: State, points: Record<string, TrailPoint[]>): State {
  let trails: Map<string, readonly TrailPoint[]> | undefined
  for (const [icao, pts] of Object.entries(points)) {
    const old = state.trails.get(icao) ?? []
    const trail = appendTrail(old, pts, state.trailWindowMs)
    if (trail !== old) {
      trails ??= new Map(state.trails)
      trails.set(icao, trail)
    }
  }
  return trails === undefined ? state : { ...state, trails }
}

/**
 * appendTrail appends the points newer than the trail's last one and drops points older than windowMs before the
 * newest (data time, so replays trim correctly). Returns the same array when nothing was appended.
 */
export function appendTrail(trail: readonly TrailPoint[], points: readonly TrailPoint[], windowMs: number): readonly TrailPoint[] {
  const last = trail.at(-1)?.t ?? -Infinity
  const fresh = points.filter((p) => p.t > last)
  const newest = fresh.at(-1)
  if (newest === undefined) {
    return trail
  }
  const next = [...trail, ...fresh]
  const start = next.findIndex((p) => p.t >= newest.t - windowMs)
  return start > 0 ? next.slice(start) : next
}
