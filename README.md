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
| 💴 **Fares** | Each ride's fare and the trip total, from the operators' official fare tables (City Bus ¥230 in the uniform zone, distance fares outside it, subway ¥220–¥360, Kyoto Bus by distance), plus how to pay. See [`site/data/fares.json`](site/data/fares.json). |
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
site/data/fares.json    (~30 KB gzipped: GTFS fare tables + hand-checked facts from scripts/fares_manual.json)
site/data/build-info.json (counts and SHA-256s for the data sanity gate)
                                          │  scripts/build_guide.mjs (Node, reuses the router)
                                          ▼
site/guide/**   1,400+ static pages: stations, exits, bus stops & poles, routes, sights
site/llms.txt   instructions for AI assistants
```

In the browser (`site/js/`):

- `router.js`: RAPTOR routing, service calendars, walking transfers (×1.3 street detour, 4.5 km/h, +3 min street↔platform), exit selection, departure boards.
- `search.js`: fuzzy romaji/Japanese search with exit-number parsing.
- `fares.js`: fare per ride and per trip from `fares.json` (one subway fare across a change of line). Never guesses: a missing fare shows as “varies”.
- `html.js`: the only code that writes HTML. `html\`…\`` escapes everything; links go through a host allowlist; labels from links, OSM and GTFS are cleaned (no control/bidi characters, no URLs, max 80 characters).
- `fragment.js`: validates share links (Kyoto area only, real dates within 30 days).
- `app.js`: the UI, a MapLibre map with OpenFreeMap tiles, GPS, share links and the copy-for-AI text.
- `sw.js`: offline cache (same-origin files and OpenFreeMap only).

## Security and privacy

- **Your location is never sent anywhere.** There is no server; GPS is only used for routing in the page.
  (Like any online map, the map downloads tiles for the area it is showing from OpenFreeMap.)
- **Content-Security-Policy** on every page: no inline scripts or styles, scripts only from this site,
  network only to this site and OpenFreeMap. The guide pages run no scripts at all.
- Share links are untrusted input: coordinates must be in the Kyoto area, labels are cleaned and
  shown as text only. Outbound links only go to an allowlist (Google/Apple Maps, OSM, operators…).
- CI: GitHub Actions pinned to commit SHAs (Dependabot updates them), secret scan (gitleaks),
  vendored MapLibre checked against SHA-256s in `site/vendor/VERSIONS.md`, an HTML/CSP lint,
  security tests, router tests and a data sanity gate that blocks a deploy with expired or broken data.
- Details and what was checked against official sources: [`docs/VERIFIED.md`](docs/VERIFIED.md).
  The v2 plan: [`docs/SPEC-v2.md`](docs/SPEC-v2.md). Changes: [`CHANGELOG.md`](CHANGELOG.md).

**Why no LLM yet?** Language models make up routes. The timetable is the source of truth, so routing is plain deterministic code. A small on-device LLM can come later as a front end that understands requests and explains the results, never as the router.

## Share a route (also works for AI assistants)

```
https://kushcoder12.github.io/openo-routo/#from=<lat>,<lon>,<label>&to=<lat>,<lon>,<label>&at=2026-12-15T09:00
```

Points must be inside 34.86–35.30 N, 135.58–135.90 E; labels are plain text (max 80 characters);
`at` is Kyoto time, from yesterday up to 30 days ahead. Anything else is ignored.

## Rebuild the data

```bash
ODPT_KEY=... ./scripts/fetch_data.sh   # official ODPT downloads (free key: https://developer.odpt.org/)
                                       # (local experiments only: --allow-mirror; refused in CI)
python3 scripts/build_data.py          # -> site/data/*.json (fails if fares disagree with fares_manual.json)
node scripts/build_guide.mjs           # -> site/guide/**, llms.txt, sitemap, service-worker version
```

Tests (all plain Node 22, no npm packages):

```bash
node scripts/test_router.mjs      # routing, search and fare assertions (-v prints the trips)
node scripts/test_security.mjs    # share-link fuzzing, malicious labels, escaping, link allowlist, CSP, CI pinning
node scripts/lint_html.mjs        # no HTML sinks outside html.js; every page has a CSP; no inline script/style
node scripts/check_vendor.mjs     # vendored files match their SHA-256
node scripts/check_data.mjs       # data sanity gate (add --baseline <build-info.json or URL>)
node scripts/ui_test.mjs          # real headless Chrome: phone screen, light/dark, CSP violations, offline reload
```

Pushing to `main` runs the checks and then deploys `site/` to GitHub Pages
(`.github/workflows/pages.yml`). With an `ODPT_KEY` Actions secret, `.github/workflows/data-refresh.yml`
refreshes the timetables weekly and opens a pull request.

## Adding another city (later)

The app code does not depend on the city. A new city needs its GTFS feeds, an OSM places query, and
a few constants (map centre, line names) to produce its own `transit.json` and `places.json`.

## Data & licences

- Timetables: © Kyoto Municipal Transportation Bureau (京都市交通局) and Kyoto Bus Co. (京都バス), published through the
  [Public Transportation Open Data Center (ODPT)](https://www.odpt.org/) under the *Public Transportation Open Data Basic License*.
  The copies currently in the repo were built from public mirrors of those official feeds (see `docs/VERIFIED.md`);
  from v2 on, releases use only the official ODPT downloads. The data may contain errors and timetables change:
  the board at the stop is authoritative. Please do not contact the operators about this app.
- Places and map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL). Map tiles by [OpenFreeMap](https://openfreemap.org/).
- Map library: [MapLibre GL JS](https://maplibre.org/) (BSD-3).
- Code: MIT (see `LICENSE`).
