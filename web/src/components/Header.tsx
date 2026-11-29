import type { Dispatch } from 'react'
import { linkClick, STATS_PATH } from '../route'
import type { Action, ConnState, State } from '../state/reducer'
import { SearchBox, type Replay } from './SearchBox'
import { BellButton } from './WatchAlerts'

const connLabel: Record<ConnState, string> = {
  connecting: 'connecting',
  connected: 'live',
  reconnecting: 'reconnecting',
  down: 'down',
}

/** PanelToggles are the on/off switches of the optional panels; each is shown when its setter is given. */
export interface PanelToggles {
  table: boolean
  onTable?: (on: boolean) => void
  legend: boolean
  onLegend?: (on: boolean) => void
}

/**
 * Header shows the title with the server version, aircraft counts, message rate, receiver source status and the /api/ws connection state, and the
 * switches that show or hide the aircraft table and the map legend. With dispatch and search, it has the search box,
 * which also filters the table (history search when the server keeps history); with bell, the alert sound's mute switch.
 */
export function Header({
  state,
  panels,
  dispatch,
  bell,
  search,
}: {
  state: State
  panels?: PanelToggles
  dispatch?: Dispatch<Action>
  bell?: { on: boolean; onChange: (on: boolean) => void } | undefined
  search?: { text: string; onText: (text: string) => void; replay?: Replay | undefined } | undefined
}) {
  const { aircraft, stats, conn } = state
  let withPos = 0
  for (const a of aircraft.values()) {
    if (a.hasPosition) {
      withPos++
    }
  }
  const source = stats?.source

  return (
    <header className="header">
      <div className="header-brand">
        <h1 className="header-title">df17-decoder</h1>
        {stats && (
          <span className="header-version" title="Server version">
            {stats.version}
          </span>
        )}
      </div>
      <dl className="header-stats">
        <div>
          <dt>Aircraft</dt>
          <dd>
            {aircraft.size} <span className="muted">/ {withPos} pos</span>
          </dd>
        </div>
        <div>
          <dt>Msg/s</dt>
          <dd>{stats ? stats.messagesPerSecond.toFixed(1) : '—'}</dd>
        </div>
        <div>
          <dt>Source</dt>
          <dd title={source?.url}>
            {source ? (
              <span className={source.connected ? 'ok' : 'bad'}>{source.connected ? 'connected' : 'disconnected'}</span>
            ) : (
              '—'
            )}
          </dd>
        </div>
        <div>
          <dt>Stream</dt>
          <dd>
            <span className={`conn conn-${conn}`} role="status">
              {connLabel[conn]}
            </span>
          </dd>
        </div>
      </dl>
      {dispatch && search && (
        <SearchBox
          aircraft={aircraft}
          history={stats?.historyFlightsOpen !== undefined}
          dispatch={dispatch}
          text={search.text}
          onText={search.onText}
          replay={search.replay}
        />
      )}
      {bell && <BellButton on={bell.on} onChange={bell.onChange} />}
      <a className="header-link" href={STATS_PATH} onClick={linkClick(STATS_PATH)}>
        Statistics
      </a>
      {panels && (
        <div className="header-panels" role="group" aria-label="Show panels">
          {panels.onTable && <PanelButton label="Table" on={panels.table} onChange={panels.onTable} />}
          {panels.onLegend && <PanelButton label="Legend" on={panels.legend} onChange={panels.onLegend} />}
        </div>
      )}
    </header>
  )
}

function PanelButton({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      title={`${on ? 'Hide' : 'Show'} the ${label.toLowerCase()}`}
      onClick={() => {
        onChange(!on)
      }}
    >
      {label}
    </button>
  )
}
