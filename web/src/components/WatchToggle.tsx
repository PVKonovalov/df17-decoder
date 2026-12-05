import { Star } from 'lucide-react'
import { useState, type SyntheticEvent } from 'react'
import { setWatched, type WatchEntry } from '../api/watchlist'

/**
 * WatchToggle is the "★ Watch" checkbox of an aircraft and, while watched, its note. entry is the aircraft's
 * watchlist entry (undefined when not watched); the server pushes the changed list, and until it arrives the
 * checkbox shows the requested state.
 */
export function WatchToggle({ icao, entry }: { icao: string; entry: WatchEntry | undefined }) {
  const [wanted, setWanted] = useState<boolean | null>(null)
  const [note, setNote] = useState<string | null>(null) // being edited
  const [error, setError] = useState<string | null>(null)
  const watched = entry !== undefined
  const shown = wanted ?? watched
  if (wanted !== null && wanted === watched) {
    setWanted(null)
  }
  const save = (on: boolean, text = entry?.note ?? '') => {
    setError(null)
    setWanted(on)
    setWatched(icao, on, text).catch((err: unknown) => {
      setWanted(null)
      setError(err instanceof Error ? err.message : 'failed')
    })
  }
  const submitNote = (e: SyntheticEvent) => {
    e.preventDefault()
    if (note !== null && note.trim() !== (entry?.note ?? '')) {
      save(true, note.trim())
    }
    setNote(null)
  }
  return (
    <div className="watch-toggle">
      <label title="Mark this aircraft: a ★ in the table, a ring on the map and a bell when it appears">
        <input
          type="checkbox"
          checked={shown}
          disabled={wanted !== null}
          onChange={(e) => {
            save(e.target.checked)
          }}
        />
        <Star className="watch-star" /> Watch
      </label>
      {watched && wanted === null && (
        <form onSubmit={submitNote}>
          <input
            aria-label="Watch note"
            placeholder="Note"
            maxLength={64}
            value={note ?? entry.note ?? ''}
            onChange={(e) => {
              setNote(e.target.value)
            }}
            onBlur={submitNote}
          />
        </form>
      )}
      {error !== null && <span className="detail-form-error">{error}</span>}
    </div>
  )
}
