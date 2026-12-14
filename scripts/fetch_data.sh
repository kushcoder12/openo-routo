#!/usr/bin/env bash
# Download the raw data into raw/ (not committed to git).
#
# Timetables (GTFS): the official source is the Public Transportation Open Data Center (ODPT),
#   https://ckan.odpt.org/organization/kyoto_municipal_transportation  (needs a free developer key)
# If you have a key, set ODPT_KEY and the official files are used. Without a key, this script
# falls back to public mirrors of the same official feeds on GitHub.
#
# Places: OpenStreetMap via the Overpass API (queries in scripts/osm-query-*.overpass).
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p raw/gtfs raw/osm
TMP=$(mktemp -d)

if [[ -n "${ODPT_KEY:-}" ]]; then
  echo "Downloading official GTFS from ODPT…"
  for pair in "kyoto-city-bus:Kyoto_City_Bus_GTFS" "kyoto-subway:Kyoto_City_Subway_GTFS"; do
    dir=${pair%%:*}; file=${pair##*:}
    curl -fsSL "https://api.odpt.org/api/v4/files/odpt/KyotoMunicipalTransportation/${file}.zip?date=current&acl:consumerKey=${ODPT_KEY}" -o "$TMP/$file.zip"
    rm -rf "raw/gtfs/$dir" && mkdir -p "raw/gtfs/$dir" && unzip -q -o "$TMP/$file.zip" -d "raw/gtfs/$dir"
  done
  echo "(Kyoto Bus: add its official ODPT download here when available.)"
else
  echo "No ODPT_KEY: using public GitHub mirrors of the official feeds…"
  git clone -q --depth 1 --filter=blob:none --sparse https://github.com/smartfoloo/buslab.git "$TMP/buslab"
  (cd "$TMP/buslab" && git sparse-checkout set --no-cone '/data/gtfs/other/kyoto-city-bus/**' '/data/gtfs/other/kyoto-bus/**')
  git clone -q --depth 1 --filter=blob:none --sparse https://github.com/smartfoloo/shippe.git "$TMP/shippe"
  (cd "$TMP/shippe" && git sparse-checkout set --no-cone '/data/gtfs/KyotoCitySubway/**')
  rm -rf raw/gtfs/kyoto-city-bus raw/gtfs/kyoto-bus raw/gtfs/kyoto-subway
  cp -R "$TMP/buslab/data/gtfs/other/kyoto-city-bus" raw/gtfs/kyoto-city-bus
  cp -R "$TMP/buslab/data/gtfs/other/kyoto-bus" raw/gtfs/kyoto-bus
  cp -R "$TMP/shippe/data/gtfs/KyotoCitySubway" raw/gtfs/kyoto-subway
fi

echo "Downloading OpenStreetMap places…"
i=0
for q in scripts/osm-query-*.overpass; do
  i=$((i+1))
  for ep in https://overpass-api.de/api/interpreter https://maps.mail.ru/osm/tools/overpass/api/interpreter; do
    if curl -fsS -m 300 -A "openo-routo-data-build" --data-urlencode "data@$q" "$ep" -o "$TMP/pois.json" \
       && python3 -c "import json,sys; json.load(open(sys.argv[1]))" "$TMP/pois.json"; then
      mv "$TMP/pois.json" "raw/osm/pois-$i.json"; echo "  $q ok"; break
    fi
    echo "  $ep busy, trying next"; sleep 5
  done
done
for f in raw/gtfs/*/feed_info.txt; do echo "$f: $(tail -1 "$f")"; done
rm -rf "$TMP"
