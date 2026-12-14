#!/usr/bin/env python3
"""
Build the compact data files the web app uses.

  raw/gtfs/<feed>/*.txt   (GTFS timetables, see scripts/fetch_data.sh)
  raw/osm/pois-*.json     (OpenStreetMap places, Overpass JSON)
      |
      v
  site/data/transit.json  (stops, routes, timetables, calendars, subway exits)
  site/data/places.json   (search index: stations, exits, bus stops, sights...)

Pure Python 3.9 standard library. Run:  python3 scripts/build_data.py
"""
import csv
import datetime as dt
import json
import math
import os
import re
import sys
import unicodedata
from collections import defaultdict, OrderedDict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "raw")
OUT = os.path.join(ROOT, "site", "data")
TODAY = dt.date.today()

FEEDS = [
    # key, folder, display name (en), display name (ja), mode
    ("subway", "kyoto-subway", "Kyoto Municipal Subway", "京都市営地下鉄", "subway"),
    ("citybus", "kyoto-city-bus", "Kyoto City Bus", "京都市バス", "bus"),
    ("kyotobus", "kyoto-bus", "Kyoto Bus", "京都バス", "bus"),
]

SUBWAY_LINES = {
    "KAR": ("Karasuma Line", "烏丸線"),
    "TOZ": ("Tozai Line", "東西線"),
}

# south, north, west, east — must match BBOX in site/js/fragment.js (checked by check_data.mjs)
BBOX = (34.86, 35.30, 135.58, 135.90)

WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]


# ----------------------------------------------------------------- helpers
def read_csv(path):
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def nfkc(s):
    return unicodedata.normalize("NFKC", s or "").strip()


def to_min(t):
    h, m, s = (int(x) for x in t.split(":"))
    return h * 60 + m + (1 if s >= 30 else 0)


def hav(lat1, lon1, lat2, lon2):
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def r5(x):
    return round(float(x), 5)


# ---------------------------------------------------- kana -> romaji (Hepburn)
_K = {}
for row in [
    "あa いi うu えe おo かka きki くku けke こko さsa しshi すsu せse そso",
    "たta ちchi つtsu てte とto なna にni ぬnu ねne のno はha ひhi ふfu へhe ほho",
    "まma みmi むmu めme もmo やya ゆyu よyo らra りri るru れre ろro わwa ゐi ゑe をo んn",
    "がga ぎgi ぐgu げge ごgo ざza じji ずzu ぜze ぞzo だda ぢji づzu でde どdo",
    "ばba びbi ぶbu べbe ぼbo ぱpa ぴpi ぷpu ぺpe ぽpo ぁa ぃi ぅu ぇe ぉo ゔvu",
]:
    for tok in row.split():
        _K[tok[0]] = tok[1:]
_SMALL_Y = {"ゃ": "a", "ゅ": "u", "ょ": "o"}


def kana_to_romaji(s):
    if not s:
        return ""
    h = "".join(chr(ord(c) - 0x60) if "ァ" <= c <= "ヶ" else c for c in s)
    out, i, dbl = [], 0, False
    while i < len(h):
        c = h[i]
        nxt = h[i + 1] if i + 1 < len(h) else ""
        if c == "っ":
            dbl = True
            i += 1
            continue
        if c == "ー":
            i += 1
            continue
        if c in _K:
            base = _K[c]
            if nxt in _SMALL_Y and base.endswith("i") and len(base) > 1:
                stem = base[:-1]
                base = stem + _SMALL_Y[nxt] if stem in ("sh", "ch", "j") else stem + "y" + _SMALL_Y[nxt]
                i += 1
            if dbl and base:
                base = ("t" + base) if base.startswith("ch") else (base[0] + base)
            dbl = False
            out.append(base)
        elif c in " ・　":
            out.append(" ")
        elif c.isascii():
            out.append(c)
        i += 1
    return re.sub(r"\s+", " ", "".join(out)).strip()


# ------------------------------------------------------------ translations
class Tr:
    """GTFS translations.txt, both the record_id and the field_value styles."""

    def __init__(self, rows):
        self.by_id, self.by_val = {}, {}
        for r in rows:
            k = (r["table_name"], r["field_name"], r["language"])
            if r.get("record_id"):
                self.by_id[k + (r["record_id"],)] = r["translation"]
            if r.get("field_value"):
                self.by_val[k + (r["field_value"],)] = r["translation"]

    def get(self, table, field, lang, rid=None, value=None):
        if rid is not None and (table, field, lang, rid) in self.by_id:
            return self.by_id[(table, field, lang, rid)]
        if value is not None and (table, field, lang, value) in self.by_val:
            return self.by_val[(table, field, lang, value)]
        return None


