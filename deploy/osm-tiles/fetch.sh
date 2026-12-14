#!/usr/bin/env bash
# Builds the map from regions.conf: the world overview plus one archive per region, cut from a recent
# Protomaps planet build. Switches the server to the new build and keeps the previous one for rollback.
#   ./fetch.sh               build and switch
#   ./fetch.sh --dry-run     only print the download sizes
#   ./fetch.sh --rollback    switch back to the previous build
#   BUILD=20261214 ./fetch.sh   use a specific Protomaps build (they are kept for about a week)
set -euo pipefail
cd "$(dirname "$0")"
. ./regions.conf

die() { echo "error: $*" >&2; exit 1; }
pmtiles() { docker compose --profile tools run --rm -T --user "$(id -u):$(id -g)" pmtiles "$@"; }
restart() { docker compose restart tileserver >/dev/null 2>&1 || true; }

# ---- rollback ----
if [ "${1:-}" = "--rollback" ]; then
  cur=$(readlink data/current 2>/dev/null || true)
  prev=$(ls -1 data/builds | sort -r | while read -r b; do [ "builds/$b" != "$cur" ] && echo "$b" && break; done)
  [ -n "$prev" ] || die "no previous build to roll back to"
  ln -sfn "builds/$prev" data/current
  restart
  echo "switched from ${cur#builds/} to $prev"
  exit 0
fi
DRY=""; [ "${1:-}" = "--dry-run" ] && DRY="--dry-run"

# ---- validate regions.conf ----
[[ "$WORLD_MAXZOOM" =~ ^[0-9]+$ ]] && [ "$WORLD_MAXZOOM" -le 15 ] || die "WORLD_MAXZOOM must be 0..15"
ids=" "; count=0
while read -r id bbox z; do
  [ -z "${id:-}" ] && continue
  [[ "$id" =~ ^[a-z0-9-]+$ ]] || die "region id '$id': use lowercase letters, digits and dashes"
  [ "$id" != "world" ] || die "region id 'world' is reserved"
  case "$ids" in *" $id "*) die "region id '$id' is used twice";; esac
  ids="$ids$id "
  [[ "${z:-}" =~ ^[0-9]+$ ]] && [ "$z" -gt "$WORLD_MAXZOOM" ] && [ "$z" -le 15 ] \
    || die "region '$id': maxzoom must be $((WORLD_MAXZOOM + 1))..15"
  echo "$bbox" | awk -F, 'NF==4 && $1>=-180 && $3<=180 && $2>=-90 && $4<=90 && $1<$3 && $2<$4 {ok=1} END {exit !ok}' \
    || die "region '$id': bbox must be minLon,minLat,maxLon,maxLat"
  count=$((count + 1))
done <<< "$REGIONS"
[ "$count" -le 15 ] || die "at most 15 regions"

# ---- pick a Protomaps build ----
day() { date -u -v-"$1"d +%Y%m%d 2>/dev/null || date -u -d "$1 days ago" +%Y%m%d; }
if [ -z "${BUILD:-}" ]; then
  for n in 0 1 2 3 4 5 6; do
    d=$(day "$n")
    if curl -fsIo /dev/null "https://build.protomaps.com/$d.pmtiles"; then BUILD=$d; break; fi
  done
fi
[ -n "${BUILD:-}" ] || die "no Protomaps build found for the last 7 days"
SRC="https://build.protomaps.com/$BUILD.pmtiles"
echo "Protomaps build: $BUILD"

# ---- disk check ----
free_gb=$(df -Pk data | awk 'NR==2 {print int($4 / 1048576)}')
[ -n "$DRY" ] || [ "$free_gb" -ge "${MIN_FREE_GB:-10}" ] || die "only ${free_gb} GB free, need ${MIN_FREE_GB:-10} GB (MIN_FREE_GB in regions.conf)"

# ---- extract ----
VER="$BUILD-$(date -u +%Y%m%d%H%M%S)"
OUT="data/builds/$VER"
[ -n "$DRY" ] || mkdir -p "$OUT/styles"
echo "== world (zoom 0-$WORLD_MAXZOOM)"
pmtiles extract "$SRC" "/data/builds/$VER/world.pmtiles" --maxzoom="$WORLD_MAXZOOM" --download-threads=4 $DRY
while read -r id bbox z; do
  [ -z "${id:-}" ] && continue
  echo "== $id (zoom 0-$z, bbox $bbox)"
  pmtiles extract "$SRC" "/data/builds/$VER/$id.pmtiles" --bbox="$bbox" --maxzoom="$z" --download-threads=4 $DRY
done <<< "$REGIONS"
if [ -n "$DRY" ]; then echo "dry run: nothing downloaded"; exit 0; fi

# ---- server config, styles and layers.json ----
attr="© OpenStreetMap contributors · Protomaps"
styles=""; data=""; layers=""
add() { # id minzoom maxzoom bounds
  sed "s|pmtiles://{SOURCE}|pmtiles://{$1}|" assets/light.json > "$OUT/styles/$1.json"
  styles="$styles${styles:+,}\"$1\":{\"style\":\"$1.json\",\"tilejson\":{\"attribution\":\"$attr\"}}"
  data="$data${data:+,}\"$1\":{\"pmtiles\":\"$1.pmtiles\",\"sparse\":false}"
  layers="$layers${layers:+,}{\"id\":\"$1\",\"url\":\"styles/$1/{z}/{x}/{y}.png?v=$VER\",\"minZoom\":$2,\"maxZoom\":$3,\"bounds\":[$4]}"
}
add world 0 "$WORLD_MAXZOOM" "-180,-85.051129,180,85.051129"
while read -r id bbox z; do
  [ -z "${id:-}" ] && continue
  add "$id" "$((WORLD_MAXZOOM + 1))" "$z" "$bbox"
done <<< "$REGIONS"
cat > "$OUT/config.json" <<JSON
{"options":{"paths":{"root":"/tiles","styles":"data/current/styles","fonts":"assets/fonts","sprites":"assets/sprites","pmtiles":"data/current"},
 "maxScaleFactor":2,"tileMargin":128},
 "styles":{$styles},
 "data":{$data}}
JSON
echo "{\"version\":\"$VER\",\"layers\":[$layers]}" > "$OUT/layers.json"

# ---- switch, keep the previous build, delete older ones ----
ln -sfn "builds/$VER" data/current
ls -1 data/builds | sort -r | tail -n +3 | while read -r old; do rm -rf "data/builds/$old"; done
restart
echo
du -sh "$OUT" | awk '{print "map size: " $1}'
echo "now serving build $VER (previous build kept for ./fetch.sh --rollback)"
