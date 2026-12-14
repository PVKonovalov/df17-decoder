# Self-hosted map tiles for df17-decoder

## 1. Overview

A small tile server for the df17-decoder map: the whole world as an overview, plus the regions you choose in more
detail. It works offline, sends the areas you look at to nobody, and puts no load on the public OpenStreetMap servers.

```
Protomaps daily planet build
   │  fetch.sh: one extract for the world, one per region
   ▼
data/<build>/{world,<region>}.pmtiles + styles + layers.json        data/current -> the active build
   ▼
tileserver-gl (draws PNG tiles from the vector data; local style, fonts and sprites)
   ▼
nginx cache (each tile is drawn once; serves layers.json)
   ▼
browser: df17-decoder draws the world layer plus one Leaflet layer per region
```

Outside your regions, and above a region's max zoom, the server enlarges the data it has: the map still draws, with
less detail. Far outside the regions at high zoom it is coarse (angular shapes, few names).

## 2. Components

| Service / script | Image or version | Port | Purpose |
|---|---|---|---|
| `tileserver` | `maptiler/tileserver-gl:v5.7.0` | 8091 | draws the tiles |
| `cache` | `nginx:1.30-alpine` | 8082 | **what clients use**: tile cache and `layers.json` |
| `fetch` (one-shot) | built from `fetch/`: `node:26-alpine`, `pmtiles` 1.31.2 (checksum-verified) | | cuts and checks the archives |
| `style` (one-shot) | `node:26-alpine`, `@protomaps/basemaps` 5.7.2 | | builds the style, downloads fonts and sprites |
| `setup.sh` | | | first-time setup |
| `fetch.sh` | | | new map, or `--rollback` |
| `test.sh` | | | checks that the layers draw |
| `legacy` | `nginx:1.30-alpine` with njs | 8083 | `/tile/{z}/{x}/{y}.png` for single-layer apps (section 7) |
| `warm.sh` | | | pre-renders tiles into the cache (section 6) |

## 3. Requirements

The host needs only Docker with Compose and bash. Tested with Docker 29.9.2 and Compose 5.6.1 on an Apple Silicon Mac
(arm64). The images and the `fetch` build also cover amd64; an amd64 host has not been tested yet.

**Disk.** The example regions, build 20261214:

| Archive | Zoom | Size |
|---|---|---|
| world | 0–7 | 191 MB |
| alps | 0–12 | 136 MB |
| zurich | 0–15 | 20 MB |
| **total** | | **347 MB** |

One zoom level more or less changes a region about twofold, and the world about threefold:

| Max zoom | alps | zurich | world |
|---|---|---|---|
| one lower | 62 MB (z11) | 9.9 MB (z14) | 45 MB (z6) |
| example | 136 MB (z12) | 20 MB (z15) | 191 MB (z7) |
| one higher | 276 MB (z13) | | 566 MB (z8) |

Two builds are kept (current and previous). Add the tile cache (at most 2 GB by default), about 1.4 GB of Docker
images and 14 MB of fonts.

**RAM.** With the three example layers, tileserver reached about 3.7 GB after drawing a few thousand tiles. It keeps
renderers for every layer, so more regions need more; there is no memory limit set. Check with `docker stats`.

**CPU and speed** (on the Mac): an uncached tile takes 0.02–0.6 s, a cached one 1–2 ms. A cold screen of 46 tiles took
2–3 s; once, just after a restart, 66 s.

## 4. Quick start

```bash
cd deploy/tiles
cp regions.example.yaml regions.yaml   # edit it
./setup.sh                             # once: style, fonts, sprites, first map
docker compose up -d                   # serve
./test.sh                              # check
```

`setup.sh` ends like this:

```
fetch: Protomaps build 20261214; estimating sizes
  world        z0-7   191.0 MB
  alps         z0-12  136.0 MB
  zurich       z0-15  20.0 MB
  total             347.0 MB
fetch: extracting into data/20261214-<time>
  ...
fetch: current map: 20261214-<time>
fetch: the server isn't running: start it with docker compose up -d
fetch: done: build 20261214, 332M, 24 s
setup: done; start the server with: docker compose up -d
```