# ------------------------------------------------------------------ build
def ymd(d):
    return int(d.strftime("%Y%m%d"))


def parse_ymd(s):
    s = str(s)
    return dt.date(int(s[:4]), int(s[4:6]), int(s[6:8]))


def build():
    feeds_out, services_out, routes_out, stops_out = [], [], [], []
    patterns_out, stations_out = [], []
    stop_index = {}            # (feedIdx, stop_id) -> idx
    ja2en = {}                 # stop name ja -> en (for headsign translation)
    warnings = []

    all_feed_data = []
    for fi, (key, folder, name_en, name_ja, mode) in enumerate(FEEDS):
        d = os.path.join(RAW, "gtfs", folder)
        if not os.path.isdir(d):
            sys.exit("missing feed folder: " + d + "  (run scripts/fetch_data.sh)")
        data = {n: read_csv(os.path.join(d, n + ".txt")) for n in (
            "feed_info", "calendar", "calendar_dates", "routes", "trips", "stops", "transfers",
            "fare_attributes", "fare_rules")}
        data["tr"] = Tr(read_csv(os.path.join(d, "translations.txt")))
        all_feed_data.append(data)

    # ---- feeds + services
    svc_index = {}
    for fi, (key, folder, name_en, name_ja, mode) in enumerate(FEEDS):
        data = all_feed_data[fi]
        info = data["feed_info"][0] if data["feed_info"] else {}
        cal = data["calendar"]
        starts = [int(c["start_date"]) for c in cal] or [int(info.get("feed_start_date", 0) or 0)]
        ends = [int(c["end_date"]) for c in cal] or [int(info.get("feed_end_date", 0) or 0)]
        start, end = min(starts), max(ends)
        exc_dates = set(int(x["date"]) for x in data["calendar_dates"])
        stale = parse_ymd(end) < TODAY
        # Reference dates per weekday: used when the requested date is outside
        # the feed's validity (e.g. an expired timetable).
        ref = {}
        day = parse_ymd(end)
        for _ in range(60):
            if ymd(day) >= start and ymd(day) not in exc_dates and day.weekday() not in ref:
                ref[day.weekday()] = ymd(day)
            if len(ref) == 7:
                break
            day -= dt.timedelta(days=1)
        feeds_out.append({
            "key": key, "en": name_en, "ja": name_ja, "mode": mode,
            "version": info.get("feed_version", ""), "start": start, "end": end,
            "stale": stale, "ref": {str(k): v for k, v in ref.items()},
        })
        adds, rems = defaultdict(list), defaultdict(list)
        for x in data["calendar_dates"]:
            (adds if x["exception_type"] == "1" else rems)[x["service_id"]].append(int(x["date"]))
        sids = [c["service_id"] for c in cal] + [s for s in adds if s not in set(c["service_id"] for c in cal)]
        calmap = {c["service_id"]: c for c in cal}
        for sid in sids:
            c = calmap.get(sid)
            mask = "".join(c[w] for w in WEEKDAYS) if c else "0000000"
            svc_index[(fi, sid)] = len(services_out)
            services_out.append([fi, mask, int(c["start_date"]) if c else start,
                                 int(c["end_date"]) if c else end,
                                 sorted(adds.get(sid, [])), sorted(rems.get(sid, []))])

    # ---- stops (only those used by stop_times are routable; subway exits kept separately)
    station_index = {}
    for fi, (key, folder, name_en, name_ja, mode) in enumerate(FEEDS):
        data, tr = all_feed_data[fi], all_feed_data[fi]["tr"]
        for s in data["stops"]:
            nm = s["stop_name"]
            en = tr.get("stops", "stop_name", "en", s["stop_id"], nm)
            if en:
                ja2en.setdefault(nm, en)
        if mode == "subway":
            parents = {s["stop_id"]: s for s in data["stops"] if s["location_type"] == "1"}
            for sid, s in parents.items():
                en = tr.get("stops", "stop_name", "en", sid, s["stop_name"]) or s["stop_name"]
                rom = tr.get("stops", "stop_name", "ja-Latn", sid, s["stop_name"]) or ""
                kana = tr.get("stops", "stop_name", "ja-Hrkt", sid, s["stop_name"]) or ""
                station_index[(fi, sid)] = len(stations_out)
                stations_out.append({
                    "id": sid, "code": s["stop_code"], "ja": s["stop_name"], "en": en,
                    "rom": rom, "kana": kana, "lat": r5(s["stop_lat"]), "lon": r5(s["stop_lon"]),
                    "lines": [], "platforms": [], "exits": [],
                })
            for s in data["stops"]:
                if s["location_type"] == "2" and (fi, s["parent_station"]) in station_index:
                    st = stations_out[station_index[(fi, s["parent_station"])]]
                    st["exits"].append([
                        s["platform_code"] or s["stop_name"],
                        s["stop_desc"],
                        tr.get("stops", "stop_desc", "en", s["stop_id"], s["stop_desc"]) or "",
                        r5(s["stop_lat"]), r5(s["stop_lon"]),
                    ])
            for st in stations_out:
                st["exits"].sort(key=lambda e: [int(x) if x.isdigit() else x for x in re.split(r"(\d+)", e[0])])

    stop_times_by_feed = []
    for fi, (key, folder, name_en, name_ja, mode) in enumerate(FEEDS):
        path = os.path.join(RAW, "gtfs", folder, "stop_times.txt")
        by_trip = defaultdict(list)
        with open(path, encoding="utf-8-sig", newline="") as f:
            for r in csv.DictReader(f):
                by_trip[r["trip_id"]].append((
                    int(r["stop_sequence"]), r["stop_id"],
                    to_min(r["arrival_time"] or r["departure_time"]),
                    to_min(r["departure_time"] or r["arrival_time"]),
                    r.get("pickup_type") or "0", r.get("drop_off_type") or "0",
                    r.get("stop_headsign") or "",
                ))
        stop_times_by_feed.append(by_trip)
        used = set(x[1] for v in by_trip.values() for x in v)
        data, tr = all_feed_data[fi], all_feed_data[fi]["tr"]
        smap = {s["stop_id"]: s for s in data["stops"]}
        for sid in sorted(used):
            s = smap.get(sid)
            if not s:
                warnings.append("stop %s missing in %s" % (sid, key))
                continue
            nm = s["stop_name"]
            st_idx = -1
            code = nfkc(s.get("platform_code", ""))
            if mode == "subway":
                st_idx = station_index.get((fi, s["parent_station"]), -1)
                if st_idx >= 0:
                    nm = stations_out[st_idx]["ja"]
            elif not code:
                # Kyoto Bus has no pole letters; keep stop_desc if it says something
                code = ""
            en = (stations_out[st_idx]["en"] if st_idx >= 0 else None) or \
                tr.get("stops", "stop_name", "en", sid, s["stop_name"]) or ja2en.get(nm) or ""
            stop_index[(fi, sid)] = len(stops_out)
            if st_idx >= 0:
                stations_out[st_idx]["platforms"].append(len(stops_out))
            stops_out.append([fi, nm, en, r5(s["stop_lat"]), r5(s["stop_lon"]), code, st_idx, -1])

    # ---- bus stop groups (same name, nearby) for search & guide pages
    groups_out = []
    gkey = defaultdict(list)
    for i, s in enumerate(stops_out):
        if s[6] >= 0:
            continue
        gkey[s[1]].append(i)
    for nm in sorted(gkey):
        members = gkey[nm]
        clusters = []
        for i in members:
            s = stops_out[i]
            for c in clusters:
                c0 = stops_out[c[0]]
                if hav(s[3], s[4], c0[3], c0[4]) < 700:
                    c.append(i)
                    break
            else:
                clusters.append([i])
        for ci, c in enumerate(clusters):
            lat = sum(stops_out[i][3] for i in c) / len(c)
            lon = sum(stops_out[i][4] for i in c) / len(c)
            en = next((stops_out[i][2] for i in c if stops_out[i][2]), "")
            g = {"ja": nm, "en": en, "lat": r5(lat), "lon": r5(lon), "stops": c}
            if len(clusters) > 1:
                g["note"] = "%d of %d" % (ci + 1, len(clusters))
            for i in c:
                stops_out[i][7] = len(groups_out)
            groups_out.append(g)

    # ---- routes
    route_index = {}
    for fi, (key, folder, name_en, name_ja, mode) in enumerate(FEEDS):
        data, tr = all_feed_data[fi], all_feed_data[fi]["tr"]
        for r in data["routes"]:
            rid = r["route_id"]
            sn = nfkc(r["route_short_name"])
            ln = nfkc(r["route_long_name"])
            if mode == "subway":
                en, ja = SUBWAY_LINES.get(rid, (ln, ln))
                short, long_ja, long_en = ja, ja, en
            elif key == "citybus":
                short = sn.replace("市バス", "").strip() or sn
                long_ja = ln
                long_en = "City Bus " + short
            else:
                short = sn
                long_ja = ln
                long_en = nfkc(tr.get("routes", "route_long_name", "en", rid, r["route_long_name"]) or "")
            route_index[(fi, rid)] = len(routes_out)
            routes_out.append([fi, mode, short, long_ja, long_en,
                               (r.get("route_color") or "666666").upper(),
                               (r.get("route_text_color") or "FFFFFF").upper(), rid])

    # ---- patterns
    def translate_headsign(fi, h, trip_id=None):
        tr = all_feed_data[fi]["tr"]
        en = tr.get("trips", "trip_headsign", "en", trip_id, h) or \
            tr.get("stop_times", "stop_headsign", "en", None, h)
        if en:
            return en
        parts = re.split(r"([・()（）【】\s])", h)
        out = []
        for p in parts:
            if p in ja2en:
                out.append(ja2en[p])
            elif p.endswith("経由") and p[:-2] in ja2en:
                out.append("via " + ja2en[p[:-2]])
            else:
                out.append(p)
        res = "".join(out)
        return res if res != h else ""

    pat_map = OrderedDict()
    n_trips = 0
    for fi, (key, folder, name_en, name_ja, mode) in enumerate(FEEDS):
        data = all_feed_data[fi]
        by_trip = stop_times_by_feed[fi]
        for t in data["trips"]:
            st = sorted(by_trip.get(t["trip_id"], []))
            if len(st) < 2:
                continue
            ridx = route_index.get((fi, t["route_id"]))
            sidx = svc_index.get((fi, t["service_id"]))
            if ridx is None or sidx is None:
                continue
            try:
                stops = tuple(stop_index[(fi, x[1])] for x in st)
            except KeyError:
                continue
            head = t.get("trip_headsign") or st[0][6] or ""
            nopu = tuple(i for i, x in enumerate(st) if x[4] == "1")
            nodo = tuple(i for i, x in enumerate(st) if x[5] == "1")
            k = (ridx, head, stops, nopu, nodo)
            if k not in pat_map:
                pat_map[k] = {"head_en": translate_headsign(fi, head, t["trip_id"]), "trips": []}
            times = [x[3] for x in st]
            times[-1] = st[-1][2]
            pat_map[k]["trips"].append((sidx, times))
            n_trips += 1

    n_split = 0
    for (ridx, head, stops, nopu, nodo), v in pat_map.items():
        trips = sorted(v["trips"], key=lambda x: (x[1][0], x[1][-1]))
        lanes = []  # FIFO-safe sub-patterns (no overtaking)
        for tr_ in trips:
            for lane in lanes:
                last = lane[-1][1]
                if all(a >= b for a, b in zip(tr_[1], last)):
                    lane.append(tr_)
                    break
            else:
                lanes.append([tr_])
        n_split += len(lanes) - 1
        for lane in lanes:
            enc = []
            for sidx, times in lane:
                row = [sidx, times[0]] + [times[i] - times[i - 1] for i in range(1, len(times))]
                enc.append(row)
            patterns_out.append([ridx, head, v["head_en"], list(stops), list(nopu), list(nodo), enc])
            if routes_out[ridx][1] == "subway":
                for si in stops:
                    st_idx = stops_out[si][6]
                    rid = routes_out[ridx][7]
                    if st_idx >= 0 and rid not in stations_out[st_idx]["lines"]:
                        stations_out[st_idx]["lines"].append(rid)

    # ---- subway transfers (transfers.txt between parent stations)
    xfers = []
    for fi, (key, folder, name_en, name_ja, mode) in enumerate(FEEDS):
        for t in all_feed_data[fi]["transfers"]:
            a = station_index.get((fi, t["from_stop_id"]))
            b = station_index.get((fi, t["to_stop_id"]))
            if a is not None and b is not None:
                xfers.append([a, b])

    sources = read_sources()
    for f in feeds_out:
        f["source"] = sources.get(f["key"], "unknown")

    fares = build_fares(all_feed_data, feeds_out, routes_out, stops_out, stations_out,
                        station_index, stop_index, route_index, patterns_out)

    transit = {
        "built": TODAY.isoformat(),
        "feeds": feeds_out,
        "services": services_out,
        "routes": routes_out,
        "stops": stops_out,
        "stations": stations_out,
        "groups": groups_out,
        "transfers": xfers,
        "patterns": patterns_out,
    }
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, "transit.json"), "w", encoding="utf-8") as f:
        json.dump(transit, f, ensure_ascii=False, separators=(",", ":"))

    print("feeds:", [(x["key"], x["version"], x["start"], x["end"], "STALE" if x["stale"] else "ok") for x in feeds_out])
    print("stops %d  stations %d  exits %d  groups %d  routes %d  patterns %d (fifo splits %d)  trips %d" % (
        len(stops_out), len(stations_out), sum(len(s["exits"]) for s in stations_out),
        len(groups_out), len(routes_out), len(patterns_out), n_split, n_trips))
    for w in warnings[:10]:
        print("warn:", w)
    with open(os.path.join(OUT, "fares.json"), "w", encoding="utf-8") as f:
        json.dump(fares, f, ensure_ascii=False, separators=(",", ":"))
    transit["_counts"] = {
        "stops": len(stops_out), "stations": len(stations_out),
        "exits": sum(len(s["exits"]) for s in stations_out), "groups": len(groups_out),
        "routes": len(routes_out), "patterns": len(patterns_out), "trips": n_trips,
    }
    return transit


