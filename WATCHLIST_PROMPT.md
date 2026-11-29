# Task: Watchlist of interesting aircraft

## Context

Read `CLAUDE.md` first and follow its rules: ask before each milestone, add a line to `RELEASE.md` after each one, don't commit or push, run `go fix ./...`, keep comments sparse.

**Goal:** the user marks aircraft they care about. A watched aircraft:
- gets a ★ in the table and a ring on the map
- alerts with a toast and a bell when it appears
- has its own section on the Statistics page

Watches are keyed by **ICAO address** (the airframe), not by callsign.

## Milestone 1: storage, API, WebSocket (done)

- **Schema v10:** `watchlist (icao TEXT PRIMARY KEY, note TEXT, added INTEGER NOT NULL)`, written by the user only, like `aircraft_info`. Neither retention ever prunes it.
- **Store:** keeps the list in memory (`watchCache`, loaded in `init`) with a change counter `seq`.
  - `Watchlist()` returns a copy and its `seq`; `WatchSeq()` returns the counter alone.
  - `PutWatch` keeps the first `added`. `DeleteWatch` bumps `seq` only when something was removed.
- **API:** `GET /api/watchlist`, `PUT /api/watchlist/{icao}` (`{note}`, ≤ 64 characters, through `decodeReference`) and `DELETE /api/watchlist/{icao}`. All return 503 without history.
- **WebSocket:** `/api/ws` sends `watchlist` at the start of `update()` whenever `WatchSeq` differs from what the connection last sent. That means once on connect and again within one `StreamInterval` of a change.

## Milestone 2: marks (done)

- **Reducer:** `watchlist` (a `Map` by ICAO; `null` until the server sends one, i.e. history is off).
- **Panels:** `WatchToggle` in `DetailPanel` and `HistoryOnlyPanel`: a checkbox plus a note that saves on blur or Enter. Until the pushed list arrives, the checkbox shows the requested state.
- **Table:** a ★ in the ICAO cell (`WatchContext`), row class `watched`, and the `watched` filter (`Filter.watched`, URL `watched=1`).
- **Map:** `AircraftLayer` toggles the `watched` class on the marker (a gold `::before` ring, token `--watch`).

## Milestone 3: alerts (done)

- **Rule (`watchAlerts` in the reducer):** a watched aircraft present in a snapshot, keyed `icao@firstSeen`, alerts once if it isn't in `watchAlerted` and `newAgeMs` says it is new (first seen under 30 s ago in data time).
  - `watchAlerted` is rebuilt from the present watched aircraft, so an aircraft that expires and comes back alerts again.
  - A `watchlist` message only records the aircraft present, so watching an aircraft already on the map doesn't alert.
  - Nothing changes in playback. When the first playback status arrives, the alerts shown are cleared, because the session's first snapshot comes before it.
- **Toasts:** `WatchAlerts` shows at most `MAX_WATCH_ALERTS` toasts, each closing after 20 s. Clicking one dispatches `showHistory`.
- **Bell:** synthesized with Web Audio (four decaying partials), rung once per batch of new alerts while it is on.
  - It stays silent until the page gets a user gesture, then resumes the `AudioContext`.
  - The header `BellButton` mutes it; the setting is stored as `df17.watchBell`, on by default.

## Milestone 4: Statistics (done)

- **Endpoint:** `GET /api/stats/watchlist?from=&to=` (`statsRange`) returns `WatchStats`:
  - **`aircraft`:** live first (set by the API from the tracker), then by last seen, never-seen ones last.
    - Over all time: `firstSeen`, `lastSeen`, `totalFlights`, `callsign`, from `aircraft_seen` plus the stored flights.
    - In the range: `flights`, `maxDistanceNm`, and `daysSeen` from `daily_aircraft` plus the current and previous hour of flights, as in `Daily`.
  - **`days`:** watched aircraft seen per local day, zero-filled.
  - **`recent`:** their latest 50 flights in the range, with `onTape`.
- **Page:** `stats/WatchlistSection.tsx` goes after "Aircraft per day".
  - A table whose rows link to `/?history=`.
  - A bar chart (`watchOption`).
  - A recent-flights list: ▶ replays a flight still on the tape, the others open the history.
- **Contract:** the `watchStats`, `watchedAircraft`, `watchDay` and `watchEntry` entries in `stats.fixture.json` are checked by `TestStatsContract` and `contract.test.ts`.

## Milestone 5: docs (done)

README (API rows, a Web UI "Watchlist" section, a Statistics bullet), CLAUDE.md and RELEASE.md.