The download time depends on your connection.

### Installing on another host

`make dist-tiles` in the repository writes `dist/df17-tiles-<version>.tar.gz`: this folder without your `regions.yaml`,
`.env`, maps and fonts. The other host needs Docker, bash and internet access:

```bash
tar -xzf df17-tiles-<version>.tar.gz && cd tiles
cp regions.example.yaml regions.yaml   # edit it, or copy your own regions.yaml over
./setup.sh && docker compose up -d && ./test.sh
```

To serve other machines, set `TILES_BIND` in `.env` to the host's LAN address.

## 5. Configuration

### regions.yaml

```yaml
build: latest          # or a pinned YYYYMMDD
world:
  maxzoom: 7
regions:
  - id: alps
    bbox: [5.9, 45.8, 10.5, 47.9]
    maxzoom: 12
  - id: zurich
    bbox: [8.4, 47.3, 8.65, 47.45]
    maxzoom: 15
```

| Field | Meaning |
|---|---|
| `build` | `latest`, or a Protomaps build date. Builds are kept for about a week only. |
| `world.maxzoom` | 0–15: detail of the world layer |
| `regions[].id` | unique; `a-z`, `0-9`, `_`, `-`, up to 32 characters; not `world` |
| `regions[].bbox` | `[minLon, minLat, maxLon, maxLat]`, min below max |
| `regions[].maxzoom` | 0–15; a region not above the world's max zoom is skipped with a warning |

At most 15 regions. Each region is its own archive from zoom 0 to its max zoom, so regions may overlap or be nested
(as Zürich is inside the Alps): the one with the higher max zoom is drawn on top.

### The bbox

`bbox` (bounding box) is the rectangle a region covers: two opposite corners in degrees.

```yaml
bbox: [minLon, minLat, maxLon, maxLat]   # west, south, east, north
```

`[8.4, 47.3, 8.65, 47.45]` runs from longitude 8.4 to 8.65 east and latitude 47.3 to 47.45 north, around Zürich.

- **Longitude comes first**, the reverse of the usual "lat, lon" order (as in `receiver.lat`/`lon`), so the two are
  easy to swap.
- West and south are negative.
- Each minimum must be below its maximum, so one box can't cross the 180° line.
- A bigger box means a bigger download, as does a higher `maxzoom`. `fetch.sh` prints each region's size first.