# ------------------------------------------------------------------ provenance
def read_sources():
    """raw/SOURCE.json is written by fetch_data.sh: {feed_key: "odpt" | "mirror:<repo>"}."""
    p = os.path.join(RAW, "SOURCE.json")
    if not os.path.exists(p):
        return {}
    with open(p, encoding="utf-8") as f:
        return json.load(f)


# ------------------------------------------------------------------ fares
def build_fares(all_feed_data, feeds_out, routes_out, stops_out, stations_out,
                station_index, stop_index, route_index, patterns_out):
    """GTFS fares v1 (fare_attributes + fare_rules) -> compact site/data/fares.json,
    merged with the hand-checked facts in scripts/fares_manual.json.

    subway:  one fare per subway trip (entry station -> exit station), tier matrix by station.
    buses:   per route; either one flat price for the route, or origin->destination prices.
    A route is collapsed to a flat price only if every boardable pair on it has a rule with that
    same price, so the compact form never invents a fare the feed doesn't give.
    """
    with open(os.path.join(ROOT, "scripts", "fares_manual.json"), encoding="utf-8") as f:
        manual = json.load(f)
    out = {"built": TODAY.isoformat(), "currency": "JPY", "checked": manual["checked"],
           "operators": {}, "passes": manual["passes"], "planned": manual["planned"]}
    problems = []

    # boardable (from, to) stop pairs per route, from the patterns we ship
    pairs_by_route = defaultdict(set)
    for ridx, head, head_en, stops, nopu, nodo, trips in patterns_out:
        nopu, nodo = set(nopu), set(nodo)
        for i in range(len(stops)):
            if i in nopu:
                continue
            for j in range(i + 1, len(stops)):
                if j not in nodo:
                    pairs_by_route[ridx].add((stops[i], stops[j]))

    for fi, (key, folder, name_en, name_ja, mode) in enumerate(FEEDS):
        data = all_feed_data[fi]
        m = manual["operators"].get(key, {})
        price = {r["fare_id"]: int(r["price"]) for r in data["fare_attributes"]}
        rules = data["fare_rules"]
        op = {"feed": fi, "name": m.get("name", name_en), "valid": [feeds_out[fi]["start"], feeds_out[fi]["end"]],
              "stale": feeds_out[fi]["stale"], "source": m.get("source", ""), "payment": m.get("payment", {})}
        if m.get("payment_source"):
            op["payment_source"] = m["payment_source"]
        if m.get("boarding_change"):
            op["boarding_change"] = m["boarding_change"]

        if mode == "subway":
            tiers = sorted(set(price.values()))
            if tiers != m.get("adult"):
                problems.append("subway fare tiers in feed %s != checked %s" % (tiers, m.get("adult")))
            n = len(stations_out)
            grid = [["-"] * n for _ in range(n)]
            for r in rules:
                a = station_index.get((fi, r["origin_id"]))
                b = station_index.get((fi, r["destination_id"]))
                if a is None or b is None or r["fare_id"] not in price:
                    continue
                grid[a][b] = str(tiers.index(price[r["fare_id"]]))
            # the two Karasuma Oike stations (one per line) are one fare station: no fare between them
            missing = sum(1 for a in range(n) for b in range(n)
                          if a != b and grid[a][b] == "-" and stations_out[a]["ja"] != stations_out[b]["ja"])
            if missing:
                problems.append("subway: %d station pairs without a fare" % missing)
            op.update({"kind": "subway", "adult": tiers, "child": m.get("child"), "matrix": ["".join(row) for row in grid]})
            out["operators"][key] = op
            continue

        # zone id -> our stop indexes (zone ids are stop ids in both Kyoto bus feeds)
        zone_stops = defaultdict(list)
        for s in data["stops"]:
            z = s.get("zone_id")
            if z and (fi, s["stop_id"]) in stop_index:
                zone_stops[z].append(stop_index[(fi, s["stop_id"])])
        route_flat, od = {}, defaultdict(dict)
        for r in rules:
            ridx = route_index.get((fi, r["route_id"]))
            p = price.get(r["fare_id"])
            if ridx is None or p is None:
                continue
            if not r["origin_id"] and not r["destination_id"]:
                route_flat[ridx] = p
                continue
            for a in zone_stops.get(r["origin_id"], []):
                for b in zone_stops.get(r["destination_id"], []):
                    od[ridx][(a, b)] = p
        prices = sorted(set(list(route_flat.values()) + [p for d in od.values() for p in d.values()]))
        pidx = {p: i for i, p in enumerate(prices)}
        flat, odc = {}, {}
        covered = total = 0
        for ridx in sorted(set(r for r in pairs_by_route if routes_out[r][0] == fi)):
            pairs = pairs_by_route[ridx]
            d = od.get(ridx, {})
            got = {pr: d[pr] for pr in pairs if pr in d}
            fallback = route_flat.get(ridx)
            total += len(pairs)
            covered += sum(1 for pr in pairs if pr in got or fallback is not None)
            vals = set(got.values())
            if not d and fallback is not None:
                flat[str(ridx)] = pidx[fallback]
            elif len(got) == len(pairs) and len(vals) == 1 and (fallback is None or fallback in vals):
                flat[str(ridx)] = pidx[vals.pop()]
            elif d:
                byo = defaultdict(list)
                for (a, b), p in sorted(d.items()):
                    if (a, b) in pairs:
                        byo[a] += [b, pidx[p]]
                odc[str(ridx)] = {str(a): v for a, v in byo.items()}
                if fallback is not None:
                    flat[str(ridx)] = pidx[fallback]
        op.update({"kind": "bus", "prices": prices, "flat": flat, "od": odc,
                   "coverage": round(covered / total, 4) if total else 0})
        if m.get("uniform_adult"):
            op["uniform"] = {"adult": m["uniform_adult"], "child": m["uniform_child"]}
            if m["uniform_adult"] not in prices:
                problems.append("%s: checked uniform fare %d not in feed prices" % (key, m["uniform_adult"]))
        if m.get("child_by_adult"):
            op["child_by_adult"] = m["child_by_adult"]
        out["operators"][key] = op
        print("fares %s: %d prices, %d flat routes, %d OD routes, %.1f%% of boardable pairs priced" % (
            key, len(prices), len(flat), len(odc), 100.0 * covered / max(total, 1)))
    if problems:
        sys.exit("fare check failed:\n  " + "\n  ".join(problems))
    return out


