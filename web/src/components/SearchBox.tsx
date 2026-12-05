import { Play } from 'lucide-react'
import { useEffect, useId, useRef, useState, type Dispatch } from 'react'
import type { AircraftMatch } from '../api/history'
import type { Aircraft } from '../api/types'
import { flightSeek } from '../deck/history'
import { isTyping } from '../deck/tape'
import type { Action } from '../state/reducer'

export const SEARCH_DEBOUNCE_MS = 250
export const SEARCH_LIMIT = 20

/** normalizeQuery trims and upper-cases a search text, as the server does. */
export function normalizeQuery(q: string): string {
  return q.trim().toUpperCase()
}

const HEX_RE = /^[0-9A-F]{1,6}$/

/**
 * matchesQuery mirrors history.MatchesSearch: a 1–6 digit hex q matches the address by prefix; any q matches the
 * callsign by prefix, or by substring from 3 characters. q must be normalized.
 */
export function matchesQuery(q: string, icao: string, callsign: string | undefined): boolean {
  if (q === '') {
    return false
  }
  if (HEX_RE.test(q) && icao.startsWith(q)) {
    return true
  }
  if (callsign === undefined || callsign === '') {
    return false
  }
  return callsign.startsWith(q) || (q.length >= 3 && callsign.includes(q))
}

const SQUAWK_RE = /^[0-7]{4}$/

/** matchesSquawk: a 4-digit octal q equals the live aircraft's squawk (the history doesn't search squawks). */
export function matchesSquawk(q: string, squawk: string | undefined): boolean {
  return SQUAWK_RE.test(q) && squawk === q
}

/** matchesLive: the header search text q finds the live aircraft a (ICAO, callsign or squawk), as the list does. */
export function matchesLive(q: string, a: Aircraft): boolean {
  const n = normalizeQuery(q)
  return n !== '' && (matchesSquawk(n, a.squawk) || matchesQuery(n, a.icao, a.callsign))
}

/**
 * liveMatches searches the aircraft on the map (ICAO, callsign, or squawk; squawkOnly: only those the history search
 * can't find), newest first, as search results without history counts.
 */
export function liveMatches(aircraft: ReadonlyMap<string, Aircraft>, q: string, limit = SEARCH_LIMIT, squawkOnly = false): AircraftMatch[] {
  const n = normalizeQuery(q)
  return [...aircraft.values()]
    .filter((a) => matchesSquawk(n, a.squawk) || (!squawkOnly && matchesQuery(n, a.icao, a.callsign)))
    .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen) || a.icao.localeCompare(b.icao))
    .slice(0, limit)
    .map((a) => ({
      icao: a.icao,
      ...(a.callsign !== undefined && { lastCallsign: a.callsign }),
      callsigns: a.callsign === undefined ? [] : [a.callsign],
      ...(a.country !== undefined && { country: a.country }),
      lastSeen: a.lastSeen,
      flights: 0,
      adsb: a.adsb,
      live: true,
    }))
}

/** searchUrl is the server search for q. */
export function searchUrl(q: string): string {
  return `/api/history/search?q=${encodeURIComponent(normalizeQuery(q))}&limit=${String(SEARCH_LIMIT)}`
}

const lastSeenText = (iso: string) => {
  const d = new Date(iso)
  const today = new Date().toDateString() === d.toDateString()
  return today ? d.toLocaleTimeString() : d.toLocaleString()
}

/**
 * useSearch returns the results for text after a SEARCH_DEBOUNCE_MS pause: from the server's history when history
 * is on, else from the aircraft on the map. null while nothing was searched yet.
 */
function useSearch(text: string, history: boolean, aircraft: ReadonlyMap<string, Aircraft>) {
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<{ q: string; rows: AircraftMatch[] } | null>(null)
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(normalizeQuery(text))
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      clearTimeout(t)
    }
  }, [text])
  useEffect(() => {
    if (!history || query === '') {
      return
    }
    const ctl = new AbortController()
    fetch(searchUrl(query), { signal: ctl.signal })
      .then((r) => (r.ok ? (r.json() as Promise<AircraftMatch[]>) : []))
      .then((rows) => {
        setFound({ q: query, rows })
      })
      .catch(() => undefined)
    return () => {
      ctl.abort()
    }
  }, [query, history])
  if (query === '') {
    return null
  }
  if (!history) {
    return liveMatches(aircraft, query)
  }
  if (found?.q !== query) {
    return null
  }
  const bySquawk = liveMatches(aircraft, query, SEARCH_LIMIT, true)
  return [...bySquawk, ...found.rows.filter((m) => !bySquawk.some((l) => l.icao === m.icao))].slice(0, SEARCH_LIMIT)
}

/** Replay plays an aircraft's latest stored flight from the tape, which starts at tapeStart. */
export interface Replay {
  tapeStart: string | undefined
  play: (icao: string) => Promise<void> // resolves once the flight is found and the tape seeks
}

