# df17-decoder

A Mode S / ADS-B decoder written from scratch in Go. It reads raw 1090 MHz frames from
[dump1090](https://github.com/flightaware/dump1090) and decodes them itself. It does not use dump1090's decoded
outputs (SBS, JSON) or any third-party ADS-B library. Live aircraft state is served over an HTTP/JSON API and a
WebSocket, and shown in a built-in web UI with a map and a table.

What it decodes:

- **DF17/18 extended squitter:** callsign and emitter category, barometric and GNSS altitude, airborne position
  (global and local CPR), surface position with taxi speed and track (decoded against the receiver within 45 NM),
  target state (autopilot/FMS selected altitude and heading, altimeter setting, autopilot modes), velocity (ground speed or airspeed with heading, vertical rate), emergency state and
  squawk, ADS-B version, position accuracy (NACp, NIC supplement-A, SIL from TC 31; NIC from the position type
  code) and TC 0 "no position" messages, from which each ADS-B aircraft gets a position quality: `ok`, `degraded`
  (NIC < 7 or NACp < 8) or `lost` (TC 0, or no position for 30 s while other messages arrive), e.g. under GNSS jamming.
- **Non-ADS-B Mode S:**
  - DF11 all-call replies.
  - DF0/4/16/20 altitude and DF5/21 squawk, accepted via address/parity only for addresses already seen in a
    valid DF11/17/18 frame.
  - Comm-B replies (DF20/21): BDS 2,0 callsign, and Enhanced Mode S BDS 4,0 (selected altitude, altimeter),
    5,0 (roll, track, ground speed, TAS) and 6,0 (heading, IAS, Mach, vertical rate). These registers aren't
    labelled in the reply, so each is inferred from its layout, value ranges and IAS/Mach consistency at the
    reply's altitude. A reply that fits several registers is used only when exactly one agrees with the
    aircraft's recent ADS-B or Comm-B data, and a report that contradicts that data is rejected.
    `commBAmbiguous` and `commBRejected` in `/api/stats` count both cases.
- **Input:** AVR text (port 30002), Beast binary with signal level as RSSI (port 30005), or AVR file replay.
- **Trails and history:** the server keeps the last `trails.window` (10 min) of every aircraft's track, so a newly
  opened window shows existing trails at once. Optionally, every flight and its thinned track is written to an
  SQLite database (see [Flight history](#flight-history)).

The backend uses the Go standard library plus `gopkg.in/yaml.v3`, `github.com/gorilla/websocket` and
`modernc.org/sqlite` (pure Go, no cgo, so the binaries stay static), and requires Go 1.26. Building the web UI also needs Node 26+ and npm. Without Node the binary still builds and serves a
placeholder page.

## Running against dump1090

dump1090-fa serves raw AVR frames on port 30002 and Beast frames on port 30005 when it runs with networking
enabled (`--net`). Copy the example config, then set the source and your receiver position:

```sh
cp config/config.example.yaml config/config.yaml
```

```yaml
source:
  url: beast://192.168.1.50:30005   # or tcp://192.168.1.50:30002 for AVR
receiver:
  lat: 20.19
  lon: 11.89
```

The receiver position takes decimal degrees or the AIP format (`201124.00N`, `0115324.00E`), see
[Waypoints](#waypoints).

```sh
go run ./cmd/df17-decoder -config config/config.yaml
go run ./cmd/df17-decoder -config config/config.yaml -log-level debug   # override log.level
go run ./cmd/df17-decoder -version   # print the version and exit
```

Without `-config` the service runs on built-in defaults (`beast://localhost:30005`, API on `:8080`). Every key is
documented in [`config/config.example.yaml`](config/config.example.yaml). Unknown keys and invalid values stop
startup with a list of all errors found.

### Offline replay

Record a capture and replay it without the radio. Both formats work, and the format is detected from the file.
A Beast capture keeps the signal level (RSSI):

```sh
nc 192.168.1.50 30005 > testdata/my-capture.bin   # Beast binary, with signal levels
nc 192.168.1.50 30002 > testdata/my-capture.txt   # or AVR text
```

```yaml
source:
  url: file://testdata/my-capture.bin
  replaySpeed: 0      # 0 = as fast as possible, 1.0 = real time (uses the 12 MHz timestamps)
```

## Running as a service

### Binaries and version

```sh
make build   # ./df17-decoder for this machine
make dist    # static binaries in dist/ for linux/arm64 (64-bit Raspberry Pi OS), linux/arm (32-bit), linux/amd64
```

The version comes from the nearest git tag (`git describe --tags --always --dirty`, e.g. `v1.0.0` or
`v1.0.0-3-g4a2b4d4`). `make` links it into the binary. A plain `go build` or `go install …@v1.0.0` falls back to the
version Go records itself. `-version` prints it, the service logs it at startup, `/api/stats` reports it, and the
UI shows it when you hover over the title. To release, tag the commit (`git tag v1.1.0`) and run `make dist`.

### systemd

[`deploy/df17-decoder.service`](deploy/df17-decoder.service) runs the binary as an unprivileged, sandboxed user and
restarts it on failure (not on a config error, exit code 2). On the receiver, for example a Raspberry Pi running
dump1090-fa:

```sh
sudo install -m 755 dist/df17-decoder-v1.2.0-linux-amd64 /usr/local/bin/df17-decoder
sudo install -D -m 644 config/config.yaml /etc/df17-decoder/config.yaml
sudo install -m 644 deploy/df17-decoder.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now df17-decoder
journalctl -u df17-decoder -f   # logs
```

After editing `/etc/df17-decoder/config.yaml`, run `sudo systemctl restart df17-decoder`. On SIGTERM the service
finishes cleanly within a second: frames already received are still recorded and decoded, the tape segment is
closed, the coverage file saved, the history written out and its database closed. A restart doesn't split flights or
lose the hour's statistics (see below). The unit gives the
service one writable directory, `/var/lib/df17-decoder`, and makes it the working directory, so
`coverage.file: coverage.json` (or the full `/var/lib/df17-decoder/coverage.json`) keeps the coverage outline and
grid across restarts, and the default `history.file: history.db` and `tape.dir: tape` land there too. A
`coverage.file`, `tape.dir` or (with history enabled) `history.file` whose directory is missing or not writable
is a config error: the service stops with exit code 2 and systemd doesn't restart it. To listen on a port
below 1024, uncomment the `CAP_NET_BIND_SERVICE` lines in the unit.

### Docker

```sh
make docker   # builds df17-decoder:<version> and :latest (UI, static binary, distroless non-root image)
docker run -d --name df17 --restart unless-stopped -p 8080:8080 \
  -v "$PWD/config/config.yaml:/etc/df17-decoder/config.yaml:ro" \
  -v df17-state:/var/lib/df17-decoder df17-decoder
```

The image's working directory is the state directory `/var/lib/df17-decoder`, as under systemd, so relative paths
(the default `tape.dir: tape`, `history.file: history.db`, `coverage.file: coverage.json`) land on the
`df17-state` volume. Size the volume for the tape (about 1 GB for the default 14 days, see
[Tape recorder](#tape-recorder-and-playback)). Keep the database on a volume, not a bind mount on a network file
system: SQLite's WAL mode needs local file locking.

In the container, `localhost` is the container itself. Point `source.url` at the dump1090 host's address, or use
`--network host` on Linux. For another architecture, use buildx, for example
`docker buildx build --platform linux/arm64 --build-arg VERSION=$(git describe --tags) -t df17-decoder .`.

## HTTP API

| Endpoint | Description |
|---|---|
| `GET /api/aircraft` | Current aircraft. `?withPosition=true`, `?sort=distance\|altitude\|lastSeen` |
| `GET /api/aircraft/{icao}` | One aircraft, or 404 |
| `GET /api/stats` | Version, source state, frame counts per DF, CRC failures, drops, CPR rejections, messages/s |
| `GET /api/stream` | Server-Sent Events: the aircraft array every `api.streamInterval` |
| `GET /api/ws` | WebSocket used by the UI: `{"type","data"}` messages, `receiver`, `map` and `trails` (every current trail and the window) once, `coverage` every 10 s, `coverageGrid` every 60 s, `trailPoints` (only points this connection hasn't had), `aircraft`, `stats` and (with playback) `playback` every `api.streamInterval`, and with history `watchlist` once and after every change. The client may send playback commands, see [Playback](#playback) |
| `GET /api/map` | Tile layer and waypoints for the UI from the `map` config section: `waypoints` as `{name, lat, lon, latDms, lonDms, icon, color?, note?}` (decimal degrees plus the AIP text), `waypointLabelMinZoom` |
| `GET /api/receiver` | Receiver position and `maxRangeNm` from the config |
| `GET /api/coverage` | Range outline: the furthest accepted position per 2° of bearing (distance, point, altitude, time) |
| `GET /api/coverage/grid` | Coverage grid of 2° × 5 NM cells per altitude band (<10k, 10–25k, ≥25k ft, unknown): positions, and average/min/max signal in dBFS |
| `GET /api/history/flights` | Stored flights overlapping `?from=&to=` (RFC 3339 or unix ms), newest first; `?icao=`, `?q=` (ICAO or callsign prefix), `?limit=` (100, max 1000), and paging with `?before=` (the last row's `firstSeen` in unix ms) and `?beforeId=` (its `id`). Each row has `durationS`, `maxAlt`, `minDistanceNm`, `maxDistanceNm`, `points` and `onTape` (the tape still covers it) |
| `GET /api/history/search?q=&limit=20` | Aircraft (one row per ICAO address, not flights) whose address starts with `q` (1–6 hex digits) or whose callsign or entered registration (dashes and spaces ignored) starts with `q` or, from 3 characters, contains it: `{icao, lastCallsign, registration?, callsigns, country, lastSeen, flights, adsb, live}`, live ones first, then by last seen (`limit` max 50) |
| `GET /api/history/aircraft/{icao}` | One aircraft's history: first and last seen, flights and ADS-B over all time, days seen (local days in `stats.timezone`, also from `daily_aircraft`), and from the stored flights its callsigns with counts, max altitude, closest and furthest distance, position quality, and `retainedFrom` (the oldest stored flight); 404 when never seen |
| `GET /api/history/tracks?ids=1,2,3` | The positions of up to 20 flights as parallel arrays `t`, `lat`, `lon`, `alt`, `gs`, `track` (null when unknown), for the map's stored tracks |
| `GET /api/history/flights/{id}` | One stored flight with all its track points and altitude/squawk samples, or 404 |
| `GET /api/history/at?t=` | Every flight's last position and sample at or before `t`, at most `tracker.ttl` old: the state of the sky at `t` |
| `GET /api/history/timeline?from=&to=&bucket=1m` | Flights active per bucket as `[ADS-B, Mode-S only]` (at most 2000 buckets) and emergency squawk events: the timeline's density strip |
| `GET\|PUT\|DELETE /api/reference/aircraft/{icao}` | Your own data for an airframe: `registration`, `typeCode`, `typeName`, `operator` (each up to 64 characters). GET returns 204 when there is none, PUT returns the entry (204 and deletes it when every field is empty). 503 without history |
| `GET\|PUT\|DELETE /api/reference/routes/{callsign}` | Your own route for a callsign (1–8 letters or digits): `origin`, `destination`, the same way |
| `GET /api/lookup/aircraft/{icao}` | What the `lookup.provider` knows about the airframe, stored nowhere: `{provider, found, aircraft: {registration, typeCode, typeName, operator}}` (`found: false` with an empty `aircraft` when it knows nothing). 502 when the provider fails, 503 when lookups or history are off |
| `GET /api/lookup/routes/{callsign}` | The same for a flight: `{provider, found, route: {origin, destination, airline}}`, each end as airport codes, ICAO then IATA when known ("LLBG TLV"; "LEVC" without an IATA code) |
| `GET /api/watchlist`, `PUT\|DELETE /api/watchlist/{icao}` | Your watched aircraft (`icao`, `note`, `added`). PUT takes `{"note"}` (up to 64 characters, may be empty) and keeps the first `added` time; DELETE returns 204, also when it wasn't watched. 503 without history |
| `GET /api/storage` | Disk use of the state directory: volume size and free space, tape/database/other bytes, growth per day, steady-state sizes, days until full and until the disk guard, the oldest tape/flight/rollup, guard flags. Cached for 60 s |
| `GET /api/stats/hourly?from=&to=` | Hourly rollups (aircraft ADS-B / Mode-S only, ADS-B aircraft by position quality, flights started, positions, messages, max range and bearing, sizes, receiver counters), plus the current hour so far (`partial`). Default the last 24 h; at most 400 days, clamped to `stats.retention` |
| `GET /api/stats/countries?from=&to=&limit=` | Aircraft-hours per country of registration, largest first (`limit` 20, max 500) |
| `GET /api/stats/operators?from=&to=&limit=` | Aircraft-hours per callsign prefix (airline-style callsigns only) |
| `GET /api/stats/range-daily?from=&to=&tz=` | The furthest position per day in the IANA timezone `tz` (default UTC), with its bearing and hour |
| `GET /api/stats/altitude?from=&to=` | Stored positions per altitude band: ground, 5000 ft bands up to ≥40k, unknown |
| `GET /api/stats/notable?from=&to=&limit=` | Emergency squawks, position losses (`gnssLost`) and first sightings of ICAO addresses: counts and up to `limit` (100) events, emergencies first, then losses, then newest |
| `GET /api/stats/daily?from=&to=` | Per local day in `stats.timezone`: distinct aircraft (`adsb`, `modeS`), `new` (first seen ever that day, `newAdsb`, `newModeS`) and `returning`, with `learning` (the first 7 days of recording), `partial` (today so far) and `approximate` (days whose flights were deleted before a timezone change); plus the `timezone` |
| `GET /api/stats/new?day=YYYY-MM-DD&limit=200` | The aircraft first seen on that day, in order: `icao`, `callsign` (of its first flight that day), `country`, `firstSeen`, `adsb` (`limit` max 1000) |
| `GET /api/stats/watchlist?from=&to=` | The watched aircraft, live first, then by last seen: `firstSeen`, `lastSeen`, `totalFlights` and `callsign` over all time, `flights`, `daysSeen` and `maxDistanceNm` in the range; `days` (watched aircraft seen per day in `stats.timezone`) and `recent` (their latest 50 flights in the range, newest first) |
| `GET /api/tape/extent` | The tape's oldest and newest recorded time and its recorded spans (silences over 60 s split them); 503 when the tape is disabled |
| `GET /healthz` | 200 if a frame arrived within the last 30 s, or the source is still connected after delivering frames (`idle`: a quiet sky sends nothing); 503 before the first frame, or when the source is disconnected and silent. A decoder that stays connected but stops sending looks idle, so check `source.lastFrame` in `/api/stats` for that |

The `/api/history` endpoints return 503 when history is disabled. Every other path serves the [web UI](#web-ui)
embedded in the binary. Fields that are unknown are left out of the JSON, so `"altBaro": 0` means a real altitude of 0 ft.

Sample output from a replay of the synthetic `testdata/capture.txt`:

```sh
$ curl -s 'localhost:8080/api/aircraft?withPosition=true'
```

```json
[
  {
    "icao": "40621D",
    "country": "United Kingdom",
    "altBaro": 38000,
    "onGround": false,
    "lat": 52.2572021484375,
    "lon": 3.91937255859375,
    "posTime": "2026-11-19T10:40:31.061477+02:00",
    "distanceNm": 15.73,
    "bearing": 349.1,
    "firstSeen": "2026-11-19T10:40:28.061477+02:00",
    "lastSeen": "2026-11-19T10:40:31.061477+02:00",
    "messages": 2,
    "messagesByDf": { "17": 2 },
    "hasPosition": true,
    "adsb": true
  }
]
```

```sh
$ curl -s localhost:8080/api/stats
```

```json
{
  "version": "v1.0.0",
  "uptimeSeconds": 0,
  "source": {
    "url": "file://testdata/capture.txt",
    "connected": false,
    "reconnects": 0,
    "malformedLines": 2,
    "lastFrame": "2026-11-19T10:40:28.061482+02:00"
  },
  "frames": 16,
  "framesPerDf": { "11": 1, "17": 10, "4": 3, "5": 2 },
  "messages": 12,
  "messagesPerSecond": 0.2,
  "crcFailures": 2,
  "fixedBitErrors": 0,
  "unsupported": 0,
  "invalid": 1,
  "addressParityDrops": 1,
  "positions": 2,
  "cprRejected": 0,
  "commBAmbiguous": 0,
  "commBRejected": 0,
  "aircraft": 5
}
```

## Flight history

Track points are thinned before they are kept: a new point is stored for the first fix in each `trails.minInterval`
(5 s) slot of the clock, when the track has turned by 3° or more, the altitude has changed by 200 ft or more, or the aircraft has landed or
taken off. The live trails and the database use the same points.

A flight is one continuous presence of an ICAO address. It opens with the first message, stays open while the
aircraft is tracked and for `history.flightGap` (10 min) after it expires, so an aircraft that briefly drops out
continues the same flight. It closes after the gap, or when the callsign changes to another non-empty value
(which starts a new flight). Mode-S-only aircraft get flights too, with samples of altitude and squawk (on a
change of 100 ft or a new squawk, at least every 30 s) instead of positions.

```yaml
history:
  enabled: true
  file: history.db      # Docker: /var/lib/df17-decoder/history.db
  flushInterval: 15s    # one transaction per interval; a crash loses at most this much
  flightGap: 10m
  retention: 720h       # closed flights older than this are deleted hourly; 0 keeps everything
```

Writing never slows decoding: points go through a bounded queue to one writer goroutine, and are dropped (and
counted) if the database can't keep up. `/api/stats` then reports `historyFlightsOpen`, `historyPointsWritten`,
`historyDropped`, `historyWriteErrors` and `historyLastFlush`. With a live source (`tcp://`, `beast://`) a
shutdown leaves the open flights open, and the next start continues each one whose aircraft was heard within
`tracker.ttl` + `history.flightGap` (with its trail on the map), so a restart doesn't split flights. Older open
flights, and all of them with a file or tape source, are closed at start; a crash is handled the same way. The schema version is kept in the database and upgraded automatically.

**Reference data.** Mode S doesn't carry the aircraft type or the route, so you enter them yourself, with
**Edit** in the detail panel. They are kept in the same database, in `aircraft_info` (by ICAO address:
registration, type code and name, operator) and `routes` (by callsign: from and to), which share their keys
with `flights.icao` and `flights.callsign`. Retention never deletes them.

**Online lookups.** With `lookup.enabled`, the two boxes of the **Edit** form get a button next to their title:
**✈︎?** in "Aircraft …" looks the aircraft up by ICAO address (registration, type code and name, operator) and
**⇄?** in "Route …" looks the flight up by callsign (from and to as airport codes such as `EDDB BER` → `LLBG TLV`, and the airline into an empty Operator). They fill
**only empty inputs**, highlighted until you change them, so nothing you typed is overwritten, and nothing is
stored until you press **Save** (Cancel discards it). A line in the box says what was filled, or that the provider
has nothing. Answers, "not found" included,
are kept in memory for 24 hours. Lookups happen only when you click, but each one tells the provider an aircraft
or callsign your receiver hears, which hints at where it is, so they are off by default.

```yaml
lookup:
  enabled: true
  provider: adsbdb   # one provider at a time; adsbdb (https://www.adsbdb.com) is the only one built in
  url: ""            # API base; empty uses the provider's own
  timeout: 5s        # how long one provider request may take, 1s–60s
```

A provider is a Go type with two methods (`Aircraft`, `Route` in `internal/lookup`) registered under a name,
so another source can be added without touching the API or the UI.

**Aircraft history.** `aircraft_seen` keeps one small row per ICAO address: first and last seen, the number of
flights, whether it ever sent ADS-B and its last callsign. Neither `history.retention` nor `stats.retention`
deletes it, so "first seen" and the flight count stay true after old flights are gone; the per-flight details
(callsigns, altitudes, distances, days) cover the flights still stored. Databases from before this table are
filled in the background at the first start.

**Disk use.** A stored point takes about 84 bytes including indexes. An aircraft in cruise stores about one point
per 5 s (about 1.5 MB per day), more while turning or climbing, so count roughly 2 MB per day for every aircraft
in view on average: 10 aircraft around the clock take about 600 MB per 30 days, 100 about 6 GB. Samples of
Mode-S-only aircraft are much smaller. Deleted flights free their space through incremental vacuum.

**Privacy.** Like `coverage.json`, the database reveals where your receiver is: every track ends at the edge of
its range. Don't share the file, and keep real coordinates out of anything you publish. `*.db`, `*.db-wal`
and `*.db-shm` are ignored by git and Docker builds.

## Statistics

The Statistics page (`/stats`, linked from the header) shows where the disk goes and what the receiver heard over
24 hours, 7 days, 30 days, a year or a custom span of days. The range is kept in the URL, so a view can be shared.
It refreshes once a minute and doesn't use the live WebSocket.

- **Storage:** a bar of tape, flight history, other files and free space, and in plain words how fast the tape and
  the database grow and where they level off, e.g. "The tape grows about 36 MB per day; it levels off at about
  500 MB after 14 days". Growth is measured from the hourly size samples (falling back to the last day of tape
  segments); shrinking steps are retention at work and don't count. Steady state is growth × retention. Data kept
  forever (`retention: 0`) counts towards "the disk is full in…", everything still growing towards "the disk
  guard starts deleting in…". An amber warning appears below twice `tape.minFreeMB` free or after the guard has
  deleted segments, a red one when it is deleting or recording is paused.
- **Today and Yesterday:** tiles with the different aircraft of the day, how many were new to us and the share
  new, split into ADS-B and Mode-S only. Today counts so far. They don't follow the range picker.
- **Aircraft per hour:** distinct ICAO addresses heard in each hour, stacked as ADS-B (any ADS-B flight in the
  hour) and Mode-S only, with decoded messages on a second axis. The current hour is lighter.
- **Aircraft per day:** different aircraft per day, stacked as new and returning, with the share new as a line.
  Learning-period days are hatched and today is lighter. Clicking a day lists its new aircraft under the chart:
  ICAO, callsign, country, first-seen time and ADS-B or Mode-S. Each row opens the aircraft's history on the map.
- **Watchlist:** your watched aircraft with callsign, note, country, live or last seen, flights, days and max
  distance in the range and total flights ever; watched aircraft seen per day; and their latest flights, where ▶
  replays a flight still on the tape. An aircraft row opens its history on the map.
- **Hour × weekday:** the average aircraft per hour for each weekday and hour, in the browser's timezone.
- **Countries:** aircraft-hours by country of registration (from the ICAO address): each aircraft counts once
  per hour it was heard, so long ranges add up without keeping every flight. The top 15, the rest as "Other".
- **Operators:** aircraft-hours by airline designator, the first 3 letters of callsigns like `KLM1023`. Other
  callsigns (registrations, most military and GA) aren't counted.
- **Altitude:** stored positions per 5000 ft band, plus on the ground and unknown. Track points are kept about
  every 5 s (more while turning or climbing), so this is close to the time spent at each altitude.
- **Max range per day:** the furthest stored position each day, with the best day marked; useful for comparing
  antennas.
- **ADS-B position quality:** ADS-B aircraft per hour by the worst position quality they reported in it: lost,
  degraded, no position received at all (no loss reported, usually range or too few frames), or OK, with the share
  lost or degraded as a line. A weekday × hour heatmap of that share shows recurring GNSS interference. Hours rolled
  up before this was recorded are recomputed while their flights are stored, but without losses (none were kept).
- **Receiver health:** frames per hour, the share failing CRC, and silent minutes (minutes without a single frame,
  whether the receiver died or the connection dropped) in red. The tooltip adds bit errors fixed, CPR rejections,
  reconnects and the mean signal level (Beast only). Like messages, these exist only for hours the service ran
  through from start to end.
- **Notable aircraft:** emergency squawks (7500, 7600, 7700; when first seen in the flight), flights that lost their
  position (first time in the flight) and ICAO addresses heard for the first time. Each row opens playback at that moment with the aircraft selected. "First" means since the
  flight history began: the first sightings of addresses are never deleted.
  When upgrading an existing database, every aircraft already in it is "new" at its first stored flight, so the
  list becomes meaningful after a while.

Clicking an hour bar, a heatmap cell (its latest hour) or a max-range day opens the map in playback at that hour.

**Daily totals: definitions.** Hourly rows can't be added up into daily totals, because an aircraft heard in five
hours would count five times. So the service keeps one small row per aircraft per day, `daily_aircraft`, about a
few hundred rows a day.

- **Day:** a calendar day in `stats.timezone`. When that differs from the browser's timezone, the chart says so.
- **Recorded that day:** the aircraft has at least one flight overlapping the day, ADS-B or Mode-S only. It counts
  as ADS-B if it sent ADS-B at any time that day.
- **New to us:** the day of the aircraft's first sighting ever. First sightings (`aircraft_seen`) are never
  deleted, so an aircraft that comes back after years, or after longer than any retention, is still returning, not
  new.
- **Returning:** recorded that day minus new.
- **Learning period:** the first 7 days after the oldest sighting. When recording starts nearly everything is
  new, so these days are hatched and their high numbers shouldn't be read as a trend.
- **Today:** comes from the same table, which is filled by the hourly rollup, plus the hours not rolled up yet,
  computed from the flights. It is marked "so far".
- **Approximate days:** after `stats.timezone` changes, the table is rebuilt in the background from the stored
  flights. Days whose flights were already deleted by `history.retention` can't be rebuilt; they keep their old
  counts, are logged, and are marked approximate in the tooltip and the API. The first build after an upgrade also
  runs in the background, and the first stored day may be partial if flight retention had deleted older flights.
- **Retention:** daily rows are deleted with `stats.retention`, like the other rollups. "Days seen" in the
  aircraft history panel uses them too, so it outlives flight retention.

The charts come from hourly rollups in the flight history database, so they need `history.enabled`. A job
computes the previous hour at five past each hour; at start it backfills missing hours from the stored flights in
the background, and recomputes hours of an older rollup version while their flights are still stored. Messages
and the receiver counters are known for hours seen from their start: on shutdown the service saves the counters
of the unfinished hours (and of the previous hour while its rollup is pending), and the next run adds to them,
counting the downtime as silent minutes. They stay unknown (NULL) for the hour the service first started in, after
a crash, and for backfilled hours. Rollups are small (one row per hour plus one per country,
callsign prefix and altitude band heard: about 1–2 KB per hour at a busy site, 10–20 MB per year) and kept much longer than flights:

```yaml
stats:
  retention: 8760h   # rollups older than this are deleted daily; 0 keeps them forever
  timezone: Europe/Berlin   # days of the daily totals (IANA name); empty: the server's zone
```

Set `stats.timezone` to your own zone. When it is empty the server's zone is used, and under systemd or in the
Docker image that is often UTC, which would end your days at a different hour than your clock.

## Tape recorder and playback

The service records every frame it receives, 24/7, to compressed hourly files, and the UI can play any moment
back exactly as it looked live: map, table, trails, detail panel, signal levels, Comm-B data. Playback decodes the
raw frames again through a second, separate tracker per browser tab, so it never touches the live view, the
flight history, the coverage or the live stats.

```yaml
tape:
  enabled: true
  dir: tape             # relative to the working directory (the state dir under systemd and in Docker)
  segment: 1h           # must divide a day evenly
  flushInterval: 5s     # a crash loses at most this much
  retention: 336h       # 14 days; segments are deleted hourly; 0 keeps everything
  minFreeMB: 1024       # below this free space the oldest segments go, then recording pauses

playback:
  maxSessions: 4        # browser tabs in playback at once; 0 disables playback
  idleTimeout: 30m      # a session paused this long frees its memory; play rebuilds it
```

**Format.** `tape/YYYY/MM/DD/YYYYMMDDTHHMMSSZ.tape.gz`, one file per UTC segment. Inside the gzip stream: a header
(`DF17TAPE`, format version 1, segment start in unix ns), then per frame the time since the previous frame
(uvarint ns), the receiver's 48-bit 12 MHz timestamp, the Beast signal byte (0 for AVR), the length and the frame
bytes. The file being written is `….tape.gz.part`; it is renamed when the hour ends and finalized at the next start
after a crash. A cut-off tail reads fine up to the last flush.

**Disk use.** About 14 bytes per frame: at 55 frames/s, about 65 MB a day, 0.9 GB for the default 14 days.
`/api/stats` reports `tapeRecording`, `tapePaused`, `tapeOldest`, `tapeNewest`, `tapeBytes`, `tapeFramesWritten`,
`tapeDropped` and `tapeWriteErrors`. Recording never slows decoding: a full write queue drops (and counts) frames.

**Privacy.** A tape reveals where the receiver is, just like `coverage.json` and the history database. `/tape/`
and `*.tape.gz*` are ignored by git and Docker builds; don't publish tape files.

### Playback

The **tape deck** under the header:

- **● REC** is red while recording, also in a quiet sky (the tooltip then says how long nothing was heard); amber
  when frames are dropped, writes fail, the writer stops flushing, the source is disconnected or recording is
  paused because the disk is low (hover for the reason); grey when the tape is disabled. Ages are measured on the
  server's clock (`serverTime` in `/api/stats`), so a browser with a wrong clock doesn't raise false alarms.
- **⏮** goes to the oldest recording, **⏪** back 10 s (Shift: 1 min). In playback also **⏸** pause (**▶** play while paused),
  **⏩** speed (1×, 2×, 4×, 8×, 16×, 60×) and **⏭ LIVE**.
- The **tape counter** shows the playback time, or **LIVE** and the server's time, in local time with UTC beneath
  (each with its date when it isn't today's); click it to type a local date and time. It flashes when playback jumps over a silence of more than a minute.
- The **timeline** shows the recorded spans with gaps hatched; click or drag to seek, and zoom to 1 hour, 6 hours,
  1 day or the whole tape. With `history.enabled` it also shows the traffic (flights per minute, ADS-B darker) and
  red markers for emergency squawks. To replay an aircraft's latest flight, use ▶ in the header search results.
- **Keyboard** (not while typing): Space play/pause, ←/→ ±10 s, Shift+←/→ ±1 min, L live.
- **Moment links:** `/?t=2026-11-20T10:00:00Z&speed=4&icao=738ABC` opens playback at that moment with that
  aircraft selected. **Copy link** in the detail panel includes the moment while in playback.

A seek rebuilds the state from the tape, starting `max(trails.window, tracker.ttl) + 1m` before the target, so
aircraft and trails look exactly as they did live. Pausing stops the clock, so nothing expires. Playback that
catches up with now returns to live by itself; at 1× it stays behind, like a time-shifted recording.

**Protocol.** On `/api/ws` the client sends `{"type":"playback","data":{"action":…}}` with `play`, `pause`,
`live`, `seek` (`"t"`: RFC 3339), `speed` (`"speed"`) or `step` (`"seconds"`, ±). While in playback, `aircraft`,
`trails` (a full one after every seek) and `trailPoints` come from the session; `stats` and coverage stay live.
Every update carries `{"type":"playback","data":{"mode","t","speed","playing","gapSkipped","tapeStart","tapeEnd"}}`.
An invalid command gets `{"type":"error","data":{"message"}}` back.

**Replaying a tape as the input.** `source.url: tape://<dir>?from=<RFC 3339>&speed=<x>` (speed 0: as fast as
possible) feeds a tape through the whole service instead of a receiver, for example on another machine; recording
is off while the input is a tape.

## Web UI

Open `http://<host>:8080/` for a live map and a table of aircraft. The UI is built into the binary, so
there's nothing else to deploy.

- **Map** (Leaflet, OpenStreetMap tiles, no API key): the receiver with range rings at 25/50/100 nm, and
  aircraft rotated by track and colored by altitude (legend bottom-left). With Beast input, the legend has an
  Altitude/Signal switch that colors markers by signal level instead, from red (weak, -36 dBFS) to green
  (strong, -3 dBFS), to check antenna coverage. RSSI is averaged over each aircraft's last 8 frames.
  The **Coverage** switch in the legend has three views. **Outline** draws the furthest position seen in each
  2° of bearing, so blocked directions show up as dents; hover it for the range, bearing and altitude.
  **Signal** (Beast input) and **Count** are heatmaps of 2° × 5 NM wedges around the receiver, colored by the
  average signal level or by how many positions were decoded there (log scale), for all altitudes or one band;
  hover a wedge for its numbers. The signal average only covers decoded frames, so cells near the edge look
  stronger than they are; use Count to see where reception thins out. Set `coverage.file` to
  keep the outline and the grid across restarts. It is saved every minute and on shutdown, and starts over when the
  receiver position changes. Labels show callsign and altitude
  in hundreds of feet, or "GND" for aircraft on the ground, which are drawn in a neutral color. Trails come
  from the server and cover the last `trails.window` (10 minutes), also in a window opened later. Aircraft whose position is older than 30 s fade out.
  The **icon** follows the ADS-B emitter category: heavy (A5, drawn larger), large (A3/A4), small (A2), light
  and ultralight (A1/B4), high performance (A6), helicopter (A7), glider (B1), balloon (B2, not turned), UAV (B6)
  and ground vehicles (C1/C2); Mode-S-only aircraft and other categories keep the generic icon. The legend lists
  the icons currently on the map, and the detail panel names the category, e.g. "A3 (large)".
  The browser loads the tiles itself, from openstreetmap.org by default, so the map needs internet access
  unless you use your own tile server (see below).
- **Waypoints:** named fixes from the config, drawn under all traffic in live and playback, see
  [Waypoints](#waypoints).
- **Table:** every aircraft, including Mode-S-only ones (marked "no pos"), with its map icon in the same color
  (altitude or signal, as chosen in the legend) and turned to its track. Every column sorts, with unknown
  values last. Emergencies (7500/7600/7700 or an ADS-B emergency state) are red and pinned to the top.
  The header search highlights the aircraft it finds (callsign, ICAO or squawk) in the table and with a ring on
  the map, without hiding the others, and scrolls the table to the first one; the table's own checkboxes show
  only aircraft with a position or only watched ones.
- **New aircraft:** rows of aircraft first seen in the last 30 s are highlighted in amber, fading out, and
  their map marker pulses briefly when it appears.
- **Selection:** clicking a marker or a row highlights the aircraft in both, opens a detail panel with every
  known field (including the selected altitude and heading, altimeter setting, autopilot modes, roll and
  Mach), and links to ADS-B Exchange. Clicking a row pans the map to the aircraft. With history enabled, the
  panel also shows the route, registration, aircraft type and operator you entered, and **Edit** changes them
  (see [Reference data](#flight-history)).
- **Panels:** the **Table** and **Legend** switches in the header hide the aircraft table (the map takes the
  full width) and the map legend with its color and coverage selectors. Each browser remembers the choice.
- **Statistics:** the header link opens the [Statistics](#statistics) page.
- **Shareable links:** the address bar follows the selection, the search text and the table's filters and sort, e.g.
  `/?icao=738ABC&q=ELY&pos=1&sort=-altitude` (`-` sorts descending; defaults are left out). Opening such a
  link selects the aircraft and pans to it as soon as it is heard. **Copy link** in the detail panel copies
  the address, also over plain http on a LAN address.
- **Live data:** the page receives everything over one WebSocket (`/api/ws`) and never polls. The header
  shows the aircraft count, messages per second, the receiver source status and the connection state. The
  page reconnects with backoff by itself.
- **Tape deck:** the bar under the header shows **● REC** and the playback controls, see
  [Playback](#playback).
- **Buttons** show a tint on hover and a darker tint with a 1 px press while clicked, a ring when reached with
  the keyboard, and pulse while they wait for the server (lookups, Save, ▶ in the search).
- Light and dark themes follow the OS setting. On narrow screens the map sits above the table; on wide
  screens a splitter between them can be dragged.

### Aircraft history

With history enabled, every aircraft ever seen can be looked up, including ones that aren't received now.

- **Search.** The page has one search box, in the header (press `/` to jump to it). It finds aircraft by ICAO
  address (a hex prefix), callsign (a prefix, or any part from 3 characters), registration you entered with
  **Edit** (the same, dashes and spaces ignored: `4XEKA` finds `4X-EKA`; history only) or, for aircraft on the
  map, squawk (4 digits), and while text is in it the matching aircraft are highlighted in the table and ringed on the map (`q=` in the link). Results
  show the last callsign, the registration, the others, the country, "live" or the last-seen time and the number of flights; arrow
  keys and Enter pick one, Esc closes the list and a second Esc clears the text. An aircraft on the map is
  selected as from the table; any other opens its history in the detail panel, marked "Not received now", with
  its latest flight drawn on the map. **Edit** works there too (the route is stored by the last callsign), and an
  edit in progress continues when the aircraft appears on the map. With the tape, stored aircraft get **▶**, which winds the tape to 30 s
  before their latest flight and selects them (disabled when the tape no longer covers it). Without history the
  box only searches the aircraft on the map.
- **History section.** The detail panel of any selected aircraft (from the search, the table or the map) has a
  collapsible History part: first and last seen, flights, days seen, callsigns, highest altitude, closest and
  furthest distance, and the flights newest first, 20 at a time. When older flights were deleted by retention, it
  says which period the details cover.
- **Tracks.** The eye button of a flight draws its stored track on the map: dashed and thinner than live trails,
  in the same altitude colors, with a hollow start dot and a filled end dot, above waypoints and coverage and under
  live traffic. Hover anywhere on it for the time, altitude, speed and track there. "Show last 10 on map" and
  "Clear tracks" do what they say, at most 20 tracks show at once, and the map fits them the first time (and on
  "Fit"). Tracks stay through live and playback and when the panel is closed (a map click or ×); a "Clear tracks
  (N)" chip in the map corner then removes them. Selecting another aircraft replaces them.
- **Profile.** The Profile button charts the flight: altitude and ground speed over time, or for a Mode-S-only
  flight its altitude samples with squawk changes marked. Hovering the chart marks the place on the map track, and
  hovering the track marks the chart.
- **Play.** ▶ Play winds the tape to 30 s before the flight and keeps the aircraft selected; it is disabled when
  the tape no longer covers the flight.
- **Links.** "Copy link" includes `history=<icao>` (an aircraft not on the map), `flights=<id,…>` (the shown
  tracks) and `profile=<id>`, together with `t`/`speed` in playback.

### Watchlist

With history enabled, you can mark the aircraft you care about. Tick **★ Watch** in the detail panel (also for an
aircraft found in the search that isn't received now) and add a short note if you like. The list is stored by ICAO
address in the history database, is never deleted by retention, and every open tab gets the change at once.

- **Table:** a ★ before the ICAO address, and a "watched" filter (`watched=1` in the link).
- **Map:** a steady gold ring around the marker.
- **Alert:** when a watched aircraft appears (first heard under 30 s ago, again only after it expired and came
  back), a toast says "Watched 4CA123 (RYR12) is in range"; clicking it selects the aircraft. A short bell rings
  too. The 🔔 button in the header mutes it, and the choice is remembered in the browser. Browsers allow sound only
  after you click or press a key on the page once, so a freshly loaded tab stays silent until then. Nothing alerts
  in playback.
- **Statistics:** the Watchlist section (see [Statistics](#statistics)).

### Emergency alerts

When an aircraft on the map starts squawking 7500 (hijack), 7600 (radio failure) or 7700 (general), or reports an
ADS-B emergency state (medical, minimum fuel, no radio, unlawful interference, downed aircraft), a red toast says
e.g. "Emergency 7700 (general) · ELY7700 380564" and an alarm (three quick strikes, unlike the watch bell)
sounds. Each emergency alerts once per aircraft and code; emergencies already in progress when the page opens are
only shown in red at the top of the table. The same 🔔 button mutes it (it is shown also without history), and
nothing alerts in playback.

### Own tile server

[`deploy/tiles`](deploy/tiles/README.md) is a ready tile server (Docker): a world overview plus detailed regions, offline, with its own light
style. It publishes `layers.json`, which the UI draws as one world layer plus a layer per region:

```yaml
map:
  tileLayersUrl: http://<tile-host>:8082/layers.json
  tileUrl: http://<tile-host>:8082/styles/world/{z}/{x}/{y}{r}.png   # used only while layers.json can't be loaded
  attribution: '&copy; OpenStreetMap contributors &middot; Protomaps'
```

Point `tileUrl` at your server as well: its default is public OpenStreetMap, which would otherwise receive the viewed
areas while your server is down. The UI reloads `layers.json` every 5 minutes, so a new map build appears without a
page reload; after a failed load it retries after 60 s, backing off to 5 minutes. Its `tileLayersUrl` server must
allow cross-origin reads (the bundled cache does).

For any other tile server:

Set the `map` section of the config to any XYZ tile server, for example a self-hosted one on your LAN. The map
then works without internet access:

```yaml
map:
  tileUrl: http://tiles.lan:8080/styles/basic/{z}/{x}/{y}.png   # must contain {z}, {x}, {y}; {s} optional
  attribution: '&copy; OpenStreetMap contributors'
  maxZoom: 18
  darkFilter: false   # true inverts the tiles in dark mode; turn off if your style is already dark
```

The URL must be reachable from the browser, not just from the server. Changing it needs only a restart, not a
rebuild.

Tips for a self-hosted server:

- **The URL format depends on the server.** Typical forms are:

  | Server | `tileUrl` |
  |---|---|
  | [openstreetmap-tile-server](https://github.com/Overv/openstreetmap-tile-server) (Docker) | `http://<host>:8080/tile/{z}/{x}/{y}.png` |
  | [TileServer GL](https://github.com/maptiler/tileserver-gl) | `http://<host>:8080/styles/<style>/{z}/{x}/{y}.png` |

  Open a single tile such as `.../0/0/0.png` in the browser first to confirm the format.
- **No CORS setup is needed.** Leaflet loads tiles as plain images.
- **Don't mix HTTP and HTTPS.** If the UI is served over HTTPS, the tile server must use HTTPS too, or the
  browser blocks the tiles as mixed content.
- **Match `maxZoom` to what the server renders.** If it only has tiles up to zoom 16, set `maxZoom: 16`;
  otherwise zooming further shows blank tiles.
- **`darkFilter`:** keep it `true` for a standard light OSM style, and set it to `false` for a dark style.
- **When tiles don't appear,** check the tile requests in the browser's network tab for the URL and status
  code.

### Waypoints

List navigation fixes (named points from the AIP) in the `map` section, and the map shows them as small chart
symbols under the aircraft, trails and coverage, in live and playback modes. They never get in the way of the
traffic: clicks go through to the map and the aircraft.

```yaml
map:
  waypoints:
    - name: ALPHA              # 1–12 characters, unique (case-insensitive)
      lat: 250412.00N          # AIP DMS, pasted from the AIP
      lon: 0225218.00E
      icon: star
    - name: BRAVO
      lat: 25.12               # or decimal degrees
      lon: 22.95
      icon: diamond
      color: "#f80"            # optional, #rgb or #rrggbb; default: a theme color for light and dark maps
      note: fictional fix      # optional, shown in the tooltip
  waypointLabelMinZoom: 9      # names from this zoom up, symbols only below
```

These points are fictional; see the privacy note below.

**Coordinates**, for `lat`/`lon` of waypoints and of the receiver:

| Format | Latitude | Longitude |
|---|---|---|
| AIP DMS | `DDMMSS[.s]N` or `S`: `250412.00N`, `250412N`, `335130.5s` | `DDDMMSS[.s]E` or `W`: `0225218.00E`, `1511234W` |
| Decimal degrees | `25.07`, `-33.86`, `"25.07"` | `22.87`, `-151.21` |

The DMS degrees have exactly 2 digits for a latitude and 3 for a longitude, the minutes and seconds must be
below 60, and the hemisphere letter is required (either case; S and W are negative). Fractional seconds are
optional. A hemisphere letter on the wrong axis (`250412E` as a latitude) is an error, as is a decimal value
outside ±90°/±180°. A value like `2505.30` (degrees and minutes) is not accepted. Errors name the entry, and all
of them are listed together:

```
map.waypoints[3] (BRAVO): lat "326015N": minutes must be < 60
map.waypoints[4] (CHARLIE): icon "pentagon" is not one of triangle, triangleOpen, star, …
waypoints.yaml[12] (alpha): duplicate name, also map.waypoints[0] (ALPHA)
```

**Icons** (`icon`, case-insensitive, default `triangle`):

| Name | Symbol | Typical use |
|---|---|---|
| `triangle` | filled triangle | compulsory reporting point |
| `triangleOpen` | outlined triangle | on-request reporting point |
| `star` | four-pointed star | RNAV waypoint |
| `diamond` | diamond | fix or intersection |
| `circle` | filled circle | generic point |
| `circleOpen` | outlined circle | airport or airfield |
| `square` | outlined square | DME |
| `hexagon` | outlined hexagon | VOR |
| `cross` | ✕ | obstacle or hazard |
| `flag` | small flag | visual reporting point |

**Hover** a symbol for its name, its coordinates as configured and in decimal degrees, the distance and bearing
from the receiver, and the note. The legend's **Waypoints** checkbox hides them; each browser remembers it, and
the checkbox only appears when there are waypoints.

**A separate file.** AIP lists can have hundreds of points. Put them in their own YAML file, a plain list in the
same format (no `waypoints:` key), and point `map.waypointsFile` to it:

```yaml
map:
  waypointsFile: waypoints-local.yaml   # relative to the config file's directory
```

```yaml
# config/waypoints-local.yaml
- name: ALPHA
  lat: 250412.00N
  lon: 0225218.00E
  icon: star
```

Its entries are added to the inline list, and names must be unique across both. Changes take effect after a
restart.

**Privacy.** Real waypoints near your receiver reveal where it is as clearly as its coordinates do. Keep them in
your gitignored `config/config.yaml` or in a `config/waypoints*.yaml` file, which `.gitignore` and
`.dockerignore` exclude. Don't put them in issues, screenshots or committed files. The examples here, the tests
and the demo use fictional points around the placeholder receiver.

### Building

```sh
make build        # npm ci + vite build into web/dist/app, then go build: one self-contained binary
make run          # build and run with config/config.yaml
```

Without Node, `go build ./...` still works and serves a placeholder page instead of the UI.

### UI development

```sh
go run ./cmd/df17-decoder -config config/config.yaml    # backend on :8080
cd web && npm run dev                                   # UI with hot reload on http://localhost:5173
```

The Vite dev server proxies `/api` (including the WebSocket) to `http://localhost:8080`. Set
`DF17_BACKEND=http://host:port` to proxy elsewhere. Run `make test` and `make lint` for Go and UI tests,
ESLint and `tsc`.

### Demo without a radio

```sh
make demo         # generates testdata/busy.bin (150 aircraft over 10 min) and replays it in real time
make busy         # only regenerates testdata/busy.bin
```

`make demo` serves on port 8080 (`config/demo.yaml`). Stop any other instance first, or change `api.listen` there.

`cmd/replaygen` writes the synthetic capture around the receiver in `config/demo.yaml` (`-config`). `make busy`
writes Beast (`-format beast`), with a signal level that falls with distance, so the Signal view works. The
default is AVR text. By default 40% of the aircraft arrive during the replay, with airliners entering at the edge
of coverage, so new rows keep appearing. Another 30% stop transmitting early and then expire. About 15% are
Mode-S-only (half of them also answer Comm-B with BDS 4,0/5,0/6,0), one squawks 7700, and 6 more taxi at an
airfield 6 nm north-east of the receiver (surface positions, "GND" on the map), one in three of them a service
vehicle (C2). ADS-B aircraft get a mix of emitter categories (mostly large, then heavy, small, light, some
helicopters, fast jets, a glider, a balloon and a UAV), so every map icon shows up; the light ones fly low and slow
under registration callsigns. `config/demo.yaml` also has ten fictional waypoints, one of each icon, including
the demo airfield. Flags such as `-n`, `-taxiing`,
`-duration`, `-arrivals`, `-departures`, `-modes-only`, `-range`, `-lat` and `-lon` change this
(`go run ./cmd/replaygen -h`).

## Architecture

```
source (AVR / Beast / file) ──chan Frame──▶ app: modes.Decode ──▶ tracker.Update ──▶ api (JSON, WebSocket, SSE) ──▶ web UI
                                               │                      │
                                               └──── stats ◀──────────┘
```

- `internal/source`: TCP readers for AVR and Beast with exponential-backoff reconnect, and file replay paced by
  12 MHz timestamps.
- `internal/modes`: pure decoding with no I/O. It covers CRC-24, all DFs, ME type codes, Gillham, and CPR.
  Each decoder cites its section of [The 1090 MHz Riddle](https://mode-s.org/1090mhz/).
- `internal/tracker`: the aircraft table (one writer, many readers via copies), the known-address filter, CPR
  position resolving with range and speed checks, TTL expiry, thinned trails and flight segmentation.
- `internal/tape`: the raw frame recorder (hourly gzip segments, retention, disk guard), the reader (seek across
  segments, gaps, extent) and the `tape://` source. `internal/playback`: per-connection sessions that decode the
  tape into their own tracker, aged by a virtual clock.
- `internal/history`: the optional SQLite store (a non-blocking `tracker.FlightSink`, batched writer, migrations,
  retention), its read queries, and the hourly statistics rollups. `internal/storage`: the disk report behind
  `/api/storage`.
- `internal/api`: HTTP handlers, the `/api/ws` WebSocket and the embedded UI. `internal/stats`: atomic
  counters. `internal/config`: YAML defaults and validation. `internal/geo`: distance and bearing.
- `web/`: React + TypeScript UI (Vite, Leaflet, TanStack Table, and ECharts on the lazily loaded Statistics
  page), embedded through `web/embed.go`.
  `web/src/api/aircraft.fixture.json` (and the trackpoint and stats fixtures) are contracts shared by a Go test and a TypeScript test, so the JSON
  and the TS types can't drift apart.
- `cmd/replaygen`: synthetic AVR capture generator (its own frame encoders, checked against the decoder).

## Development

```sh
make test         # go test -race ./... and Vitest
make lint         # go vet, gofmt, ESLint, tsc
go fix ./...
```

`internal/modes` tests use the known vectors from mode-s.org. `internal/app` runs `testdata/capture.txt`
through the whole pipeline and checks exact counts.
