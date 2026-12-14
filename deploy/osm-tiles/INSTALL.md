# Local OpenStreetMap tile server: step-by-step

A local map server for df17-decoder: the whole world as an overview (zoom 0–7), plus your regions in more detail (`regions.conf`). Labels show the local name with the English name on a second line. The map works offline, and the areas you look at never go to public map servers.

**How it works:**
- `fetch.sh` cuts the world and each region from a recent [Protomaps](https://docs.protomaps.com) planet build into small `.pmtiles` files.
- TileServer GL renders them into PNG tiles.
- nginx caches the tiles and serves `layers.json`, which tells the browser how to stack the world and the regions.

```
Protomaps build ──fetch.sh──▶ data/current/{world,region…}.pmtiles ──▶ TileServer GL ──▶ nginx (cache, :8091) ──▶ browser / df17-decoder
```

## Files

| File | Purpose |
| --- | --- |
| `docker-compose.yaml` | The tile server (`tileserver`), the cache and web front (`web`), and the `pmtiles` tool |
| `regions.conf` | Your map areas and the world zoom: **edit this** |
| `.env.example` | Copy to `.env`: listen address and port |
| `setup.sh` | One-time setup: tool image, fonts, map style |
| `fetch.sh` | Build or update the map; `--dry-run`, `--rollback` |
| `test.sh` | Quick check that tiles are served |
| `preview.html` | Map preview page at `http://<host>:8091/` |
| `nginx.conf`, `pmtiles.Dockerfile`, `style-build.mjs` | Used by the above; no need to edit |

## Requirements

- Docker with the Compose plugin (`docker compose version` works). Docker Desktop on the Mac.
- `curl` and `tar` (preinstalled on macOS and Ubuntu).
- **Disk:** the world at zoom 7 is about 180 MB. A region roughly doubles in size per extra zoom level, so a large region at zoom 12 can be several GB. `./fetch.sh --dry-run` shows the exact sizes before anything is downloaded.
- **RAM:** TileServer GL uses about 1 GB per layer while rendering (several GB in total with 2–3 regions). Make sure the host has a few GB free.

## 1. Test on the Mac

1. Copy the `osm-tiles` folder anywhere, for example `~/osm-tiles`, open a terminal there, and make the files readable by the containers and the scripts executable:
   ```bash
   chmod 755 . *.sh && chmod 644 *.md *.yaml *.conf *.html *.mjs *.Dockerfile .env.example .gitignore
   ```
2. If the agent's version in `deploy/tiles` is running, stop it first, because it uses the same port:
   ```bash
   docker compose -p df17-tiles down
   ```
3. Run the one-time setup (takes 1–2 minutes):
   ```bash
   ./setup.sh
   ```
   It ends with "Setup done".
4. Check your regions in `regions.conf`, then look at the download sizes **without downloading**:
   ```bash
   ./fetch.sh --dry-run
   ```
   If a region is too big, lower its `maxzoom` by 1 (that roughly halves it) and run the dry run again.
5. Build the map:
   ```bash
   ./fetch.sh
   ```
   It ends with "now serving build …" and the map size.
6. Start the server:
   ```bash
   docker compose up -d
   ```
7. Check it:
   ```bash
   ./test.sh
   ```
   You should see `ok` for layers.json, the world and every region, then "all checks passed".
8. Look at it: open **http://127.0.0.1:8091/** in a browser.
   - Zoom out: the whole world shows.
   - Zoom in on a region: detail continues up to that region's `maxzoom`, and keeps drawing beyond it with less detail.
   - Labels: the local name (Hebrew or Arabic), with the English name underneath.
   - Outside your regions, above zoom 7, the map is coarse. That's expected: it's the zoom-7 world data scaled up.

## 2. Install on the Ubuntu host

1. Copy the folder to the host, for example `/opt/osm-tiles`, `cd` there, and run the same `chmod` line as on the Mac.
2. Create the settings file and make the server reachable on your LAN:
   ```bash
   cp .env.example .env
   nano .env        # TILES_BIND=<the host's LAN IP>, keep TILES_PORT=8091 unless it's taken
   ```
3. Run the same steps as on the Mac:
   ```bash
   ./setup.sh
   ./fetch.sh --dry-run
   ./fetch.sh
   docker compose up -d
   ./test.sh
   ```
4. Allow the port on your LAN only, for example with ufw:
   ```bash
   sudo ufw allow from 192.168.0.0/16 to any port 8091 proto tcp
   ```
   Adjust the address range to your network. Don't expose the port to the internet.
5. The containers restart by themselves after a reboot (`restart: unless-stopped`).

## 3. Point df17-decoder at it

In df17-decoder's `config/config.yaml`, replace `<tile-host>` with the host's LAN IP or name:

```yaml
map:
  # The world plus your regions, stacked (needs a df17-decoder version with map.tileLayersUrl)
  tileLayersUrl: http://<tile-host>:8091/layers.json
  # Fallback while layers.json can't be loaded: the local world map, never public OSM
  tileUrl: http://<tile-host>:8091/styles/world/{z}/{x}/{y}.png
  attribution: '&copy; OpenStreetMap contributors &middot; Protomaps'
  maxZoom: 16
  darkFilter: true
```

Restart df17-decoder. The map now loads only from your server.

Without `tileLayersUrl` support, df17-decoder can only show one layer. In that case, set `tileUrl` to one region's style, for example `…/styles/israel/{z}/{x}/{y}.png`: that region in detail, and the rest of the world only at that region's zoom 0–7 data.

## 4. Updating the map

Run `./fetch.sh` again whenever you want newer map data; monthly is plenty. It downloads a fresh build, switches the server to it, keeps the previous build, and deletes older ones. df17-decoder picks up the new build within 5 minutes, without a page reload.

Monthly from cron (`crontab -e`):

```
0 4 1 * * cd /opt/osm-tiles && ./fetch.sh >> fetch.log 2>&1
```

To undo the last update:

```bash
./fetch.sh --rollback
```

To change regions, edit `regions.conf`, then run `./fetch.sh --dry-run` and `./fetch.sh`.

## 5. Everyday commands

| Task | Command |
| --- | --- |
| Start / stop | `docker compose up -d` / `docker compose down` |
| Status | `docker compose ps` |
| Logs | `docker compose logs -f tileserver` |
| Check | `./test.sh` |
| Size of the map | `du -sh data/builds/*` |

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `port is already allocated` | Another service uses 8091 (for example the agent's `deploy/tiles` stack) | Stop it (`docker compose -p df17-tiles down`), or set another `TILES_PORT` in `.env` |
| Preview page shows "403 Forbidden" | Files are readable only by you, not by nginx in its container | Run the `chmod` line from step 1, then `docker compose restart web` |
| `tileserver` restarts over and over | No map built yet: `data/current` is missing | Run `./fetch.sh`, then `docker compose up -d` |
| `test.sh`: layers.json not reachable | Server not running, or `TILES_BIND`/`TILES_PORT` differ | `docker compose ps`; check `.env` |
| "no Protomaps build found" | Builds are kept about a week; network or DNS problem | Check internet access; or set `BUILD=YYYYMMDD ./fetch.sh` with a date from [maps.protomaps.com/builds](https://maps.protomaps.com/builds) |
| "only N GB free" | Not enough disk | Free space, lower region `maxzoom`, or lower `MIN_FREE_GB` |
| Blank or grey squares when zoomed in outside regions | Expected above the world zoom: only coarse data there | Raise `WORLD_MAXZOOM` to 8 (about twice the world size) and run `./fetch.sh` |
| Labels as empty boxes | Fonts missing | Run `./setup.sh` again |
| The host gets slow or runs out of memory | TileServer GL renderers use several GB | Give the VM more RAM; tiles are cached, so heavy rendering is mostly on first view |

## Notes

- `regions.conf`, `.env`, `data/` and `assets/` are in `.gitignore`: your regions reveal where you are, and the map data is large.
- Map data © OpenStreetMap contributors (ODbL), basemap by Protomaps. Keep the attribution visible on the map.
- The preview page loads Leaflet from unpkg.com, so it needs internet. The tile server itself works offline, and so does df17-decoder's map.