/**
 * SearchBox is the one search of the map page: text (owned by the caller) also highlights the found aircraft in the
 * table and on the map. The list
 * finds aircraft by ICAO address, callsign, registration (history only) or (live) squawk: with history, every aircraft ever seen (live ones
 * first), else the aircraft on the map. Arrow keys move, Enter picks, Esc closes the list and then clears the text,
 * and "/" focuses it from anywhere outside a form field. Picking dispatches showHistory: an aircraft on the map is
 * selected, any other opens its history. With replay, stored aircraft get ▶, which plays their latest flight.
 */
export function SearchBox({
  aircraft,
  history,
  dispatch,
  text,
  onText,
  replay,
}: {
  aircraft: ReadonlyMap<string, Aircraft>
  history: boolean
  dispatch: Dispatch<Action>
  text: string
  onText: (text: string) => void
  replay?: Replay | undefined
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const listId = useId()
  const rows = useSearch(text, history, aircraft)
  const shown = open && rows !== null && text.trim() !== ''

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) {
        return
      }
      e.preventDefault()
      input.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  const pick = (m: AircraftMatch) => {
    dispatch({ type: 'showHistory', icao: m.icao })
    setOpen(false)
    input.current?.blur()
  }
  const count = rows?.length ?? 0
  return (
    <div className="search">
      <input
        ref={input}
        type="search"
        placeholder={history ? 'ICAO, callsign, registration  /' : 'Search the map  /'}
        title={history ? 'ICAO address, callsign, registration (entered with Edit) or squawk; "/" jumps here' : undefined}
        aria-label={
          history
            ? 'Search aircraft by ICAO, callsign, registration or squawk'
            : 'Search the aircraft on the map by ICAO, callsign or squawk'
        }
        role="combobox"
        aria-expanded={shown}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={shown && count > 0 ? `${listId}-${String(Math.min(active, count - 1))}` : undefined}
        maxLength={16}
        value={text}
        onChange={(e) => {
          onText(e.target.value)
          setActive(0)
          setOpen(true)
        }}
        onFocus={() => {
          setOpen(true)
        }}
        onBlur={() => {
          setOpen(false)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            if (shown) {
              setOpen(false)
            } else if (text !== '') {
              onText('')
            } else {
              input.current?.blur()
            }
          } else if (e.key === 'ArrowDown' && count > 0) {
            e.preventDefault()
            setOpen(true)
            setActive((i) => (Math.min(i, count - 1) + 1) % count)
          } else if (e.key === 'ArrowUp' && count > 0) {
            e.preventDefault()
            setActive((i) => (Math.min(i, count - 1) - 1 + count) % count)
          } else if (e.key === 'Enter' && shown && count > 0) {
            e.preventDefault()
            const m = rows[Math.min(active, count - 1)]
            if (m !== undefined) {
              pick(m)
            }
          }
        }}
      />
      {shown && (
        <ul className="search-results" id={listId} role="listbox" aria-label="Aircraft found">
          {count === 0 && <li className="muted">{history ? 'No aircraft' : 'No aircraft on the map'}</li>}
          {rows.map((m, i) => (
            <li
              key={m.icao}
              id={`${listId}-${String(i)}`}
              role="option"
              aria-selected={i === Math.min(active, count - 1)}
              className={i === Math.min(active, count - 1) ? 'active' : undefined}
              onMouseDown={(e) => {
                e.preventDefault() // keep the focus until the click picks
              }}
              onMouseEnter={() => {
                setActive(i)
              }}
              onClick={() => {
                pick(m)
              }}
            >
              <span className="search-main">
                <strong>{m.icao}</strong>
                {m.lastCallsign !== undefined && <span>{m.lastCallsign}</span>}
                {m.registration !== undefined && <span className="search-reg">{m.registration}</span>}
                {m.live ? <span className="search-live">live</span> : <span className="muted">{lastSeenText(m.lastSeen)}</span>}
                {replay && !m.live && m.flights > 0 && (
                  <PlayButton
                    onTape={flightSeek(m.lastSeen, m.lastSeen, replay.tapeStart) !== null}
                    onPlay={() =>
                      replay.play(m.icao).then(() => {
                        setOpen(false)
                        input.current?.blur()
                      })
                    }
                  />
                )}
              </span>
              <span className="search-sub muted">
                {[
                  m.callsigns.filter((c) => c !== m.lastCallsign).join(', '),
                  m.country,
                  history && m.flights > 0 ? `${String(m.flights)} flight${m.flights === 1 ? '' : 's'}` : '',
                ]
                  .filter((v) => v !== undefined && v !== '')
                  .join(' · ')}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** PlayButton plays the latest stored flight; it shows busy until onPlay settles. */
function PlayButton({ onTape, onPlay }: { onTape: boolean; onPlay: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  return (
    <button
      type="button"
      className="search-play"
      disabled={!onTape}
      aria-busy={busy}
      aria-label="Replay the latest flight"
      title={onTape ? 'Replay the latest flight' : 'The latest flight is no longer on the tape'}
      onClick={(e) => {
        e.stopPropagation()
        if (busy) {
          return
        }
        setBusy(true)
        void onPlay().finally(() => {
          setBusy(false)
        })
      }}
    >
      <Play />
    </button>
  )
}
