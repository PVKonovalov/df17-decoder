# Task: Several receivers in one service, with deduplication and per-receiver data

## Context

Read `CLAUDE.md` first and follow its rules: ask before each milestone, add a line to `RELEASE.md` after each one, don't commit or push, run `go fix ./...`, keep comments sparse.

Today the service reads one source (`source.url`, usually `beast://host:30005` from dump1090-fa) for one receiver (`receiver.lat/lon/maxRangeNm`).

I'm adding a **second receiver**: another RTL-SDR with dump1090-fa, typically on a separate host such as a Raspberry Pi on the LAN, with its antenna covering a different sector. The service should read **all receivers at once** and build **one combined picture**.

**Aircraft identity is the ICAO address, so the tracker never gets duplicate aircraft.** What needs care:
- **Duplicate frames:** the same transmission heard by two receivers arrives twice. That inflates counters and the tape, and mixes RSSI.
- **Per-receiver context:** the reference position for CPR decoding, range checks, RSSI and coverage.
- **Per-receiver visibility:** which receiver hears what, so the two antennas can be compared and their sectors and overlap seen.

**With one source, everything must behave exactly as today:** same config, same API shapes (new fields only added), and existing tapes and coverage files still readable.

## Config (`internal/config`)

- **New `sources` list,** next to the existing single `source`:
  ```yaml
  sources:
    - id: window              # short slug [a-z0-9-]{1,16}, unique; used in the API, files and the tape
      name: West window       # display name, optional (defaults to id)
      url: beast://localhost:30005
    - id: pi
      name: East side (Pi)
      url: beast://pi.lan:30005
      receiver:               # optional per-source position; defaults to the top-level receiver
        lat: 250412.00N
        lon: 0225218.00E
        maxRangeNm: 300
  dedup:
    window: 200ms             # identical frames from different receivers within this window are one transmission
  ```
- **The single `source` keeps working.** It's treated as `sources: [{id: main, url: …}]`. Setting both `source.url` and `sources` is a config error. `reconnectMin/Max` and `replaySpeed` stay in `source`, as defaults for every entry, and each entry may override them.
- The top-level `receiver` stays the **site position**: the map centre, the default for sources without their own `receiver`, and the reference for statistics.
- **Validation:** ids unique and well-formed; at most 8 sources; `dedup.window` between 10ms and 2s. `file://` and `tape://` sources can't be mixed with live sources, and multi-file replay is out of scope; keep it to one file or tape for now.
- `config/config.example.yaml` must still equal `Default()`, which stays a single source. Document `sources` as a commented-out example with fictional names and the placeholder coordinates.

## Ingest (`internal/source`, `internal/app`)

- **Fan-in:** start one source per entry, each with its own reconnect, backoff and stats, all feeding one channel. `source.Frame` gets a `Receiver` field: a small index into the configured sources.
- **Deduplication** (a new small package, or in `internal/app`), **before decoding**:
  - Key: the frame bytes (7 or 14). Window: `dedup.window`, measured with the frames' data time.
  - The first copy is processed. Later identical copies within the window are **not decoded again**, but their receiver index and RSSI are recorded against the first copy's decoded ICAO address. The dedup entry keeps the ICAO once the first copy is decoded, so the copy can still be attributed even for address/parity replies (DF0/4/5/16/20/21).
  - The window is safely shorter than an aircraft's legitimate repeats: identity and velocity squitters come 0.4–5 s apart, and position squitters change every time. Add a test that a real repeat outside the window is kept.
  - Memory is bounded: purge entries older than the window, using a time-ordered ring or a sweep each tick.
  - Counters, total and per source: `framesUnique`, `framesDuplicate`, and the **overlap share** (duplicates ÷ frames) per pair of sources.
- **Health:** each source has its own connected status and last-frame time. `/healthz` is 200 while **any** source delivered a frame within 30s, and its JSON lists every source's state, so one Pi being down shows as degraded, not dead.

## Decoding context (`internal/tracker`)

