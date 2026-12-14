#!/usr/bin/env bash
# Checks that the server answers: layers.json, one world tile and one tile at the centre of each region.
set -euo pipefail
cd "$(dirname "$0")"
. ./regions.conf
[ -f .env ] && . ./.env
BASE="http://${TILES_BIND:-127.0.0.1}:${TILES_PORT:-8091}"
ver=$(curl -fs "$BASE/layers.json" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p') || true
[ -n "$ver" ] || { echo "FAIL  $BASE/layers.json is not reachable (is 'docker compose up -d' running?)"; exit 1; }
echo "ok    layers.json (build $ver)"

fail=0
tile() { # name style zoom lon lat
  read -r x y < <(awk -v z="$3" -v lon="$4" -v lat="$5" 'BEGIN { n = 2^z; r = lat * 3.14159265358979 / 180;
    printf "%d %d\n", (lon + 180) / 360 * n, (1 - log(sin(r)/cos(r) + 1/cos(r)) / 3.14159265358979) / 2 * n }')
  url="$BASE/styles/$2/$3/$x/$y.png?v=$ver"
  res=$(curl -s -o /tmp/osm-tiles-test.png -w "%{http_code} %{content_type} %{size_download}" "$url")
  set -- "$1" $res
  if [ "$2" = "200" ] && [ "$3" = "image/png" ] && [ "$4" -gt 1000 ]; then
    echo "ok    $1  ($url, $4 bytes)"
  else
    echo "FAIL  $1  ($url: $res)"; fail=1
  fi
}
tile "world z3" world 3 10 30
while read -r id bbox z; do
  [ -z "${id:-}" ] && continue
  IFS=, read -r w s e n <<< "$bbox"
  lon=$(awk -v a="$w" -v b="$e" 'BEGIN{print (a+b)/2}'); lat=$(awk -v a="$s" -v b="$n" 'BEGIN{print (a+b)/2}')
  tile "$id z$z" "$id" "$z" "$lon" "$lat"
done <<< "$REGIONS"
[ "$fail" = 0 ] && echo "all checks passed" || { echo "some checks failed"; exit 1; }
