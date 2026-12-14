# openo routo · Kyoto

**A free Kyoto subway & bus route finder that runs entirely on your phone.**
No account, no server, no API key, no AI guessing. It finds routes from the official timetables
and tells you **which subway exit** to use and **which bus pole** (A, B, C…) to wait at.

**Open it:** https://kushcoder12.github.io/openo-routo/
On iPhone, use Safari → Share → *Add to Home Screen*. On Android, use Chrome → ⋮ → *Install app*.
After the first visit it works offline. Map tiles are cached for the areas you have viewed.

---

## What it does

| | |
|---|---|
| 🚪 **Exact exits** | All 137 Kyoto subway exits with their street corner, e.g. *Shijo Exit 6: Karasuma Bukkoji*. Routes say where to go in and where to come out. |
| 🚏 **Bus poles** | Kyoto bus stops have several poles on different corners. Routes and the Nearby tab show the right pole letter. |
| 🧭 **Real routing** | RAPTOR timetable routing in your browser over every subway train and every City Bus / Kyoto Bus trip. A search takes about 10 ms. |
| 🔎 **Forgiving search** | Handles “shoji exit 6” → Shijō Exit 6, “golden pavilion” → Kinkaku-ji, “kyoto garden” → Botanical Garden or Imperial Palace Park, and Japanese input (四条 6番出口). |
| 📍 **Nearby** | Next departures from the subway stations and bus poles around you, or around any place you choose. |
| 🤖 **AI-friendly** | “Copy for AI chat” gives a clean text version to paste into Claude, Gemini or ChatGPT. The whole network is also published as plain HTML pages (`/guide/`) plus [`llms.txt`](site/llms.txt), so assistants that browse can read it without running JavaScript. |
| 🌗 **Light & dark** | Follows your phone, or toggle Auto / Light / Dark. |

## Coverage

| Network | In timetable? | Notes |
|---|---|---|
| Kyoto Municipal Subway (Karasuma & Tozai lines) | ✅ | valid to 2027-03-31, with all exits |
| Kyoto City Bus (市バス) | ✅ | valid to 2027-03-31 |
| Kyoto Bus (京都バス: Arashiyama, Ohara, Kurama…) | ⚠️ approximate | newest public copy ran Aug–Sep 2026; times are matched by weekday and labelled approximate |
| JR, Keihan, Hankyu, Randen, Eizan, Kintetsu trains | ❌ | no open timetable; the app shows these stations when they are near your start or destination |

## How it works

```
raw/gtfs/*      official GTFS timetables ─┐
raw/osm/*.json  OpenStreetMap places ─────┤  scripts/build_data.py   (Python 3, stdlib only)
                                          ▼
site/data/transit.json  (~200 KB gzipped: stops, exits, routes, every trip)
site/data/places.json   (~10k places: temples, shrines, sights, hotels, stations)
                                          │  scripts/build_guide.mjs (Node, reuses the router)
                                          ▼
site/guide/**   1,400+ static pages: stations, exits, bus stops & poles, routes, sights
site/llms.txt   instructions for AI assistants
```

In the browser (`site/js/`):

- `router.js`: RAPTOR routing, service calendars, walking transfers (×1.3 street detour, 4.5 km/h, +3 min street↔platform), exit selection, departure boards.
- `search.js`: fuzzy romaji/Japanese search with exit-number parsing.
- `app.js`: the UI, a MapLibre map with OpenFreeMap tiles, GPS, share links and the copy-for-AI text.
- `sw.js`: offline cache.

**Why no LLM yet?** Language models make up routes. The timetable is the source of truth, so routing is plain deterministic code. A small on-device LLM can come later as a front end that understands requests and explains the results, never as the router.

## Share a route (also works for AI assistants)

```
https://kushcoder12.github.io/openo-routo/#from=<lat>,<lon>,<label>&to=<lat>,<lon>,<label>&at=2026-12-15T09:00
```

## Rebuild the data

```bash
./scripts/fetch_data.sh             # set ODPT_KEY=... to use the official ODPT downloads
python3 scripts/build_data.py       # -> site/data/*.json
node scripts/build_guide.mjs        # -> site/guide/**, llms.txt, sitemap, service-worker version
node scripts/test_router.mjs        # sample trips (Shijo Exit 6 → Kyoto Gyoen, Kyoto Sta → Kinkaku-ji, …)
cd site && python3 -m http.server   # open http://localhost:8000
```

Pushing to `main` deploys `site/` to GitHub Pages (`.github/workflows/pages.yml`).

## Adding another city (later)

The app code does not depend on the city. A new city needs its GTFS feeds, an OSM places query, and
a few constants (map centre, line names) to produce its own `transit.json` and `places.json`.

## Data & licences

- Timetables: © Kyoto Municipal Transportation Bureau (京都市交通局) and Kyoto Bus Co. (京都バス), published through the
  [Public Transportation Open Data Center (ODPT)](https://www.odpt.org/) under the *Public Transportation Open Data Basic License*.
  The copies used here come from public mirrors of those official feeds. The data may contain errors and timetables change:
  the board at the stop is authoritative. Please do not contact the operators about this app.
- Places and map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL). Map tiles by [OpenFreeMap](https://openfreemap.org/).
- Map library: [MapLibre GL JS](https://maplibre.org/) (BSD-3).
- Code: MIT (see `LICENSE`).
