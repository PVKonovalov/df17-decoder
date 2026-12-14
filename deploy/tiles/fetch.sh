#!/usr/bin/env bash
# Builds the map from regions.yaml and makes it current, or goes back to the previous one.
set -euo pipefail

usage() {
  cat <<EOF
Usage: ${0##*/} [--config FILE]
       ${0##*/} --rollback

Cuts the world and every region out of a Protomaps planet build into data/<build>/,
makes it the current map, restarts the server and clears the tile cache.

  --config FILE  regions file (default regions.yaml)
  --rollback     switch back to the previous map (run again to return)
EOF
}

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') fetch: $*"; }
die() {
  log "$*" >&2
  exit 1
}

config=regions.yaml
rollback=0
while [ $# -gt 0 ]; do
  case "$1" in
    -h | --help) usage; exit 0 ;;
    --config)
      [ $# -ge 2 ] || die "--config needs a file"
      case "$2" in /*) config=$2 ;; *) config=$PWD/$2 ;; esac
      shift
      ;;
    --rollback) rollback=1 ;;
    *) usage >&2; exit 2 ;;
  esac
  shift
done

cd "$(dirname "$0")"
TILES_UID=$(id -u)
TILES_GID=$(id -g)
export TILES_UID TILES_GID
start=$(date +%s)

tool() { docker compose --profile fetch run --rm -T --no-deps fetch "$@"; }
running() { [ -n "$(docker compose ps -q --status running "$1" 2>/dev/null)" ]; }

mkdir -p data
mkdir data/.lock 2>/dev/null || die "another fetch.sh is running (if not, remove $PWD/data/.lock)"
new=""
cleanup() {
  status=$?
  if [ $status -ne 0 ] && [ -n "$new" ]; then
    rm -rf "data/$new"
    log "failed; the current map is unchanged" >&2
  fi
  rm -rf data/.work
  rmdir data/.lock
}
trap cleanup EXIT
trap 'exit 130' INT TERM

docker compose --profile fetch build -q fetch || die "can't build the fetch image"
old=$(readlink data/current || true)

# activate makes a build current, restarts the server and empties the cache.
activate() {
  if [ -n "$old" ] && [ "$old" != "$1" ]; then tool node /app/link.mjs previous "$old"; fi
  tool node /app/link.mjs current "$1"
  new=""
  log "current map: $1"
  if ! running tileserver; then
    log "the server isn't running: start it with docker compose up -d"
    return
  fi
  docker compose restart tileserver >/dev/null 2>&1
  docker compose up -d --wait >/dev/null 2>&1 ||
    die "tileserver doesn't come up with $1: see docker compose logs tileserver, or ./fetch.sh --rollback"
  docker compose exec -T cache sh -c 'rm -rf /var/cache/nginx/tiles/*'
  log "server restarted, tile cache cleared"
}

if [ $rollback = 1 ]; then
  previous=$(readlink data/previous || true)
  if [ -z "$previous" ] || [ ! -f "data/$previous/layers.json" ]; then die "there is no previous map to go back to"; fi
  log "rolling back from $old to $previous"
  activate "$previous"
  log "done in $(($(date +%s) - start)) s"
  exit 0
fi

[ -f "$config" ] || die "$config not found: cp regions.example.yaml regions.yaml, then edit it"
[ -f style/light.json ] || die "the style is missing: run ./setup.sh first"

rm -rf data/.work
tool node /app/plan.mjs /data/.work <"$config"
build_date=$(cat data/.work/date)

log "Protomaps build $build_date; estimating sizes"
total=$(tool node /app/extract.mjs /data/.work estimate)
free=$(df -Pk data | awk 'NR == 2 { print $4 }')
need=$((total / 1024 * 12 / 10)) # KiB: the estimate plus 20%
[ "$free" -ge "$need" ] || die "not enough disk space: need $((need / 1024)) MiB, $((free / 1024)) MiB free"

new="$build_date-$(date -u +%Y%m%d%H%M%S)"
mv data/.work "data/$new"
log "extracting into data/$new"
tool node /app/extract.mjs "/data/$new" fetch
tool node /style/layers.mjs "/data/$new/plan.json" /style/light.json "/data/$new"
built=$new

activate "$built"

# Keep the current and previous builds only.
previous=$(readlink data/previous || true)
for dir in data/[0-9]*; do
  [ -d "$dir" ] || continue
  name=${dir#data/}
  if [ "$name" != "$built" ] && [ "$name" != "$previous" ]; then
    rm -rf "$dir"
    log "removed old map $name"
  fi
done

log "done: build $build_date, $(du -sh "data/$built" | awk '{ print $1 }'), $(($(date +%s) - start)) s"
