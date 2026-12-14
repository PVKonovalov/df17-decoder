#!/usr/bin/env bash
# Pre-renders tiles into the nginx cache, for every layer in layers.json, so first views are fast.
#   ./warm.sh            world at all its zooms + every region up to its full data zoom
#   ./warm.sh 12         cap the region zooms at 12 (much faster)
# Environment:
#   BASE     the cache address (default http://127.0.0.1:${TILES_CACHE_PORT:-8082}, from .env)
#   PAR      parallel requests (default 4; lower it if the host is busy)
#   RETINA=1 also warm the double-resolution (@2x) tiles that Retina screens request
# Run it again after every ./fetch.sh: a new map build starts with an empty cache.
# Needs python3 and curl.
set -euo pipefail
cd "$(dirname "$0")"
[ -f .env ] && . ./.env
BASE=${BASE:-http://127.0.0.1:${TILES_CACHE_PORT:-8082}}
CAP=${1:-99}
PAR=${PAR:-4}
RETINA=${RETINA:-0}

case "$CAP" in ''|*[!0-9]*) echo "usage: $0 [max region zoom]" >&2; exit 2 ;; esac
command -v python3 >/dev/null || { echo "python3 is required" >&2; exit 1; }

LIST=$(mktemp)
trap 'rm -f "$LIST"' EXIT

python3 - "$BASE" "$CAP" "$RETINA" > "$LIST" <<'PY'
import json, math, sys, urllib.request

base, cap, retina = sys.argv[1], int(sys.argv[2]), sys.argv[3] == "1"
d = json.load(urllib.request.urlopen(base + "/layers.json"))
suffixes = ["", "@2x"] if retina else [""]

def row(lat, n):
    r = math.radians(max(min(lat, 85.0511), -85.0511))
    return int((1 - math.log(math.tan(r) + 1 / math.cos(r)) / math.pi) / 2 * n)

for l in d["layers"]:
    w, s, e, nb = l["bounds"]
    zmax = l["maxZoom"] if l["id"] == "world" else min(l["maxZoom"], cap)
    for z in range(l["minZoom"], zmax + 1):
        n = 2 ** z
        x0, x1 = int((w + 180) / 360 * n), min(int((e + 180) / 360 * n), n - 1)
        y0, y1 = row(nb, n), min(row(s, n), n - 1)
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                for r in suffixes:
                    url = l["url"].replace("{z}", str(z)).replace("{x}", str(x)).replace("{y}", str(y)).replace("{r}", r)
                    print(url if url.startswith("http") else base + "/" + url.lstrip("/"))
PY

total=$(wc -l < "$LIST" | tr -d ' ')
echo "warming $total tiles from $BASE, $PAR at a time"
start=$(date +%s)
xargs -P "$PAR" -n 1 curl -s -o /dev/null --max-time 120 -w '%{http_code}\n' < "$LIST" | sort | uniq -c \
  | awk '{ printf "  HTTP %s: %s tiles\n", $2, $1 }'
echo "done in $(( ($(date +%s) - start) / 60 )) min"
