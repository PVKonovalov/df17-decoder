#!/usr/bin/env bash
# First-time setup: builds the pmtiles tool image, downloads fonts and sprites, generates the map style.
# Needs only Docker (with Compose), curl and tar. Safe to run again.
set -euo pipefail
cd "$(dirname "$0")"

ASSETS_COMMIT=028c18f713baecad011301ff7a69acc39bcc2ae7   # protomaps/basemaps-assets
BASEMAPS_VERSION=5.7.2                                     # @protomaps/basemaps (style generator)

command -v docker >/dev/null || { echo "Docker is not installed" >&2; exit 1; }
docker compose version >/dev/null || { echo "Docker Compose is not available" >&2; exit 1; }
[ -f .env ] || cp .env.example .env
mkdir -p data/builds assets

echo "1/3 building the pmtiles tool image"
docker compose --profile tools build pmtiles

if [ ! -f assets/.commit ] || [ "$(cat assets/.commit)" != "$ASSETS_COMMIT" ]; then
  echo "2/3 downloading fonts and sprites"
  tmp=$(mktemp -d)
  curl -fsSL "https://codeload.github.com/protomaps/basemaps-assets/tar.gz/$ASSETS_COMMIT" | tar -xz -C "$tmp"
  rm -rf assets/fonts assets/sprites
  mkdir -p assets/sprites
  cp -R "$tmp/basemaps-assets-$ASSETS_COMMIT/fonts" assets/fonts
  cp "$tmp/basemaps-assets-$ASSETS_COMMIT"/sprites/v4/light* assets/sprites/
  rm -rf "$tmp"
  echo "$ASSETS_COMMIT" > assets/.commit
else
  echo "2/3 fonts and sprites already downloaded"
fi

echo "3/3 generating the map style (local + English labels)"
docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -v "$PWD/style-build.mjs:/build/style-build.mjs:ro" -v "$PWD/assets:/out" \
  node:22-alpine sh -c "cd /tmp && npm init -y >/dev/null && \
    npm install --no-audit --no-fund --loglevel=error @protomaps/basemaps@$BASEMAPS_VERSION && \
    cp /build/style-build.mjs . && node style-build.mjs /out/light.json"

echo
echo "Setup done. Next: edit regions.conf, then run ./fetch.sh"