# ------------------------------------------------------------------ places
# Well-known English names that OSM often lacks or spells differently.
ALIASES = {
    "京都御苑": "Kyoto Gyoen National Garden; Kyoto Imperial Palace Park; Imperial Palace Garden",
    "京都御所": "Kyoto Imperial Palace",
    "金閣寺": "Kinkaku-ji; Golden Pavilion; Rokuon-ji",
    "銀閣寺": "Ginkaku-ji; Silver Pavilion; Jisho-ji",
    "伏見稲荷大社": "Fushimi Inari Taisha; Fushimi Inari Shrine; Thousand Torii Gates",
    "清水寺": "Kiyomizu-dera; Kiyomizu Temple",
    "八坂神社": "Yasaka Shrine; Yasaka Jinja; Gion Shrine",
    "平安神宮": "Heian Shrine; Heian Jingu",
    "二条城": "Nijo Castle; Nijo-jo",
    "哲学の道": "Philosopher's Path; Tetsugaku no Michi",
    "錦市場": "Nishiki Market",
    "渡月橋": "Togetsukyo Bridge; Arashiyama Bridge",
    "竹林の道": "Arashiyama Bamboo Grove; Bamboo Forest; Sagano Bamboo Path; Chikurin no Komichi",
    "嵐山竹林": "Arashiyama Bamboo Grove; Bamboo Forest",
    "三十三間堂": "Sanjusangen-do; Sanjusangendo",
    "東福寺": "Tofuku-ji",
    "南禅寺": "Nanzen-ji",
    "龍安寺": "Ryoan-ji; Rock Garden",
    "天龍寺": "Tenryu-ji",
    "東寺": "To-ji; Kyo-o-gokoku-ji",
    "西本願寺": "Nishi Hongan-ji",
    "東本願寺": "Higashi Hongan-ji",
    "下鴨神社": "Shimogamo Shrine",
    "上賀茂神社": "Kamigamo Shrine",
    "北野天満宮": "Kitano Tenmangu",
    "知恩院": "Chion-in",
    "高台寺": "Kodai-ji",
    "産寧坂": "Sannenzaka; Sannen-zaka",
    "二寧坂": "Ninenzaka; Ninen-zaka",
    "先斗町": "Pontocho",
    "京都タワー": "Kyoto Tower",
    "京都水族館": "Kyoto Aquarium",
    "京都鉄道博物館": "Kyoto Railway Museum",
    "三千院": "Sanzen-in",
    "鞍馬寺": "Kurama-dera",
    "貴船神社": "Kifune Shrine",
    "醍醐寺": "Daigo-ji",
    "平等院": "Byodo-in",
    "京都府立植物園": "Kyoto Botanical Garden",
    "円山公園": "Maruyama Park",
    "京都国立博物館": "Kyoto National Museum",
    "梅小路公園": "Umekoji Park",
    "嵐山公園": "Arashiyama Park",
    "大覚寺": "Daikaku-ji",
    "仁和寺": "Ninna-ji",
    "大徳寺": "Daitoku-ji",
    "建仁寺": "Kennin-ji",
    "永観堂 禅林寺": "Eikando; Zenrin-ji",
    "詩仙堂丈山寺": "Shisendo",
    "宇治上神社": "Ujigami Shrine",
    "京都|rail": "Kyoto Station; JR Kyoto; Kyoto Eki",
}

