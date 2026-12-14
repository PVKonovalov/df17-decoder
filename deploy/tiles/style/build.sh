#!/bin/sh
# Runs inside the "style" compose service: downloads the fonts and sprites once, then writes light.json.
set -eu
cd /style

if [ ! -f fonts/.commit ] || [ "$(cat fonts/.commit)" != "$ASSETS_COMMIT" ]; then
  echo "downloading fonts and sprites (basemaps-assets $ASSETS_COMMIT)"
  wget -q -O /tmp/assets.tar.gz "https://codeload.github.com/protomaps/basemaps-assets/tar.gz/$ASSETS_COMMIT"
  tar -xzf /tmp/assets.tar.gz -C /tmp
  src="/tmp/basemaps-assets-$ASSETS_COMMIT"
  rm -rf fonts sprites
  mkdir -p sprites
  cp -R "$src/fonts" fonts
  cp "$src"/sprites/v4/light* sprites/
  echo "$ASSETS_COMMIT" > fonts/.commit
fi

mkdir -p /tmp/build
cp package.json package-lock.json build.mjs /tmp/build/
(cd /tmp/build && npm ci --no-audit --no-fund --loglevel=error)
node /tmp/build/build.mjs /tmp/build/light.json
mv /tmp/build/light.json light.json