- **Per-receiver reference:** CPR local decoding against the receiver uses the **receiving source's** position. A global decode doesn't depend on the receiver. Range checks (`maxRangeNm`) and distance/bearing for the "furthest" statistics also use that source's position. Distance and bearing **shown in the UI** stay relative to the site position, so the table and map are consistent.
- **Heard by:** each aircraft keeps, per receiver, the last-heard time and an RSSI average, using the same 8-frame linear-power average as today, per receiver.
  - The API gets `heardBy: [{rx, rssi, lastSeen}]` (receivers heard within `tracker.ttl`).
  - `rssi` stays: it becomes the **best** current receiver's value, so existing UI colors and sorting keep working.
  - Update the `Aircraft` contract fixture and TS types as `CLAUDE.md` requires.
- **Playback** uses the same code path, so a session reproduces `heardBy` from the tape (below).

## Coverage (`internal/coverage`)

- Keep **one coverage object per receiver**, each with its own outline and heatmap grid relative to that receiver, plus the existing **combined** one relative to the site.
- **Files:**
  - `coverage.file` becomes the combined file, so its path and contents are unchanged for a single source.
  - Per-receiver coverage is saved next to it as `<name>.<id>.json`.
  - With a single source, migrate quietly: the existing file is the combined one, and the one receiver's file starts from a copy of it.
- **API:** `/api/coverage` and `/api/coverage/grid` take `?rx=<id>` (default: combined). The WebSocket keeps pushing the combined data. The UI fetches a single receiver's data over REST when it's selected, and refreshes it every 60s while selected.

## Tape (`internal/tape`) and playback

