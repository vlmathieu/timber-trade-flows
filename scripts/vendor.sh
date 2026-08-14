#!/bin/sh
# Vendor the pinned libraries into vendor/ so index.html runs with no wifi.
# index.html tries vendor/ first and falls back to the CDN, so running this
# script is the only step needed — no code change.
#
#   sh scripts/vendor.sh          (from the repository root)
#
# vendor/ is committed, so this only needs re-running after bumping a version
# above — keep the pins here and the CDN block in index.html in step.
#
# NOTE: the CARTO basemap *tiles* still come from the network. For a fully
# offline lecture also set  map.basemap: 'plain'  in js/config.js (or add
# ?basemap=plain to the URL): flows on a flat dark background, zero requests.
set -e
cd "$(dirname "$0")/.."
mkdir -p vendor
curl -fL -o vendor/deck.min.js     https://unpkg.com/deck.gl@9.0.35/dist.min.js
curl -fL -o vendor/maplibre-gl.js  https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js
curl -fL -o vendor/maplibre-gl.css https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css
ls -lh vendor
echo "vendored — index.html will now use these instead of the CDN."