# Huge sites whose OSM centre point is far from where visitors arrive: use the main gate.
ENTRANCES = {
    "伏見稲荷大社|shrine": (34.96712, 135.77265, "main gate (Romon)"),
}

# Important places OpenStreetMap does not hold as a single named point.
MANUAL_PLACES = [
    ["area", "Gion", "祇園", 35.00365, 135.77520, "Gion district; Gion Shijo; Geisha district", 9, ""],
    ["street", "Hanamikoji Street", "花見小路通", 35.00260, 135.77510, "Hanamikoji; Hanami-koji", 8, ""],
    ["museum", "Kyoto City KYOCERA Museum of Art", "京都市京セラ美術館", 35.01275, 135.78260, "Kyoto City Museum of Art; Kyocera Museum", 8, ""],
]

CAT_WEIGHT = {"sight": 4, "temple": 4, "shrine": 4, "park": 4, "museum": 3, "rail": 3,
              "shop": 2, "street": 2, "hotel": 1, "facility": 1, "busterminal": 2, "area": 0}


def osm_cat(t):
    if t.get("railway") in ("station", "halt"):
        return "rail"
    if t.get("amenity") == "place_of_worship" or t.get("landuse") == "religious" or \
            t.get("building") in ("temple", "shrine"):
        return "shrine" if t.get("religion") == "shinto" or "神社" in t.get("name", "") or "宮" in t.get("name", "")[-1:] else "temple"
    if t.get("leisure") in ("park", "garden"):
        return "park"
    if t.get("tourism") in ("museum", "gallery"):
        return "museum"
    if t.get("tourism") in ("hotel", "hostel", "guest_house", "apartment"):
        return "hotel"
    if t.get("tourism") or t.get("historic"):
        return "sight"
    if t.get("shop") or t.get("amenity") == "marketplace":
        return "shop"
    if t.get("amenity") == "bus_station":
        return "busterminal"
    if t.get("amenity"):
        return "facility"
    if t.get("place"):
        return "area"
    if t.get("highway"):
        return "street"
    return "sight"