To get the numbers, draw a rectangle on [bboxfinder.com](http://bboxfinder.com) and copy the box in "lon, lat" order.

### Adding or removing a region

1. Edit `regions.yaml`: add or delete a block under `regions:`.

   ```yaml
     - id: vienna
       bbox: [16.2, 48.1, 16.6, 48.35]
       maxzoom: 14
   ```

2. Build the new map and check it, with the server running:

   ```bash
   ./fetch.sh
   ./test.sh
   ```

`fetch.sh` downloads every region again, not only the new one. It prints the sizes first, then restarts the server.
Open pages update within 5 minutes. `./fetch.sh --rollback` brings the previous map back; it does not change
`regions.yaml`. Each region adds memory use: check `docker stats`.

### Ports, network, cache

Set these in `deploy/tiles/.env` (gitignored):

| Variable | Default | |
|---|---|---|
| `TILES_BIND` | `127.0.0.1` | set to the host's LAN address to serve other machines |
| `TILES_PORT` | `8091` | tileserver, uncached |
| `TILES_CACHE_PORT` | `8082` | the cache |
| `TILES_CACHE_SIZE` | `10g` | cache size limit (a full warm-up of large regions needs several GB) |
| `TILES_CACHE_EXPIRY` | `365d` | tile lifetime in the cache; long, so warmed tiles aren't dropped when nobody views them for a while |
| `TILES_LEGACY_PORT` | `8083` | the `/tile/{z}/{x}/{y}.png` adapter |

**Firewall.** Bind to a LAN address, never a public one, and don't forward these ports on your router. On Linux,
ports published by Docker **bypass `ufw`**. To limit them to your LAN, filter in the `DOCKER-USER` chain (not tested
here; make it persistent with your distribution's tool):

```bash
for port in 8082 8083 8091; do
  sudo iptables -I DOCKER-USER -p tcp -m conntrack --ctorigdstport "$port" --ctdir ORIGINAL ! -s <lan-subnet> -j DROP
done
```

### Labels and style

The style is Protomaps "light". Places, water and islands show the local name, with the English name on a smaller
second line when it differs. There is no setting for the language: edit `style/build.mjs`.

| To change | In `style/build.mjs` |
|---|---|
| the second language of place, water and island names | `'name:en'` in `bilingualName`, e.g. `'name:de'` |
| the language of the other labels, such as roads | `lang: 'en'` in the `layers(...)` call |
| which layers show two lines | `bilingualLayers` |
| the size of the second line | `'font-scale'` |

A place without a name in the chosen language shows its local name only. Then rebuild the style and the map (this
downloads the map again), and check it:

```bash
./setup.sh
./test.sh
```

`./fetch.sh` alone does not rebuild the style.

`style/layers.mjs` holds two settings not to change: `sparse: false` (`true` crashes tileserver-gl 5.7.0,
[#2388](https://github.com/maptiler/tileserver-gl/issues/2388)) and `tileMargin: 128` (without it, names are cut in
half at tile edges).

## 6. Updating and rollback

`./fetch.sh` (`--config FILE` to use another regions file):

1. validates the regions and resolves `latest` to a date;
2. estimates each archive's size with a dry run, and stops if free disk space is below the total plus 20 %;
3. extracts the world and the regions (four at a time) into `data/<date>-<time>/` and verifies them;
4. writes the styles, the tileserver config and `layers.json`;
5. points `data/current` at the new build (atomically) and `data/previous` at the old one;
6. restarts tileserver and clears the tile cache;
7. deletes builds other than the current and previous.

If anything fails before step 5, the current map stays as it is.

`./fetch.sh --rollback` swaps current and previous; run it again to return. It needs no network.

Open browser pages notice a new or rolled-back map within 5 minutes, without a reload.

### Warming the cache

A new build starts with an empty cache, so the first view of every area waits while its tiles are drawn (up to
about half a second each). `./warm.sh` draws them in advance, by asking the cache for every tile of every layer in
`layers.json`:

```bash
./warm.sh        # the world at all its zooms + every region up to its full max zoom
./warm.sh 12     # the same, with region zooms capped at 12: much faster
PAR=2 ./warm.sh  # fewer parallel requests, for a busy host
RETINA=1 ./warm.sh 12   # also the @2x tiles that Retina screens request
```

Tile counts grow four times per zoom level, so size it first. The world at zoom 0-7 is about 22,000 tiles. A
country-sized region adds a few thousand tiles up to zoom 12, and tens of thousands for each zoom above. A large
multi-country region at zoom 12 is a few hundred thousand tiles: hours of rendering, several GB of cache. The script
prints the count before it starts, and a summary of HTTP statuses at the end (all `200` is good). Tiles beyond the
warmed zooms are drawn on first view, as before.

Warm-up keeps tileserver busy, and its memory use goes up while it renders, so run it at night. It covers the tiles
of each layer inside its own bounds. df17-decoder also draws the world layer underneath the regions; those mostly
hidden tiles fill in on first view.

Monthly updates with a warm-up on Ubuntu, with `crontab -e`:

```
0 4 1 * * <path>/deploy/tiles/fetch.sh >> $HOME/df17-tiles.log 2>&1 && <path>/deploy/tiles/warm.sh 12 >> $HOME/df17-tiles.log 2>&1
```

The log is that file. The user running it must be allowed to use Docker. On a Mac, run `fetch.sh` by hand.

## 7. Using it from df17-decoder

```yaml
map:
  tileLayersUrl: http://<tile-host>:8082/layers.json
  tileUrl: http://<tile-host>:8082/styles/world/{z}/{x}/{y}{r}.png
  attribution: '&copy; OpenStreetMap contributors &middot; Protomaps'
  maxZoom: 17
```

- `tileLayersUrl` draws the world plus your regions.
- `{r}` makes Retina screens ask for double-resolution (`@2x`) tiles: sharper, not more detailed. The layers in
  `layers.json` have it too. They take longer to draw and use more cache space.
- `tileUrl` is used only while `layers.json` can't be loaded. **Point it at your server**: its default is public
  OpenStreetMap, which would then receive the areas you view.
- `maxZoom` is how far the map zooms in. It may exceed the regions' max zoom; the server enlarges the data.
- `<tile-host>` must be reachable from the browser.

### Applications with a fixed `/tile/{z}/{x}/{y}.png` URL

Some applications (for example an older Leaflet app built for an OpenStreetMap tile server) can only use one tile
layer, with a fixed path `/tile/{z}/{x}/{y}.png`. Point them at the `legacy` adapter:

```
http://<tile-host>:8083/tile/{z}/{x}/{y}.png
```

For each tile, the adapter picks the most detailed style whose region covers that tile: the last matching region in
`layers.json`, otherwise the world. So these applications get the same world-plus-regions map as df17-decoder, from a
single layer. Requests go through the tile cache with the build version, so they share warmed tiles and never show
an old build. New regions and new builds are picked up without a restart. A tile on a region's edge comes entirely
from the region (extracts contain whole tiles), so there is no seam inside a tile.

Check it, with a tile inside one of your regions at its zoom:

```bash
curl -s -o /tmp/t.png -w "%{http_code} %{content_type}\n" http://127.0.0.1:8083/tile/<z>/<x>/<y>.png
```

`200 image/png` is good. If the application can only use port 80, set `TILES_LEGACY_PORT=80` in `.env` (when
nothing else on the host uses 80).

## 8. Verification

`./test.sh` asks the cache for a few tiles of every layer: five for the world (one of them enlarged, at zoom 10), and
the centre of each region at its lowest and highest zoom. A region tile must differ from a blank one.

```
map 20261214-<time>
ok   world        0/0/0              45278 B
ok   world        10/550/335         19319 B
ok   alps         12/2141/1443       31606 B
ok   zurich       15/17159/11475     89868 B
  ...
all tiles render
```

A `FAIL` line names the layer and `z/x/y`, with `(blank)` or the HTTP status; the exit code is 1. It does not check
how the map looks.

## 9. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Blank map above zoom 7 outside the regions | `map.tileUrl` alone, or `layers.json` not loading | set `map.tileLayersUrl`; see the browser console |
| Boxes instead of letters | fonts missing | delete `style/fonts`, run `./setup.sh` |
| Hebrew or Arabic in the wrong order | a changed style or tileserver version | go back to the pinned version |
| `port is already allocated` | another program has 8091 or 8082 | set `TILES_PORT` or `TILES_CACHE_PORT` in `.env` |
| `pmtiles extract failed` | the pinned build is no longer kept | use `build: latest` |
| `not enough disk space` | | free space, or lower a `maxzoom` |
| `another fetch.sh is running` | a killed run left its lock | remove `data/.lock` |
| tileserver restarts repeatedly | out of memory, or a damaged build | `docker compose logs tileserver`; `./fetch.sh --rollback` |
| Old map after an update | the page hasn't reloaded `layers.json` yet | wait 5 minutes, or reload |
| Adapter returns 404 | the path isn't exactly `/tile/z/x/y.png`, or the tile number is out of range | check the URL the application requests |
| Adapter returns 502 | the cache or tileserver isn't up | `docker compose ps`; `docker compose logs legacy` |
| `warm.sh` shows many non-`200` statuses | tileserver overloaded, or restarted during warm-up | run again with `PAR=2` |
| Slow first views after an update | the new build's cache is empty | run `./warm.sh` after `./fetch.sh` |

## 10. Privacy

- Your regions stay in the gitignored `regions.yaml`, and the archives in the gitignored `data/`.
- `layers.json` contains the region bounds: anyone who can reach port 8082 can read them.
- While serving, the server makes no external requests. `setup.sh` and `fetch.sh` download from GitHub, Docker Hub,
  npm and Protomaps; Protomaps sees which areas `fetch.sh` downloads.
- The examples here are neutral places, not anyone's real regions.
