#!/usr/bin/env bash
# Checks that the running tile server draws the world and every region.
set -euo pipefail

usage() {
  cat <<EOF
Usage: ${0##*/} [--help]

Requests a few tiles of every layer of the current map through the cache.
The server must be running (docker compose up -d). Exit code 0: all drawn.
EOF
}

case "${1:-}" in
  -h | --help) usage; exit 0 ;;
  "") ;;
  *) usage >&2; exit 2 ;;
esac

cd "$(dirname "$0")"
TILES_UID=$(id -u)
TILES_GID=$(id -g)
export TILES_UID TILES_GID

if [ -z "$(docker compose ps -q --status running cache 2>/dev/null)" ]; then
  echo "test: the server isn't running: docker compose up -d" >&2
  exit 1
fi
docker compose --profile fetch build -q fetch
docker compose --profile fetch run --rm -T --no-deps fetch node /app/test.mjs
