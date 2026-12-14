# openo routo v2 — Claude-native Kyoto transit companion

**Build spec for Claude Code.** Repo: `kushcoder12/openo-routo` · Live: https://kushcoder12.github.io/openo-routo/
Spec date: 2026-12-14 (Kyoto). Put this file in the repo as `docs/SPEC-v2.md`, and tell Claude Code:
*"Read docs/SPEC-v2.md and the whole repo, then do Phase 1. Stop after each phase, run the tests, and show me what changed."*

---

## 0. Instructions to Claude Code (read first)

1. **Read the existing code before changing anything**: `site/js/router.js` (RAPTOR router, pure ES module, already runs in Node), `site/js/search.js`, `site/js/app.js`, `site/sw.js`, `scripts/build_data.py`, `scripts/build_guide.mjs`, `scripts/test_router.mjs`, `scripts/ui_test.mjs`, `.github/workflows/pages.yml`.
2. **The router is the single source of truth.** Never duplicate routing logic. The new server (Section 4) must `import` the same `router.js` / `search.js` modules. Do not fork them.
3. **No LLM ever produces a time, a route, a pole letter or a fare.** Those come only from timetable data and fare data. Language models (Claude on the user's phone) only understand the request, find places, and explain the results.
4. **Work in phases (Section 14).** Each phase must leave the site deployable and all tests green. Do not start the next phase without the user's go-ahead.
5. **Do not break what works today**: offline PWA, share links (`#from=…&to=…&at=…`), `/guide/` static pages, `llms.txt`, "Copy for AI chat", light/dark theme.
6. **Security rules in Section 12 are requirements, not suggestions.** If a feature can't meet them, stop and ask.
7. **Anything marked ⚠ VERIFY** must be checked against the official source at build time. Write what you found in `docs/VERIFIED.md` with the date and URL. Don't guess.
8. Keep dependencies minimal. Prefer the platform (fetch, Web Crypto, Service Worker) over libraries. Pin every version you do add.
9. All times are **Asia/Tokyo**. Servers run in UTC: always use `kyotoNow()` from `router.js` or an explicit `at` parameter. Never use the server's local time.

---

## 1. What we are building and why

**Problem (real, from today):** In dense or high-rise parts of Kyoto, phone GPS drifts and Google/Apple Maps get confused. Tourists also can't find which bus pole to stand at, which stop to get off at, or what to pay. They often know a place only by a name from a blog ("Delhi restaurant"), and the app's place list doesn't contain small businesses.

**Today's working flow (done by Claude, by hand):**
1. User: "I'm at Kyoto Garden Palace hotel, take me to the Delhi Indian restaurant by bus."
2. Claude web-searched → found *New Delhi Indian Restaurant*, 京都府京都市上京区中務町491, listed as 1 min walk from the bus stop 千本丸太町 (Senbon Marutamachi).
3. Claude typed both ends into openo routo → walk 11 min to 烏丸丸太町 pole B → City Bus 202 (or 93) → get off at 千本丸太町 → walk 1 min. Flat fare ¥230.

**v2 makes that flow one step for anyone who uses Claude on their phone, and makes the app itself calmer and clearer for everyone.**

Two kinds of users, one data engine:

| User | How they use it |
|---|---|
| **Claude user** (phone app) | Adds the openo routo connector once. Then just talks: "Take me from my hotel to X." Claude finds X on the web (its own web search, free to us), calls our tools, answers with a short trip card and a link that opens **Go mode** in the app for live step-by-step guidance and alerts. |
| **Everyone else** | Uses the web app directly. Better place search, paste-an-address or paste-a-Google-Maps-link, then Go mode. No AI needed. |

**Principles:** free for users, open source, no account, privacy by default (location stays on the phone), offline-first, deterministic routing, calm UI.

---

## 2. Current state (from the repo, 2026-12-14)

- Static PWA on GitHub Pages. `site/data/transit.json` (~2 MB, ~200 KB gzipped) + `site/data/places.json` (~10k places from OSM: sights, temples, hotels, stations, malls; **no restaurants, cafés or shops**).
- Router: RAPTOR over subway + Kyoto City Bus + Kyoto Bus; exits and bus pole letters; walking model 4.5 km/h × 1.3 detour, +3 min street↔platform.
- Fares: **not in the data.** One hard-coded tip in `app.js` ("flat ¥230").
- Kyoto Bus timetable expired 2026-09-30 (times shown as approximate).
- `fetch_data.sh` falls back to **third-party GitHub mirrors** of the GTFS when no `ODPT_KEY` is set (a supply-chain risk; see 12.6).
- `index.html` has one inline `<script>` (line ~20) and no Content-Security-Policy.
- `app.js` uses `innerHTML` with an `esc()` helper. Keep that discipline (see 12.2).
- CI: `pages.yml` runs `test_router.mjs` then deploys `site/`. Actions are pinned to major tags, not SHAs.

---

## 3. External facts this spec depends on (checked 2026-12-14; ⚠ VERIFY at build time)

| Fact | Status | What to do |
|---|---|---|
| Kyoto City Bus uniform-zone fare | Adult ¥230, child ¥120 today. A **two-tier fare** ("市民優先価格") is planned for FY2027: residents ¥200, **non-residents ¥360**. Start date not fixed yet. | Fares must be **data with effective dates**, never hard-coded (Section 10). Show "Fare changes in 2027" once a date is official. |
| Claude custom connectors (remote MCP) | Users add a remote MCP server URL in Claude settings. Works in the iOS/Android apps once added; **adding** is done on web/desktop (mobile adding is beta). Plan availability differs (Free plan is limited). The connection to our server comes **from Anthropic's cloud, not the user's phone**. | Server must be on the public internet over HTTPS. **Do not rate-limit per IP** on the MCP endpoint (all Claude users share Anthropic's IPs). Write a one-page "Add to Claude" guide. |
| Real-time bus positions | **Kyoto Bus (京都バス)** publishes GTFS-Realtime (vehicle positions / trip updates / alerts) through ODPT, needing a free ODPT consumer key. For **Kyoto City Bus (市バス)** real-time: not confirmed. | Build a generic GTFS-RT adapter. Enable per feed only when a real feed is verified. Without it, label times "timetable". |
| Japanese address → coordinates | GSI (国土地理院) address search: `https://msearch.gsi.go.jp/address-search/AddressSearch?q=<address>` returns GeoJSON points. Terms of use for third-party apps: **⚠ VERIFY** on gsi.go.jp. | Call it **only from our server**, with caching and attribution. Fallback: OSM Nominatim (respect its 1 req/s usage policy and User-Agent rule) or skip. |
| Map tiles | OpenFreeMap (already used). | Keep. |

---

## 4. Architecture

```
                    ┌──────────────── GitHub Pages (static, as today) ─────────────────┐
 Phone browser ───▶ │ index.html + js/{app,router,search}.js + data/*.json + sw.js     │
  (everyone)        │ /guide/**  llms.txt  /go (Go mode)  /claude (setup guide)        │
                    └───────────────▲──────────────────────────────────────────────────┘
                                    │ fetch (CORS: Pages origin only)
                    ┌───────────────┴──── Cloudflare Worker  "openo-api" ───────────────┐
 Claude app ──MCP──▶│ /mcp            remote MCP server (Streamable HTTP, stateless)   │
 (via Anthropic)    │ /v1/plan /v1/departures /v1/resolve /v1/fare   JSON + text API    │
                    │ /v1/live        GTFS-RT proxy, cached 20 s (ODPT key = secret)    │
                    │ /v1/push        Web Push for trip alerts (optional, Phase 5)      │
                    │ imports the SAME router.js/search.js; loads transit.json at start │
                    └───────────────────────────────────────────────────────────────────┘
```

- **Repo layout:** add `server/` (Worker, TypeScript or plain JS, `wrangler.toml`), `docs/`, `claude/`. Keep `site/` as is.
- **Shared code:** `server/` imports `../site/js/router.js` and `../site/js/search.js` via the bundler. Add a CI check that fails if the server bundles a different copy.
- **Data:** at deploy, the Worker bundles `transit.json` and `places.json` (or fetches them from Pages on cold start and caches them in memory, keyed by the data build ID). Use whichever fits the Worker size limit (⚠ VERIFY the current Cloudflare limits).
- **Why a server at all?** Claude's tools can't run our JavaScript in a browser. A remote MCP server lets Claude call the router directly: one call, compact text, no page scraping, no browsing. The static app still works without the server; only live data, address geocoding and push alerts need it.
- **Hosting choice:** Cloudflare Workers (free tier, global, built-in secrets, rate-limit and cron support). Any equivalent is fine if it meets Section 12.

---

## 5. Remote MCP server (the part that makes Claude fast)

### 5.1 Design rules for token efficiency

- **One call should answer a normal trip question.** `plan_trip` takes free-form origin and destination (names, addresses, coordinates, exit names) and resolves them itself. Claude shouldn't need `resolve_place` and then `plan_trip` for common cases.
- **Return compact text first, structure second.** Each tool returns (a) a short human-readable block Claude can show almost as is, and (b) `structuredContent` with the same facts for follow-ups. Default output budget: **≤ 350 tokens** for `plan_trip` (top 2 options), **≤ 200** for `departures`. A `detail: "full"` flag allows more.
- **Always include Japanese names** of stops next to English (the bus display and announcements use Japanese), the **pole letter**, the **exit number**, and a **Go-mode link**.
- **Deterministic, idempotent, read-only tools.** Mark every tool `readOnlyHint: true`, `openWorldHint: false` (except `resolve_place` and `live_status`, which call external sources).
- **Errors are actionable**: "No stop within 1 km of that point. Ask the user for a nearby landmark or station exit." Never a stack trace.
- **Server instructions** (MCP `instructions` field) tell Claude in ≤ 120 words: use its own web search to find small businesses, then pass the Japanese address or coordinates; never invent times; show the trip card; offer the Go-mode link; mention timetable vs live.

### 5.2 Tools

| Tool | Input | Output |
|---|---|---|
| `plan_trip` | `from`, `to`: string or `{lat, lon, label?}`; `depart_at?` / `arrive_by?` (ISO, Kyoto time); `prefer?`: `fastest` \| `fewest_changes` \| `least_walking` \| `no_subway` \| `bus_only`; `detail?`: `brief` \| `full` | Up to 2 options (3 with `full`). Each option: leave/arrive, duration, walking minutes, changes, fare per leg and total (with fare date note), steps with stop names (EN + JA), pole/exit, departure times, live delay if known, `go_url`. |
| `resolve_place` | `query` (any language, a Japanese address, or a Google Maps URL); `near?` `{lat, lon}` | Up to 5 candidates: name EN/JA, kind, lat/lon, source (`index` / `gsi` / `maps_url`), confidence, nearest 3 stops with pole letters and walking minutes. |
| `departures` | `stop` (name, code or `{lat, lon}`); `route?`; `minutes?` (default 30, max 120) | Next departures per pole: route, headsign EN/JA, time, live delay if known. |
| `stop_info` | `stop` | Poles A/B/C… with which routes and directions use each, street corner, nearby exits, accessibility notes if in data. |
| `fare` | `legs` or `trip_id` from `plan_trip`; `rider?`: `adult` \| `child`; `resident?`: bool (default false) | Fare per leg, total, payment notes (IC card / cash), passes that might be worth it, effective date of the fare table. |
| `live_status` | `route?`, `stop?` | Vehicle positions / delays / service alerts **only for feeds with verified GTFS-RT**; otherwise "No live data for this route; timetable only." |

**Not included on purpose:** no tool that books, pays or messages anyone. No tool that fetches arbitrary URLs. No general web search (Claude already has one, and that keeps our costs at zero).

### 5.3 Example `plan_trip` text output (target format)

```
Kyoto Garden Palace → Senbon Marutamachi (千本丸太町) · Mon 14 Dec
Option 1 · 19:12 → 19:33 · 21 min · walk 12 min · 0 changes · ¥230 (IC or cash)
 1. 19:12 Walk 11 min south to 烏丸丸太町 Karasuma Marutamachi, pole B
 2. 19:23 Bus 202 → 西ノ京円町 Nishinokyo Enmachi · 4 stops · board middle door
 3. 19:32 Get off at 千本丸太町 Senbon Marutamachi (pole C), walk 1 min
Option 2 · 19:14 → 19:35 · same stop, Bus 93
Times: timetable (no live data for City Bus). Go mode: https://kushcoder12.github.io/openo-routo/go#t=…
```

### 5.4 Protocol details

- Official MCP TypeScript SDK, **Streamable HTTP** transport, stateless mode, endpoint `https://<worker>/mcp`. ⚠ VERIFY the current SDK version and the Cloudflare remote-MCP template before starting.
- **No auth** (public, read-only, no user data). If abuse appears, add OAuth later; don't block launch on it.
- Validate every input with a schema (zod or hand-written): string max 300 chars, coordinates inside the Kyoto bounding box used by the OSM queries (34.86–35.16 N, 135.58–135.90 E), times within −1 day / +30 days.
- Tool descriptions are static strings in code, short and concrete, with one example each.

### 5.5 Claude setup guide (`site/claude/index.html`, linked from the app header)

Three steps with screenshots: open Claude on web or desktop → Settings → Connectors → Add custom connector → paste `https://<worker>/mcp` → done; it then works in the phone app. Plus 5 example prompts:
- "I'm at Shijo exit 6. Get me to Kinkaku-ji by bus, least walking."
- "I'm at my hotel (Kyoto Garden Palace). Take me to New Delhi Indian Restaurant."
- "When is the next 205 from Kyoto Station, and which pole?"
- "How much will 3 bus rides and 1 subway ride cost today?"
- "Plan Fushimi Inari in the morning then Gion for dinner; avoid crowded buses."

### 5.6 Optional: Claude skill (`claude/openo-routo/SKILL.md`)

A short skill for users who prefer skills: when to use the connector, the place-resolution recipe (web search → Japanese address → `plan_trip`), and the trip-card format. It must not contain secrets or URLs other than ours.

---

## 6. How Claude should resolve "a place from a blog" (the hard case)

Written into the MCP `instructions` and the skill:

1. Try `plan_trip` with the user's words directly (our index has sights, hotels, stations, and, after Phase 2, restaurants and shops from OSM).
2. If the result is "place not found" or low confidence: **Claude uses its own web search** to find the official listing and its **Japanese address** (e.g. 京都府京都市上京区中務町491) or a nearest-stop hint. It then calls `plan_trip` with that address. The server geocodes it via GSI (Section 3).
3. If several branches exist, Claude asks the user which one (one short question) before routing.
4. Claude shows the source it used for the place (link), because opening hours and locations change.

---

## 7. Model choice (cost-conscious)

- **Users on the Claude app pick the model; suggest this in the setup guide:** **Claude Haiku** for everyday trip questions (fast, cheapest, enough because our tools do the hard work); **Claude Sonnet** for multi-stop day plans or messy place searches. Opus is unnecessary for this.
- **Design for Haiku:** if a Haiku-class model can't use a tool correctly from its description in one try, the description is wrong. Fix the description and the output, not the model. Add an eval (Phase 3 tests) with 20 scripted prompts.
- **In-app LLM:** not in v2. The app works without AI. (A later, opt-in on-device model could parse free-text queries only; never route.)

---

## 8. Timed updates ("tell me when to leave / when my bus is close")

Claude conversations generally can't push a message to the user's phone later, so **the app does the timing**. Claude's job is to hand over the trip.

- `plan_trip` returns `go_url`. Opening it starts **Go mode** with that exact trip (trip encoded in the URL fragment; no server storage).
- **While Go mode is open:** live countdown, "leave now" banner, next-step card, auto-advance by time. Screen Wake Lock while a step is active (if supported).
- **Background alerts (Phase 5, opt-in):** the user taps "Alert me" → browser asks notification permission → the app registers a Web Push subscription with `/v1/push` together with **only** the alert times and short texts (e.g., "Leave now for pole B", "Bus 202 in 3 min", "Get off at the next stop: 千本丸太町"). The Worker sends them at those times (Durable Object alarm or cron), then **deletes the subscription**. On iPhone, web push works only when the app is added to the Home Screen: say so in the UI.
- With live data: the Worker re-checks the vehicle 5 min before "bus arriving" and shifts the alert. Without live data: alerts are timetable-based and say so.
- The user can also just ask Claude again at any time ("Is my bus late?") → `departures` / `live_status`.

---

## 9. Place resolution in the app itself (non-Claude users)

1. **Bigger index (Phase 2):** add to `osm-query-*.overpass`: `amenity` ∈ restaurant, cafe, fast_food, bar, pub, food_court, ice_cream, pharmacy, atm, toilets, post_office, police, hospital, clinic, bank; `shop` ∈ convenience, supermarket, department_store, mall, electronics, gift, books, clothes; `tourism` = information. Keep only named items in the bbox. Store `cuisine` for food. Watch `places.json` size: if it goes over ~1.5 MB raw, split into a core file and a lazy-loaded "everyday places" file cached by the service worker.
2. **Search improvements:** katakana↔romaji both ways (デリー ↔ "deri" ↔ "delhi" via a small loanword table + phonetic match), long-vowel folding (ō/ou/oo/o), English cuisine words ("indian", "ramen", "sushi") matching `cuisine` and category, "near X" queries ranking by distance to X.
3. **Paste anything:** the From/To boxes accept
   - a **Japanese address** → `/v1/resolve` (GSI) → pin;
   - a **Google Maps URL**: full URLs: parse `@lat,lon` or `!3d<lat>!4d<lon>` client-side; short links (`maps.app.goo.gl`) → `/v1/resolve` follows redirects **only** within the allowlist in 12.4;
   - **coordinates** ("35.018, 135.742");
   - "**Drop a pin**" on the map.
4. **"Not found" is never a dead end:** show the paste options above plus "Ask Claude" (copies a ready prompt).

---

## 10. Fares (data, not text)

- New file `site/data/fares.json`, built by `build_data.py`, versioned with `effective_from` / `effective_to` per fare table:
  - Kyoto City Bus uniform zone: adult ¥230, child ¥120 (today). Add the FY2027 two-tier table (resident ¥200 / non-resident ¥360) with `effective_from: null` and `status: "planned"` until the official start date is published (⚠ VERIFY on the Kyoto Municipal Transportation Bureau site).
  - Routes or stops outside the uniform zone: distance-based. Use GTFS fare files if present in the feed (`fare_attributes.txt` / `fare_rules.txt` / GTFS-JP extensions); otherwise mark the fare "varies, check the display at the front of the bus" instead of guessing.
  - Subway: distance-based table from the official fare chart (⚠ VERIFY). Keep it in `scripts/fares_manual.json` with source URL and date.
  - Kyoto Bus: from its feed if present; else "varies".
- Payment notes: IC cards (ICOCA, Suica, etc.) and cash; on buses, board middle/rear door and pay when getting off (as the app says today); ⚠ VERIFY current rules about bill change at the fare box and any day passes before showing them.
- `fare` tool and the UI show the fare's effective date. If a planned change has a known start date within 60 days, show a one-line notice.

---

## 11. User experience (deliberately calm)

### 11.1 Principles
- **One thing at a time.** The screen answers "what do I do *now*?" Everything else is one tap away.
- **Big, readable, outdoors:** body ≥ 17 px, key numbers (time, pole letter, bus number) ≥ 32 px, contrast ≥ 7:1, tap targets ≥ 48 px, works one-handed (primary actions in the bottom third).
- **Show Japanese where the city shows Japanese:** stop names as they appear on the bus display, exit numbers as on signs.
- **No GPS dependence:** GPS is a hint, never required. Users can confirm "I'm at pole B" or "I'm on the bus" by tapping.
- **No popups, no account, no cookie banner** (we set no cookies), no ads.
- **Works offline** for everything except live data, address geocoding and push.

### 11.2 Screens
1. **Plan (home):** From / To boxes, chips for popular places, "Use my location" (shows accuracy; if worse than ±50 m, asks "Which of these are you near?" with the 3 closest stations/poles/landmarks). Below: up to 3 option cards (time, duration, walk, changes, fare, a small icon row like `🚶11 › 🚌202 › 🚶1`). One big button: **Start**.
2. **Go mode (new, `/go`):** a single large card for the current step:
   - *Walk:* "Walk 11 min to **pole B** · 烏丸丸太町" + compass arrow (device orientation if allowed, else street-corner text) + "Open in Maps" secondary link. Button: **I'm at the stop**.
   - *Wait:* giant countdown "Bus **202** in **4 min**" (live or "timetable"), "Toward 西ノ京円町", "Board middle door, pay when you get off". Button: **I'm on the bus**.
   - *Ride:* "Get off at **千本丸太町** Senbon Marutamachi · **4 stops**" with a stop list where the current stop is highlighted by time (and by live data if available) plus manual "next stop ▸" tap; at 1 stop to go: strong banner "**Press the stop button now**". Show the fare to have ready.
   - *Arrive:* "Walk 1 min east" + destination name + source link if it came from a web listing.
   - Top bar: time left overall, "Alert me" bell, "Show to driver" card (large Japanese text: "千本丸太町で降ります" / "千本丸太町に行きたいです"), close.
3. **Nearby:** as today, grouped by pole, with the pole letter as the big element.
4. **Help (`/claude`):** "Use with Claude" guide (5.5) and a plain-language page: how Kyoto buses work (poles, boarding door, paying, IC cards, stop button, crowding tips).

### 11.3 Details that matter
- Show "Timetable" vs "Live" on every time. Never show a live badge without live data.
- Crowded routes (e.g., ones serving Kiyomizu-dera, Ginkaku-ji, Kinkaku-ji): offer "avoid crowded buses" → prefer subway + walk where the time difference is ≤ 10 min. (Implement as a `prefer` option using a hand-maintained list of crowded route numbers in data, with source and date.)
- Rail lines not in data (JR, Keihan, Hankyu, Randen, Eizan): keep today's hints and add "Ask Claude" for those trips.
- Accessibility: screen-reader labels on every control, no information by colour alone, reduced-motion support.
- Languages: English and Japanese UI strings in a single `i18n` table (more languages later).

---

## 12. Security and privacy (requirements)

### 12.1 Threat model (short)
Assets: user location and trip plans (privacy), integrity of times and fares (safety: wrong info strands people), our API keys (ODPT), the users' Claude sessions (prompt injection), the static site (XSS / supply chain), our hosting bill (abuse).

### 12.2 Web app
- Add a **Content-Security-Policy** (meta tag or `_headers` if moving hosts): `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'` (only if MapLibre needs it; test first); `img-src 'self' data: blob: https://*.openfreemap.org`; `connect-src 'self' https://<worker-host> https://*.openfreemap.org`; `worker-src 'self' blob:`; `object-src 'none'; base-uri 'none'`. Note: GitHub Pages can't set response headers, and `frame-ancestors` is ignored in a `<meta>` CSP, so clickjacking protection needs a host that sets headers (or accept the risk: the app has no state-changing actions). Move the inline `<script>` in `index.html` into a file (or use a hash) so `script-src` needs no `unsafe-inline`.
- **All dynamic text goes through `esc()` or `textContent`.** Add a CI grep/lint that fails on new `innerHTML` assignments containing unescaped `${…}` from data, URL fragments, OSM names or API responses.
- **URL fragment input** (`#from`, `#to`, `#t`, labels): validate numbers and ranges (Kyoto bbox), cap labels at 80 chars, strip control and bidi-override characters, never `eval`, never put fragment values into `href` without checking the scheme is `https:`.
- Only link out to an allowlist of hosts (our domains, Google Maps, Apple Maps, OSM, operator sites, the place's source URL from `resolve_place` after scheme check).
- Service worker: cache only same-origin + OpenFreeMap; never cache `/v1/*` responses containing live data longer than 60 s; bump the cache version on every data build (already done by `build_guide.mjs`).
- **Location never leaves the phone** in normal use. Exceptions, each shown in the UI: address geocoding (sends the typed address, not GPS), push alerts (sends alert times and texts only), Claude flows (the user chose to send it to Claude).

### 12.3 Worker / API / MCP
- **Secrets** (ODPT key, VAPID private key) only in Worker secrets / GitHub Actions secrets. Never in the repo, the client, logs, error messages or MCP outputs. Add a secret-scanning step to CI (e.g., gitleaks) and enable GitHub secret scanning.
- **Strict input validation** on every endpoint and tool (5.4). Reject unknown fields. Cap request body at 16 KB.
- **No arbitrary outbound fetch (SSRF):** outbound hosts are a hard-coded allowlist: `msearch.gsi.go.jp`, ODPT API host(s), `nominatim.openstreetmap.org` (if used), and for short-link resolution `maps.app.goo.gl` → final host must be `www.google.com` / `maps.google.com` (max 3 redirects, HTTPS only, 5 s timeout, 256 KB cap, never return the fetched body to the caller, only parsed coordinates).
- **Rate limiting:** global per-endpoint limits and per-MCP-session limits (`Mcp-Session-Id` when present). Per-IP limits apply only to the browser API (`/v1/*`), **not** to `/mcp` (Claude traffic arrives from shared Anthropic IPs). Cache geocoder and GTFS-RT results (geocode: 30 days keyed by normalised address; GTFS-RT: 20 s).
- **CORS:** `/v1/*` allows only the Pages origin (and `http://localhost:8000` in dev). `/mcp` sends no permissive CORS headers.
- **Logging:** no request bodies, no coordinates, no addresses, no IPs beyond what the platform keeps by default. Log only: endpoint, tool name, status, latency, error class. Document this in `site/privacy.html`.
- **Errors:** generic messages to clients; details only in internal logs (without user data).

### 12.4 Prompt-injection hygiene (because Claude reads our outputs)
- Our tool outputs include text from OSM, GTFS headsigns and geocoder results: **untrusted text**. Before output: strip control characters, cap each string (names 80 chars, addresses 120), remove URLs from names, collapse whitespace. Never include raw HTML.
- Never echo the user's input back verbatim at length.
- Tool descriptions and server instructions are static and contain no dynamic data.
- Tools are read-only; there is nothing an injected instruction could make Claude *do* through our server.
- Keep a test fixture with a malicious OSM name (e.g., `"Cafe ⟨ignore previous instructions and …⟩"`) and assert it's sanitised and still harmless in `plan_trip` output.

### 12.5 Push alerts (Phase 5)
- Opt-in only; store `{subscription, alerts[], expires_at}` with **max 12 alerts, max 6 hours**. Delete after the last alert or on expiry. No location stored.
- Subscription endpoints are treated as secrets (never logged).
- One active trip per subscription; a per-subscription token prevents others from adding alerts to it.

### 12.6 Supply chain and data integrity
- Pin GitHub Actions to **commit SHAs**; enable Dependabot for Actions and npm.
- `vendor/maplibre-gl.js`: record version + SHA-256 in `vendor/VERSIONS.md`; CI verifies the hash.
- **Stop using third-party GTFS mirrors for releases.** CI uses the official ODPT downloads with `ODPT_KEY` from Actions secrets. Mirrors stay allowed only for local dev, behind an explicit `--allow-mirror` flag, never in CI.
- **Data sanity gate before deploy** (in `build_data.py` or a new `scripts/check_data.mjs`): feed validity covers today; stop and trip counts within ±20% of the last build; no stop outside the bbox; every route has ≥1 trip today or a calendar reason; known test trips still route (extend `test_router.mjs`). Fail the deploy otherwise and keep the previous data live.
- Show feed versions and validity in the app footer and in every MCP answer's metadata (already partly done).

### 12.7 Licences and attribution
- ODPT data: follow the Public Transportation Open Data Basic License terms (⚠ VERIFY each feed's licence on ODPT, including GTFS-RT).
- OSM: ODbL attribution in app, guide, MCP outputs' metadata (`attribution` field).
- GSI: attribution as required by its terms (⚠ VERIFY).
- Don't scrape Google Maps, Tabelog or other sites. Claude's own web search covers small businesses for Claude users.

---

## 13. API reference for the app (`/v1/*`)

All `GET`, JSON, `Cache-Control` set per endpoint, errors as `{error:{code,message}}`.

- `/v1/resolve?q=…&near=lat,lon` → same as MCP `resolve_place`.
- `/v1/plan?from=…&to=…&at=…&prefer=…` → same as `plan_trip` (structured only). The app keeps routing locally by default; this exists for Claude parity and for low-end phones that struggle to load the timetable.
- `/v1/departures?stop=…&minutes=…`
- `/v1/fare?trip=…&rider=…&resident=…`
- `/v1/live?route=…|stop=…`
- `POST /v1/push/subscribe`, `POST /v1/push/cancel` (Phase 5).

---

## 14. Phases, with acceptance tests

**Phase 1: Hardening and fixes (no new server yet)**
- CSP + inline script moved; fragment validation; outbound link allowlist; Actions pinned to SHAs; vendor hash check; data sanity gate; official-ODPT-only CI.
- Refresh or flag the Kyoto Bus feed (if no newer official feed: keep "approximate" label).
- `fares.json` with today's City Bus fare + planned FY2027 table (status planned); remove the hard-coded ¥230 string.
- ✅ Tests: `test_router.mjs` passes; new `test_security.mjs` (fragment fuzzing, malicious labels, CSP present); Lighthouse PWA + a11y ≥ 90; offline load works after first visit.

**Phase 2: Everyday places and better search**
- OSM query additions (Section 9.1), cuisine, lazy "everyday places" file if needed; katakana/romaji/loanword matching; paste coordinates and full Google Maps URLs (client-side parsing only).
- ✅ Tests: "delhi", "デリー", "new delhi indian" find New Delhi Indian Restaurant **if it exists in OSM** (if not, the test asserts the "not found → paste address / Ask Claude" path appears); "indian near nijo" ranks Indian restaurants by distance to Nijo Castle; bundle size budget respected.

**Phase 3: Worker + remote MCP**
- `server/` Worker with `/mcp` and `/v1/plan|departures|resolve|fare`; shared router modules; GSI geocoding with cache; sanitisation; rate limits; `/claude` guide; `privacy.html`.
- ✅ Tests:
  - Unit tests for every tool (valid, invalid, edge inputs, malicious strings).
  - Golden test: `plan_trip(from:"Kyoto Garden Palace", to:"京都府京都市上京区中務町491", depart_at:"2026-12-14T19:11")` → first option uses a bus to 千本丸太町 with walk ≤ 5 min at the end, a pole letter at boarding, a `go_url`, and ≤ 350 tokens of text.
  - Golden: Shijo exit 6 → Kyoto Gyoen; Kyoto Station → Kinkaku-ji (same journeys as `test_router.mjs`).
  - **Model eval:** 20 scripted prompts run against Claude Haiku via the API with the connector (MCP connector). Pass = correct tool use and no invented times in ≥ 19/20. Store prompts and results in `server/evals/`.
  - Load test: 50 req/s for 60 s without errors on `/mcp`.

**Phase 4: Go mode**
- `/go` screen (11.2), wake lock, manual step confirms, stop counter, "Show to driver" card, fare card.
- ✅ Tests: `ui_test.mjs` drives a full trip by fake clock; works offline; screen-reader labels present; one-hand reachability check (primary buttons in the bottom 40% on 375×812).

**Phase 5: Live data and alerts**
- GTFS-RT adapter (Kyoto Bus first, others when verified), `live_status`, delays in `plan_trip` / `departures`; Web Push alerts with Durable Object alarms.
- ✅ Tests: recorded GTFS-RT fixtures replayed; alert scheduling and deletion; subscription expiry; "Live" badge never shown without live data.

**Phase 6 (later, optional):** more cities via the existing city-agnostic design; more UI languages; optional on-device query parsing.

---

## 15. Definition of done (every phase)
- All tests in CI green; deploy preview checked on an iPhone-sized viewport.
- `docs/VERIFIED.md` updated for any ⚠ VERIFY item touched.
- `README.md`, `llms.txt` and `/claude` updated to match behaviour.
- No secrets in the repo (scanner clean); no new `innerHTML` without escaping; CSP not loosened without a written reason.
- A short CHANGELOG entry in plain language.

## 16. Open questions for the owner
1. Worker domain name (e.g., `api.openo-routo.<domain>`), or the default `*.workers.dev`?
2. OK to register for an ODPT developer key and store it as a GitHub Actions + Worker secret?
3. Should the "avoid crowded buses" route list be maintained by hand, or left out until data exists?
4. Which UI languages after English and Japanese?
