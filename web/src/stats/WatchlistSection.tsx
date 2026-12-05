import { Play, Star } from 'lucide-react'
import { useMemo } from 'react'
import type { WatchStats } from '../api/watchlist'
import { linkClick } from '../route'
import { momentSearch } from './aggregate'
import { Chart } from './Chart'
import { historySearch } from './DailyAircraft'
import type { ChartTheme } from './theme'
import type { Fetched } from './useJson'
import { lastSeenText, watchOption } from './watchlist'

const timeFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const NO_WATCHED = 'No watched aircraft yet: tick "★ Watch" in an aircraft\'s detail panel on the map.'

/**
 * WatchlistSection shows the watched aircraft (live first, then by last seen) with their flights and days in the
 * range, the watched aircraft seen per day, and their latest flights; rows open the history or replay the flight.
 */
export function WatchlistSection({
  stats,
  theme,
  browserTz,
  off,
  now,
}: {
  stats: Fetched<WatchStats>
  theme: ChartTheme
  browserTz: string
  off: string
  now: number
}) {
  const data = stats.status === 'ok' ? stats.data : null
  const empty = data !== null && data.aircraft.length === 0
  const option = useMemo(
    () => (data !== null && !empty && data.days.length > 0 ? watchOption(data, theme, browserTz) : null),
    [data, empty, theme, browserTz],
  )
  const message =
    stats.status === 'loading'
      ? 'Loading…'
      : stats.status === 'disabled'
        ? off
        : stats.status === 'error'
          ? `Could not load: ${stats.message}`
          : empty
            ? NO_WATCHED
            : null
  return (
    <section className="stats-card watchlist-card" aria-label="Watchlist">
      <h2>
        <Star className="watch-star" /> Watchlist
      </h2>
      {message !== null || data === null ? (
        <p className="stats-note">{message}</p>
      ) : (
        <>
          <p className="stats-hint">
            Flights, days and max distance are within the range; last seen and total flights are over all time. Click
            an aircraft to open its history on the map.
          </p>
          <div className="table-scroll watchlist-table">
            <table className="ac-table">
              <thead>
                <tr>
                  <th>ICAO</th>
                  <th>Callsign</th>
                  <th>Note</th>
                  <th>Country</th>
                  <th>Last seen</th>
                  <th className="num">Flights</th>
                  <th className="num">Days</th>
                  <th className="num">Max nm</th>
                  <th className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {data.aircraft.map((a) => {
                  const search = historySearch(a.icao)
                  return (
                    <tr key={a.icao} className={a.live ? 'live' : ''}>
                      <td>
                        <a href={`/${search}`} onClick={linkClick('/', search)} className="mono">
                          {a.icao}
                        </a>
                      </td>
                      <td>{a.callsign ?? ''}</td>
                      <td className="muted">{a.note ?? ''}</td>
                      <td>{a.country ?? ''}</td>
                      <td title={a.lastSeen === undefined ? undefined : timeFmt.format(new Date(a.lastSeen))}>
                        {a.live ? <span className="ok">live</span> : lastSeenText(false, a.lastSeen, now)}
                      </td>
                      <td className="num">{a.flights}</td>
                      <td className="num">{a.daysSeen}</td>
                      <td className="num">{a.maxDistanceNm === undefined ? '' : a.maxDistanceNm.toFixed(0)}</td>
                      <td className="num">{a.totalFlights}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <Chart
            title="Watched aircraft per day"
            hint="How many of the watched aircraft were heard each day; today is lighter."
            option={option}
            note={option === null ? 'No days in this range.' : null}
            height={220}
          />
          <h3>Recent flights</h3>
          {data.recent.length === 0 ? (
            <p className="stats-hint">No flights of watched aircraft in this range.</p>
          ) : (
            <ul className="notable-list">
              {data.recent.map((f) => {
                const search = f.onTape ? momentSearch(f.firstSeen, f.icao) : historySearch(f.icao)
                return (
                  <li key={f.id}>
                    <a
                      href={`/${search}`}
                      onClick={linkClick('/', search)}
                      title={f.onTape ? 'Replay this flight' : 'Open the history (not on the tape)'}
                    >
                      <span className="notable-kind">{f.onTape && <Play />}</span>
                      <time dateTime={f.firstSeen}>{timeFmt.format(new Date(f.firstSeen))}</time>
                      <span className="notable-icao">{f.icao}</span>
                      <span>{f.callsign ?? ''}</span>
                      <span className="muted">
                        {Math.round(f.durationS / 60)} min
                        {f.maxDistanceNm === undefined ? '' : ` · ${f.maxDistanceNm.toFixed(0)} nm`}
                      </span>
                    </a>
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