- **Format v2:** each record gets a receiver index byte. The segment header lists the source ids in index order, so a segment is self-describing even if the config later changes.
- **Every frame is recorded, duplicates included** (it's a raw tape). Playback runs the same deduplication, so playback reproduces live exactly. With separate sectors the overlap is small, so tape growth is small; report the measured overlap in the README.
- **The reader handles v1 and v2:** v1 records belong to the first source in the segment's context, or `main`. Playback maps the ids in a segment to the current config by id. An id that's no longer configured still plays: it's shown as "unknown receiver <id>", and it uses the site position.
- Extend the playback equivalence test to two sources.

## History and statistics (`internal/history`)

- **Schema migration:**
  - `flights.heard_by`: a comma-separated list of source ids, maintained when the flight closes.
  - A new rollup table, written by the hourly job and pruned by `stats.retention`:
    ```sql
    CREATE TABLE hourly_receiver (hour INTEGER NOT NULL, rx TEXT NOT NULL,
      frames INTEGER NOT NULL, unique_frames INTEGER NOT NULL, duplicates INTEGER NOT NULL,
      positions INTEGER NOT NULL, aircraft INTEGER NOT NULL, only_here INTEGER NOT NULL,
      max_range_nm REAL, PRIMARY KEY (hour, rx)) WITHOUT ROWID;
    ```
    `only_here` counts aircraft heard by this receiver and **no other** in that hour. It shows what each antenna adds.
- **`GET /api/stats/receivers?from=&to=`:** per receiver per hour, using the existing range parsing and caps.
- Positions don't get a receiver column for now. The coverage files and `hourly_receiver` cover the use cases.

## UI (`web/src`)

- **Header:** one status dot per source (green, amber, grey) with its name. The tooltip shows the URL, last frame, messages/s, duplicate share and reconnects. With a single source, it looks as it does today.
- **Detail panel:** a "Heard by" row listing each receiver's name, RSSI and last-seen. A small badge marks the best receiver.
- **Table:** an optional "Rx" column (hidden by default, toggled in the column menu or header switches) showing the receivers that hear each aircraft. It sorts by count.
- **Map legend:** the Coverage selector gets a receiver choice: **Combined** (default), each receiver, and **Overlap**. Overlap draws the outlines of all receivers together, each in its own categorical color, so the sectors and their intersection are visible. The heatmap follows the selected receiver. The choice is remembered with `useStored`.
- **Statistics page,** a new "Receivers" section:
  - messages per hour per receiver (lines)
  - "only heard here" aircraft per hour (stacked bars): what each antenna adds
  - max range per day per receiver (lines)
  - the current overlap share per pair of receivers

  It's hidden when there's only one source.

## Second receiver on a Raspberry Pi (README section, no code)

Document this setup:
- **Install:** FlightAware's package repository supports Raspberry Pi directly (`apt install dump1090-fa`). For an RTL-SDR Blog V4, check the librtlsdr version first: Raspberry Pi OS on Debian 13 (Trixie) ships rtl-sdr 2.0.x with V4 support. On older releases, build the rtl-sdr-blog driver, as in `dump1090-setup.md`.
- **Unique dongle serials:** `rtl_eeprom -d 0 -s 00000002`, then replug, then `--device 00000002`, so a host with two dongles never swaps them.
- **dump1090 options:** `--net --net-ri-port 0 --net-bi-port 0 --net-sbs-port 0`, so only the Beast output (30005) is open. Set the Pi's own position with `--lat/--lon` placeholders. Firewall 30005 to the LAN.
- **Hardware:** a good power supply (the dongle draws about 300 mA), short coax, and the antenna pointed at the sector the first receiver doesn't cover (the coverage "Overlap" view shows it).
- **No `usbreset` workaround is needed on the Pi:** that was an ESXi passthrough problem. Keep it only for dongles passed through ESXi, and if two dongles share one host, reset by device path or serial, never `0bda:2838`, which resets both.

## Privacy rule

**Never put a real receiver position in code, tests, fixtures, docs or examples.** That includes the second receiver's position and any host names or ids that reveal a location. Use the placeholder coordinates from `config/config.example.yaml` and neutral ids (`window`, `pi`, `rx1`). Per-receiver coverage files, like `coverage.json`, stay gitignored.

## Tests

- **Config:**
  - a single `source` maps to `sources[main]`
  - both set is an error
  - id rules, the limit of 8, per-source overrides, a per-source `receiver` in DMS and in decimal
  - `dedup.window` bounds
  - the example still equals `Default()`
- **Dedup:**
  - an identical frame from a second source within the window is dropped and attributed to the first copy's ICAO (including address/parity replies)
  - the same bytes outside the window are kept
  - different bytes are always kept
  - three sources
  - memory is bounded under a long synthetic run
  - the counters and overlap share
- **Fan-in:** sources reconnect independently; one source down leaves the others flowing; `/healthz` stays 200 with one source down and returns 503 only when all are silent.
- **Tracker:**
  - local CPR against each receiver's own position, using two receivers far apart, where a frame would be ambiguous against the wrong one
  - range checks per receiver
  - `heardBy` and the best-RSSI `rssi`
  - expiry of a receiver's entry after `tracker.ttl`
  - contract fixtures
- **Coverage:** per-receiver and combined objects, file naming and the single-source migration, `?rx=`.
- **Tape:** v2 round trip with receiver indexes; v1 still readable; a segment with an id no longer configured; the two-source playback equivalence test (live vs playback at several times, including `heardBy`).
- **History:** the `heard_by` and `hourly_receiver` rollups, including `only_here`; `/api/stats/receivers`.
- **UI** (Vitest): header dots and tooltips (and the single-source look unchanged), the "Heard by" row, the Rx column, the coverage selector incl. Overlap, the Receivers statistics section hidden for one source.
- **Demo:** `cmd/replaygen` gets `-receivers 2`, writing two Beast streams as a two-source `config/demo.yaml`, or a v2 tape. The two fictional receivers have overlapping and separate sectors, so `make demo` shows everything above.
- `go test -race ./...`, `go vet`, `gofmt`, `go fix`, `npm test`, `npm run lint`, `npm run typecheck` all clean; `make dist` stays static.

## Milestones

1. **Config and ingest:** the `sources` list with backward compatibility, fan-in with per-source stats and reconnect, deduplication with counters and overlap share, `/healthz`, tests.
2. **Decoding context:** per-receiver CPR reference and range checks, `heardBy` and best-`rssi` in the tracker and API, fixtures, tests.
3. **Coverage and tape:** per-receiver coverage objects, files, `?rx=`; tape format v2 with v1 compatibility; dedup in playback; the two-source equivalence test.
4. **History and statistics:** `flights.heard_by`, `hourly_receiver` with `only_here`, `/api/stats/receivers`, tests.
5. **UI:** header source dots, "Heard by", the Rx column, the coverage selector with Overlap, the Statistics "Receivers" section, the replaygen two-receiver demo.
6. **Docs:** README "Multiple receivers" (config, dedup, overlap, coverage views, statistics) and the Raspberry Pi section; `CLAUDE.md` architecture notes.
