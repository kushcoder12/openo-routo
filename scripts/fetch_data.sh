#!/usr/bin/env bash
# Download the raw data into raw/ (not committed to git).
#
#   ODPT_KEY=... scripts/fetch_data.sh          official ODPT downloads (required for releases and CI)
#   scripts/fetch_data.sh --allow-mirror        LOCAL DEV ONLY: public GitHub mirrors of the feeds
#
# Timetables (GTFS): Public Transportation Open Data Center (ODPT), https://ckan.odpt.org/
#   Kyoto City Bus + Subway: organization/kyoto_municipal_transportation
#   Kyoto Bus:               dataset/kyoto_bus_all_lines
#   Licence: Public Transportation Open Data Basic License (https://developer.odpt.org/terms).
#   Downloads need a free ODPT developer key (ODPT_KEY). The newest file's date is read from the
#   public CKAN page of each dataset; the key is only sent to api.odpt.org and is never printed.
# Places: OpenStreetMap via the Overpass API (queries in scripts/osm-query-*.overpass).
#
# Writes raw/SOURCE.json ({feed: "odpt" | "mirror:<repo>"}); build_data.py copies it into the data
# and scripts/check_data.mjs refuses mirror data for releases.
set -euo pipefail
cd "$(dirname "$0")/.."

ALLOW_MIRROR=0
SKIP_OSM=0
for a in "$@"; do
  case "$a" in
    --allow-mirror) ALLOW_MIRROR=1 ;;
    --skip-osm) SKIP_OSM=1 ;;
    *) echo "unknown option: $a" >&2; exit 2 ;;
  esac
done
if [[ "$ALLOW_MIRROR" == 1 && "${CI:-}" == "true" ]]; then
  echo "refusing --allow-mirror in CI: releases must use the official ODPT downloads" >&2
  exit 1
fi

mkdir -p raw/gtfs raw/osm
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# Newest file date of an ODPT dataset, from its public CKAN page (no key needed).
latest_date() {
  local dataset=$1 res
  res=$(curl -fsSL -m 60 "https://ckan.odpt.org/dataset/$dataset" | grep -oE "/dataset/$dataset/resource/[a-f0-9-]+" | head -1)
  [[ -n "$res" ]] || { echo "no resource on $dataset" >&2; return 1; }
  curl -fsSL -m 60 "https://ckan.odpt.org$res" | grep -oE 'date=[0-9]{8}' | head -1 | cut -d= -f2
}

# download <dir> <ckan dataset> <api path>
download() {
  local dir=$1 dataset=$2 path=$3 date
  date=$(latest_date "$dataset")
  [[ "$date" =~ ^[0-9]{8}$ ]] || { echo "could not find the latest date of $dataset" >&2; exit 1; }
  echo "  $dir: $path (date=$date)"
  # -K - reads the URL from stdin so the key never appears in the process list or logs
  printf 'url = "https://api.odpt.org/api/v4/files/odpt/%s?date=%s&acl:consumerKey=%s"\n' "$path" "$date" "$ODPT_KEY" \
    | curl -fsS -m 300 -K - -o "$TMP/$dir.zip"
  unzip -tq "$TMP/$dir.zip" >/dev/null
  rm -rf "raw/gtfs/$dir" && mkdir -p "raw/gtfs/$dir" && unzip -q -o "$TMP/$dir.zip" -d "raw/gtfs/$dir"
  [[ -f "raw/gtfs/$dir/stop_times.txt" ]] || { echo "$dir: not a GTFS feed" >&2; exit 1; }
}

if [[ -n "${ODPT_KEY:-}" ]]; then
  echo "Downloading official GTFS from ODPT…"
  download kyoto-subway   kyoto_municipal_transportation_kyoto_city_subway_gtfs KyotoMunicipalTransportation/Kyoto_City_Subway_GTFS.zip
  download kyoto-city-bus kyoto_municipal_transportation_kyoto_city_bus_gtfs    KyotoMunicipalTransportation/Kyoto_City_Bus_GTFS.zip
  download kyoto-bus      kyoto_bus_all_lines                                   KyotoBus/AllLines.zip
  echo '{"subway": "odpt", "citybus": "odpt", "kyotobus": "odpt"}' > raw/SOURCE.json
elif [[ "$ALLOW_MIRROR" == 1 ]]; then
  echo "No ODPT_KEY: --allow-mirror given, using public GitHub mirrors (LOCAL DEV ONLY, not for releases)…"
  git clone -q --depth 1 --filter=blob:none --sparse https://github.com/smartfoloo/buslab.git "$TMP/buslab"
  (cd "$TMP/buslab" && git sparse-checkout set --no-cone '/data/gtfs/other/kyoto-city-bus/**' '/data/gtfs/other/kyoto-bus/**')
  git clone -q --depth 1 --filter=blob:none --sparse https://github.com/smartfoloo/shippe.git "$TMP/shippe"
  (cd "$TMP/shippe" && git sparse-checkout set --no-cone '/data/gtfs/KyotoCitySubway/**')
  rm -rf raw/gtfs/kyoto-city-bus raw/gtfs/kyoto-bus raw/gtfs/kyoto-subway
  cp -R "$TMP/buslab/data/gtfs/other/kyoto-city-bus" raw/gtfs/kyoto-city-bus
  cp -R "$TMP/buslab/data/gtfs/other/kyoto-bus" raw/gtfs/kyoto-bus
  cp -R "$TMP/shippe/data/gtfs/KyotoCitySubway" raw/gtfs/kyoto-subway
  echo '{"subway": "mirror:github.com/smartfoloo/shippe", "citybus": "mirror:github.com/smartfoloo/buslab", "kyotobus": "mirror:github.com/smartfoloo/buslab"}' > raw/SOURCE.json
else
  echo "ODPT_KEY is not set. Get a free key at https://developer.odpt.org/ and run:" >&2
  echo "  ODPT_KEY=... scripts/fetch_data.sh" >&2
  echo "(For local development only: scripts/fetch_data.sh --allow-mirror)" >&2
  exit 1
fi

if [[ "$SKIP_OSM" == 0 ]]; then
  echo "Downloading OpenStreetMap places…"
  i=0
  for q in scripts/osm-query-*.overpass; do
    i=$((i+1))
    ok=0
    for ep in https://overpass-api.de/api/interpreter https://maps.mail.ru/osm/tools/overpass/api/interpreter; do
      if curl -fsS -m 300 -A "openo-routo-data-build" --data-urlencode "data@$q" "$ep" -o "$TMP/pois.json" \
         && python3 -c "import json,sys; json.load(open(sys.argv[1]))" "$TMP/pois.json"; then
        mv "$TMP/pois.json" "raw/osm/pois-$i.json"; echo "  $q ok"; ok=1; break
      fi
      echo "  $ep busy, trying next"; sleep 5
    done
    [[ "$ok" == 1 ]] || { echo "Overpass failed for $q" >&2; exit 1; }
  done
fi
for f in raw/gtfs/*/feed_info.txt; do echo "$f: $(tail -1 "$f")"; done
