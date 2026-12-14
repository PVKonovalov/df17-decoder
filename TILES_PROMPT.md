# Task: Self-hosted map tiles (world overview + detailed regions) in Docker

## Context

Read `CLAUDE.md` first and follow its rules: ask before each milestone, add a line to `RELEASE.md` after each one, don't commit or push.

The web UI uses Leaflet with raster XYZ tiles from `map.tileUrl` (default: public OpenStreetMap). I want **my own tile server**:
- It **works offline**.
- It **doesn't send viewed areas to third parties.**
- It **doesn't load the public OSM tile servers** with a map that's open 24/7.

The map content is:
- **the whole world as an overview,** up to zoom 7
- **a list of configured regions with more detail,** each with its own max zoom (for example, one large region up to zoom 12 and one small region up to zoom 15)

This is a deployment add-on in `deploy/tiles/`. It's **not** part of the Go binary. df17-decoder only gets a different `map.tileUrl`.

## The deliverable: one compose file and a few bash scripts

The end result I want is deliberately small: **`deploy/tiles/docker-compose.yaml` plus a few bash scripts.** The host needs only **Docker (with Compose) and bash**: no Node, no Go, no Make, no `pmtiles` binary. Every tool runs in a container started by the scripts or the compose file.

```
deploy/tiles/
  docker-compose.yaml     # tileserver + nginx cache; one-shot "style" and "fetch" services under profiles
  setup.sh                # first-time setup: checks Docker, creates data/, builds the style and downloads fonts and sprites, runs a first fetch
  fetch.sh                # (re)builds the map archive from regions.yaml, swaps it in, reloads, clears the cache; rollback with --rollback
  test.sh                 # tiles-test checks (see below)
  regions.example.yaml    # committed; copy to regions.yaml (gitignored)
  config.json, style/     # tileserver-gl config, style generator (runs in a node container)
  README.md               # the description document (see "Description document" below)
```

Usage should be exactly:
```bash
cp regions.example.yaml regions.yaml   # edit it
./setup.sh                             # once
docker compose up -d                   # serve
./fetch.sh                             # update the map, e.g. monthly from cron
```


## Current design (supersedes conflicting text below)

Milestone 1 replaced the merged-archive design. Where this section and the rest of the document disagree, **this section wins**:

