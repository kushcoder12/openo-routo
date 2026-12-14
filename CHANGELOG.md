# Changelog

## 2026-12-14 — v2 Phase 1: hardening, fares, data checks

**For people using the app**
- **Fares.** Every route option now shows its fare, and each step shows the fare of that ride and
  how to pay: City Bus ¥230 in the central zone, distance fares outside it, subway ¥220–¥360
  (one fare for a trip, even when changing lines), Kyoto Bus by distance. The fares come from
  the operators' official fare tables and were checked against the official fare pages. The old
  hard-coded “flat ¥230” tip is gone.
- Bus tips are now exact: rear door in, front door out, pay when you get off; change is given for
  coins and ¥1,000 notes only; on distance-fare routes take a numbered ticket (整理券) or touch your
  IC card when boarding; tourist express EX100/EX101 boards at the front and you pay first.
- The footer mentions the planned FY2027 two-tier City Bus fare (residents ¥200, visitors ¥360).
  No start date has been announced, so it does not change any fare yet.
- Share links are checked: points outside the Kyoto area or impossible dates are ignored, with a
  short message. Old share links still work.
- Small fixes: fare and times no longer wrap on narrow phones; route cards open with the keyboard;
  bigger touch target for the map credits.

**Security and reliability (no visible change)**
- Strict Content-Security-Policy on the app and on all 1,458 guide pages; the inline script moved
  to `js/theme-init.js`; no inline styles anywhere.
- All HTML is built by one small module (`html.js`) that escapes everything; outbound links only
  to an allowlist; labels from links, OpenStreetMap and timetables are cleaned (no control or bidi
  characters, no URLs, max 80 characters). A lint fails CI if HTML is written anywhere else.
- CI: Actions pinned to commit SHAs with Dependabot, gitleaks secret scan, vendored MapLibre
  checked by SHA-256, security tests (5,000 fuzzed share links, malicious labels, CSP), router
  tests that assert real trips and fares, and a data sanity gate that blocks deploys with
  expired or broken data.
- Data downloads now use only the official ODPT files (needs a free key); mirrors are allowed
  only for local experiments and refused in CI. A weekly refresh workflow is ready and runs once
  an `ODPT_KEY` secret is added. The timetables currently in the repo are still the mirror copies
  (see `docs/VERIFIED.md`).
- New: `docs/SPEC-v2.md` (the plan), `docs/VERIFIED.md` (what was checked, with sources),
  `site/data/fares.json`, `site/data/build-info.json`.

## 2026-12-14 — v0

First version: offline Kyoto subway and bus route finder with exits, bus poles, nearby
departures, a static text guide and `llms.txt`.