def build_places(transit):
    seen = {}
    for fn in sorted(os.listdir(os.path.join(RAW, "osm"))):
        if fn.endswith(".json"):
            with open(os.path.join(RAW, "osm", fn), encoding="utf-8") as f:
                for e in json.load(f)["elements"]:
                    seen[(e["type"], e["id"])] = e
    subway_names = set(s["ja"] for s in transit["stations"])
    raw_places = []
    for e in seen.values():
        t = e.get("tags", {})
        nm = t.get("name")
        if not nm:
            continue
        lat = e.get("lat") or (e.get("center") or {}).get("lat")
        lon = e.get("lon") or (e.get("center") or {}).get("lon")
        if lat is None:
            continue
        cat = osm_cat(t)
        if cat == "rail":
            op = t.get("operator", "") + t.get("network", "")
            if t.get("station") == "subway" or "京都市交通局" in op or \
                    (nm.replace("駅", "") in subway_names and "地下鉄" in op):
                continue
        en = t.get("name:en") or ""
        rom = t.get("name:ja-Latn") or t.get("name:ja_rm") or ""
        if not rom:
            kana = t.get("name:ja-Hira") or t.get("name:ja_kana") or t.get("name:ja-Hrkt") or ""
            rom = kana_to_romaji(kana)
        alias = ALIASES.get(nm + "|" + cat, "") or ALIASES.get(nm, "")
        if alias and not (t.get("wikidata") or t.get("wikipedia")):
            alias = ""  # common names (e.g. 八坂神社) exist many times; tag only the famous one
        imp = CAT_WEIGHT.get(cat, 1) + (2 if t.get("wikidata") else 0) + (1 if en else 0) + (5 if alias else 0)
        if t.get("tourism") == "attraction" and t.get("wikidata"):
            imp += 1
        extra = ""
        ent = ENTRANCES.get(nm + "|" + cat)
        if ent:
            lat, lon, extra = ent[0], ent[1], ent[2]
        if cat == "rail":
            extra = nfkc(t.get("operator", "") or t.get("network", ""))
        raw_places.append([cat, en, nm, r5(lat), r5(lon), "; ".join(x for x in (alias, rom) if x), imp, extra])

    raw_places.extend([list(p) for p in MANUAL_PLACES])
    # de-duplicate: same Japanese name within 250 m -> keep most important
    # OSM "center" of a big area can fall just outside the query box: keep only points inside the
    # same Kyoto box the app accepts (site/js/fragment.js BBOX).
    raw_places = [p for p in raw_places if BBOX[0] <= p[3] <= BBOX[1] and BBOX[2] <= p[4] <= BBOX[3]]
    raw_places.sort(key=lambda p: -p[6])
    kept, grid = [], defaultdict(list)
    for p in raw_places:
        gk = (round(p[3] * 200), round(p[4] * 200))
        dup = False
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for q in grid[(gk[0] + dx, gk[1] + dy)]:
                    if q[2] == p[2] and hav(p[3], p[4], q[3], q[4]) < 250:
                        if not q[1] and p[1]:
                            q[1] = p[1]
                        if p[5] and p[5] not in q[5]:
                            q[5] = (q[5] + "; " + p[5]).strip("; ")
                        dup = True
        if not dup:
            kept.append(p)
            grid[gk].append(p)

    places = {
        "built": TODAY.isoformat(),
        "note": "Places from OpenStreetMap (ODbL). cat,en,ja,lat,lon,aliases,importance,extra",
        "places": kept,
    }
    with open(os.path.join(OUT, "places.json"), "w", encoding="utf-8") as f:
        json.dump(places, f, ensure_ascii=False, separators=(",", ":"))
    cats = defaultdict(int)
    for p in kept:
        cats[p[0]] += 1
    print("places:", len(kept), dict(cats))
    missing = [k for k in ALIASES if not any(p[2] == k.split("|")[0] for p in kept)]
    if missing:
        print("aliases without an OSM match:", missing)


def write_build_info(transit):
    """site/data/build-info.json: what the data sanity gate (scripts/check_data.mjs) compares."""
    import hashlib
    with open(os.path.join(OUT, "places.json"), encoding="utf-8") as f:
        n_places = len(json.load(f)["places"])
    counts = dict(transit["_counts"], places=n_places)
    files = {}
    for fn in ("transit.json", "places.json", "fares.json"):
        with open(os.path.join(OUT, fn), "rb") as f:
            files[fn] = hashlib.sha256(f.read()).hexdigest()
    info = {
        "built": transit["built"],
        "feeds": [{k: x[k] for k in ("key", "version", "start", "end", "stale", "source")} for x in transit["feeds"]],
        "counts": counts,
        "sha256": files,
    }
    with open(os.path.join(OUT, "build-info.json"), "w", encoding="utf-8") as f:
        json.dump(info, f, ensure_ascii=False, indent=1)
    print("counts:", counts)


if __name__ == "__main__":
    tr = build()
    build_places(tr)
    write_build_info(tr)
    for fn in ("transit.json", "places.json", "fares.json"):
        p = os.path.join(OUT, fn)
        print("%-14s %7.1f KB" % (fn, os.path.getsize(p) / 1024))