- **No merge, no zoom bands.** Build `world.pmtiles` (z0 to the world max zoom) plus **one archive per region** (z0 to the region's max zoom, its bbox). Each archive has its own generated style, so every source's max zoom is correct and MapLibre overzooms natively. `sparse: false`.
- **Builds** live in `data/<build>/`, and `data/current` is a symlink to the active one. Swap and `--rollback` are one symlink change. There's no `data/osm.pmtiles`.
- **`style/layers.mjs`** generates the tileserver config, the styles and **`layers.json`**: `{version, layers:[{id, url, minZoom, maxZoom, bounds}]}`, world first. The nginx cache serves it with CORS. Tile URLs and the cache key include `version`.
- **Ports:** tileserver `TILES_PORT` (default **8091**), cache 8082 (what clients use). Both bind to 127.0.0.1 unless a LAN address is set in `.env`.
- **df17-decoder:** optional `map.tileLayersUrl` → the UI draws the world layer plus one Leaflet layer per region (`bounds`, `minZoom` = world max + 1, all layers up to `map.maxZoom`). `map.tileUrl` is the fallback and should point at the local world style, never public OSM.

## Decisions already made

- **Data:** Protomaps daily planet builds (`https://build.protomaps.com/YYYYMMDD.pmtiles`), cut with the `pmtiles` CLI:
  - `pmtiles extract <build> world.pmtiles --maxzoom=7`
  - one `pmtiles extract <build> <region>.pmtiles --bbox=… --maxzoom=…` per region (or `--region=<geojson>`)
  - then **merge** them into one archive. All the parts come from the same build, so overlapping tiles are identical and the result is seamless. Use `pmtiles merge` if the pinned CLI version has it. If it doesn't, find the supported way to combine archives, or serve them as separate sources stacked in one style, and tell me which you chose and why.
- **Rendering:** `maptiler/tileserver-gl` (the **full** image, not `-light`, which can't rasterize) serves **raster PNG** tiles rendered from the vector archive with MapLibre Native. Leaflet stays unchanged. **Pin a version**, and use one with both linux/amd64 and linux/arm64 images (I test on an Apple Silicon Mac and deploy on Ubuntu amd64).
- **Style:** the Protomaps basemap **light** flavor, generated with `@protomaps/basemaps` (`layers(source, namedFlavor("light"), {lang: "en"})`), then post-processed for bilingual labels (below). **Light only;** no dark style. df17-decoder keeps `map.darkFilter` as it is.
- **Labels: local name + English.** Each place label shows the local name, plus the English name on a second, slightly smaller line when `name:en` exists and differs from the local name.
  - Protomaps splits multi-script local names into `name`, `name2` and `name3`, with their scripts in `script`, `script2` and `script3`; handle those too.
  - Use a MapLibre `format` expression.
  - Hebrew and Arabic must render with correct right-to-left order and Arabic letter shaping. **Verify this visually** (see the tests).
- **No external requests at run time.** Fonts (glyph PBFs) and sprites are downloaded once (Protomaps basemaps assets) and served by tileserver-gl from local files.

## Regions config (privacy)

- `deploy/tiles/regions.yaml` (**gitignored**, my real regions) and `deploy/tiles/regions.example.yaml` (committed):
  ```yaml
  build: latest          # or a pinned YYYYMMDD
  world:
    maxzoom: 7
  regions:
    - id: alps
      bbox: [5.9, 45.8, 10.5, 47.9]   # minLon, minLat, maxLon, maxLat
      maxzoom: 12
    - id: zurich
      bbox: [8.4, 47.3, 8.65, 47.45]
      maxzoom: 15
  ```
- **The example file and all docs use neutral example regions** (the Alps and Zürich above). **Never put my real regions, bounding boxes or place names in committed files, logs pasted into docs, or screenshots.** Add `deploy/tiles/regions.yaml`, `deploy/tiles/data/` and `*.pmtiles` to `.gitignore` and `.dockerignore`.
- Validation: the bbox is in range with min < max; 0 ≤ maxzoom ≤ 15 (the Protomaps maximum); ids unique.

## Files (`deploy/tiles/`)

- **`docker-compose.yaml`** with three services:
  - **`fetch`:** one-shot (profile `fetch`), runs `fetch.sh`. Use the official `pmtiles` CLI image if it has a shell; otherwise a small Alpine image with the pinned `pmtiles` release binary (checksum-verified) for the host's architecture.
  - **`tileserver`:** `maptiler/tileserver-gl:<pinned>`, read-only data mount, `restart: unless-stopped`, port configurable (default 8081), healthcheck.
  - **`cache`:** nginx in front of tileserver, caching PNG tiles on disk with a size limit and an expiry, so each tile renders once.

  Bind to the LAN, not the internet, and document the firewall.
- **`fetch.sh`:**
  1. Resolve `build: latest` to a concrete date from the Protomaps builds list. Builds are kept for about a week, so always pin the date you resolved, and record it.
  2. `--dry-run` every extract first and print the size per part and in total. Abort if free disk space is below the total + 20%.
  3. Extract the world and the regions in parallel, with sensible `--download-threads`, and merge.
  4. Verify the result with `pmtiles verify` (or `show`).
  5. Write `data/osm-<date>.pmtiles`, then switch `data/osm.pmtiles` to point at it with an atomic rename or symlink.
  6. Keep the previous archive for rollback; delete older ones.
  7. Restart or reload tileserver, and clear the nginx cache.
  8. Log a summary: the build date, sizes, zoom ranges and duration.

  It's idempotent, `set -euo pipefail`, and fails clearly.
- **`style/`:**
  - a small Node script (run in a `node:` container, so nothing is needed on the host), pinning `@protomaps/basemaps`, that writes `style/light.json` with the bilingual label patch, pointing at the local `pmtiles://` source, glyphs and sprites
  - the downloaded fonts and sprites
- **`config.json`** for tileserver-gl: the data source `osm.pmtiles`, the style `light`, a tile size of 256 for Leaflet (and a 512/retina option if supported), and the attribution "© OpenStreetMap contributors · Protomaps".
- **No Makefile targets.** The scripts are the interface. Each prints `--help`, uses `set -euo pipefail`, works from any current directory, and runs on Linux and macOS (bash 3.2 compatible, because macOS ships an old bash).
- **Scheduled updates:** no systemd unit. The README shows a monthly cron line that runs `fetch.sh` with logging to a file. On the Mac, updates are manual.

## df17-decoder changes (small)

- Document the local tile server in the README and in comments in `config/config.example.yaml`:
  - `map.tileUrl: http://<tile-host>:8081/styles/light/{z}/{x}/{y}.png` (or the nginx cache port)
  - `map.attribution`
  - `map.maxZoom` = the highest region max zoom (15). Beyond a region's max zoom, and outside the regions beyond 7, tileserver-gl overzooms the vector data: the map still draws, with less detail. Check that this looks acceptable, and say so in the README.
- No code changes unless something in the map config doesn't fit, for example tiles needing `tms` or a different tile size. Ask first if so.

## Description document (`deploy/tiles/README.md`)

A complete, standalone description of the tile service, in the style of `dump1090-setup.md`. Someone who has never seen this chat must be able to set it up, run it and maintain it from this document alone. Write it **after** milestone 2, from the real behaviour, with **measured** numbers (sizes, render times, versions), not estimates. Structure:

1. **Overview:** what it does and why (offline, privacy, no load on public OSM servers), with a short diagram of the flow: Protomaps build → `fetch.sh` (extract by zoom band, merge) → `osm.pmtiles` → tileserver-gl (style, fonts, sprites) → nginx cache → browser (Leaflet in df17-decoder).
2. **Components table:** each container and script, its image or version, port and purpose.
3. **Requirements:** Docker and Compose versions, disk space (with the measured archive sizes for the example regions and a rule of thumb: each extra zoom level roughly doubles a region), RAM and CPU notes, arm64 and amd64.
4. **Quick start:** the four commands, with expected output.
5. **Configuration:** `regions.yaml` field by field; how zoom bands are derived from overlapping regions, with an example; the world max zoom; ports and LAN binding; cache size and expiry; the label style (local name + English) and how to change it.
6. **Updating and rollback:** what `fetch.sh` does step by step, the build pinning and the one-week Protomaps retention, the dry-run size report, the disk check, the atomic swap, `--rollback`, the cron line, log location.
7. **Using it from df17-decoder:** the exact `map.tileUrl`, `map.attribution` and `map.maxZoom`, and what overzoom looks like outside the regions.
8. **Verification:** what `test.sh` checks and how to read its output.
9. **Troubleshooting:** a table of symptom → cause → fix (blank tiles above the world zoom, missing glyph boxes, wrong RTL text, port conflicts, Protomaps build not found, disk full, stale tiles after an update).
10. **Privacy:** regions stay in the gitignored `regions.yaml`; no external requests at run time; the README examples use neutral regions only.

Use placeholders for host names and IP addresses, and the neutral example regions everywhere. The main README gets only a short pointer to this document.

## Tests and checks (`./test.sh`)

- **The fetch with the example regions** completes on the Mac (arm64) from a clean state. The dry-run size report matches the final size within ~5%.
- **Tile coverage:** request PNGs at:
  - world z0–7 in several places
  - each region at its max zoom (non-empty, a real image)
  - a point outside all regions at z10 (overzoomed, still a valid image)
- **Visual label check:** render and save sample tiles, and **look at them**, for these cases:
  - Latin-only places
  - a city with a Hebrew local name and an English name
  - a city with an Arabic local name and an English name

  Pick these test cities anywhere: they're not my regions, so use the example config extended temporarily, and don't commit them. Confirm that RTL order and Arabic shaping are correct, that the English line appears only when it differs, and that nothing shows as missing-glyph boxes. Report what you saw.
- **Offline:** with networking disabled for the tileserver container, tiles still render, so there are no external font, sprite or style requests.
- **Rollback:** `./fetch.sh --rollback` switches to the previous archive.
- **df17-decoder:** `make demo` with `map.tileUrl` pointing at the local server shows the map. Take a screenshot with the example regions, never my real ones.
- **Performance:** report the uncached and cached render time per tile on the Mac, and the archive sizes.

## Milestones

1. **Style and server:** the style generation with the bilingual label patch, local fonts and sprites, the tileserver-gl config, `docker-compose.yaml` (tileserver + cache), `setup.sh`, tested on the Mac with a small example extract.
2. **Fetch pipeline:** `regions.yaml` and its validation, `fetch.sh` (resolve and pin the build, dry-run sizes, disk check, extract by zoom band, merge, verify, atomic swap, `--rollback`, cache clear), `test.sh`.
3. **Ubuntu deployment and docs:** a test on the Ubuntu host (amd64), the description document `deploy/tiles/README.md` (all sections above, with measured numbers), a short pointer from the main README and the df17-decoder config docs, `CLAUDE.md` notes.
