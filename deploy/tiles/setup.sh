#!/usr/bin/env bash
# First-time setup of the tile server.
set -euo pipefail

usage() {
  cat <<EOF
Usage: ${0##*/} [--help]

Checks Docker, creates data/, builds the map style, downloads fonts and sprites
and fetches the first map (fetch.sh, from regions.yaml). Safe to run again.
EOF
}

die() {
  echo "setup: $*" >&2
  exit 1
}

case "${1:-}" in
  -h | --help) usage; exit 0 ;;
  "") ;;
  *) usage >&2; exit 2 ;;
esac

cd "$(dirname "$0")"

command -v docker >/dev/null 2>&1 || die "docker is not installed"
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is not installed"
docker info >/dev/null 2>&1 || die "can't reach the Docker daemon (is it running, and may this user use it?)"

mkdir -p data
TILES_UID="$(id -u)" TILES_GID="$(id -g)" docker compose --profile style run --rm style

./fetch.sh
echo "setup: done; start the server with: docker compose up -d"
