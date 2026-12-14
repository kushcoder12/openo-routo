# What was checked, against which source, and when

Every ⚠ VERIFY item from `docs/SPEC-v2.md` that a phase touches is recorded here: what the
official source says, the URL, and the date it was read. "Not verified" means exactly that: the
app must not present it as fact.

## Phase 1 (checked 2026-12-14, Kyoto)

### Fares — Kyoto City Bus (京都市バス)

| Fact | Status | Source |
|---|---|---|
| Uniform-zone fare (均一運賃区間): adult **¥230**, child **¥120** | ✅ verified | [定期券以外の運賃（市バス）](https://www.city.kyoto.lg.jp/kotsu/page/0000240682.html), page dated 2026-11-10 |
| Outside the uniform zone (調整区間, e.g. Rakusai): route-by-route tables; child = half of adult | ✅ verified (tables are PDFs; the app uses the feed's per-stop fares instead) | [市バス調整区間普通運賃](https://www.city.kyoto.lg.jp/kotsu/page/0000090842.html) |
| GTFS feed (Kyoto_City_Bus_GTFS_2026_0009_01) fare tables: 18 prices, ¥230 uniform, ¥500 tourist express, distance fares on 33 routes; every boardable stop pair on every route has a fare | ✅ checked by `build_data.py` | feed `fare_attributes.txt` / `fare_rules.txt` |
| Tourist express EX100 / EX101: adult ¥500 (child ¥250), board by the **front** door, pay when boarding | ✅ verified | [市バスの乗りかた](https://www2.city.kyoto.lg.jp/kotsu/webguide/ja/bus/howtoride_bus.html) |
| Ordinary routes: board by the **rear** door, get off at the front, **pay when getting off** (some buses board at the front) | ✅ verified | [市バスの乗り方](https://www.city.kyoto.lg.jp/kotsu/page/0000324695.html) (2024-12-01), [howtoride_bus.html](https://www2.city.kyoto.lg.jp/kotsu/webguide/ja/bus/howtoride_bus.html) |
| Fare box gives change for coins and **¥1,000 notes**; ¥2,000 / ¥5,000 / ¥10,000 notes can't be used or changed on board | ✅ verified | same two pages + [howtoride_bus_1_0.html](https://www2.city.kyoto.lg.jp/kotsu/webguide/ja/bus/howtoride_bus_1_0.html) |
| On numbered-ticket buses (整理券車): take a 整理券 when boarding; without one you pay the fare from the first stop; with an IC card, touch on boarding too | ✅ verified | [市バスの乗り方](https://www.city.kyoto.lg.jp/kotsu/page/0000324695.html) |
| Front-door boarding (前乗り後降り) coming to 60 uniform-fare routes; work starts FY2026, target end of FY2028 (Mar 2029) | ✅ verified | [市バスの「前乗り後降り方式」の導入](https://www.city.kyoto.lg.jp/kotsu/page/0000349533.html) (2026-01-29) |
| IC cards accepted on bus and subway: PiTaPa, ICOCA, Kitaca, PASMO, Suica, manaca, TOICA, はやかけん, nimoca, SUGOCA | ✅ verified | [ICカード](https://www.city.kyoto.lg.jp/kotsu/page/0000214550.html) (2023-04-01) |
| **Planned two-tier fare (市民優先価格)**: residents ¥200, non-residents ¥360, uniform zone, during FY2027. Passed by the city council 2026-12-08; needs national (MLIT) approval; **no start date** | ✅ verified in news reports; ❌ no official start date, so stored as `status: "planned"`, `effective_from: null` and **not applied** to any fare | [Yahoo!ニュース / YTV](https://news.yahoo.co.jp/articles/df2c082bba119739d9a07c69f9e26691e9f8518c), [J-CAST](https://www.j-cast.com/2026/12/10519748.html?p=all). None of the kotsu fare pages mention it yet. |

### Fares — Kyoto Municipal Subway (京都市営地下鉄)

| Fact | Status | Source |
|---|---|---|
| Adult 1–5区: **¥220 / 260 / 290 / 330 / 360**; child ¥110 / 130 / 150 / 170 / 180 | ✅ verified; identical to the feed's `fare_attributes.txt` (checked on every build by `build_data.py`) | [定期券以外の運賃（地下鉄）](https://www.city.kyoto.lg.jp/kotsu/page/0000240757.html), page dated 2026-11-10 |
| One fare from entry station to exit station, also across the Karasuma ↔ Tozai change at Karasuma Oike | ✅ from the feed: fare rules are station-to-station across both lines; the two Karasuma Oike stations have no fare between them | feed `fare_rules.txt` (990 rules) |

### Fares — Kyoto Bus (京都バス)

| Fact | Status | Source |
|---|---|---|
| Distance-based fares, 81 prices, from the feed | ✅ from the (expired, Aug–Sep 2026) feed; shown with "older fare table" note | feed `fare_rules.txt` |
| Boarding door / payment rules | ❌ **not verified**: the app only says "fares depend on how far you ride; check the fare display at the front of the bus" | — |

### Passes (stored in `fares.json`, not yet shown in the UI)

| Fact | Status | Source |
|---|---|---|
| Subway & Bus 1-day pass (地下鉄・バス1日券): adult ¥1,100, child ¥550 | ✅ verified | [地下鉄・バス1日券](https://www.city.kyoto.lg.jp/kotsu/page/0000028378.html) (2024-04-01) |
| Subway 1-day pass (地下鉄1日券): adult ¥800, child ¥400 | ✅ verified | [地下鉄1日券](https://www.city.kyoto.lg.jp/kotsu/page/0000028376.html) (2024-04-01) |
| Bus-only 1-day pass | Discontinued 2023-09-30 | [お得な乗車券](https://www.city.kyoto.lg.jp/kotsu/page/0000019521.html) |
| Subway ↔ bus transfer discounts | ❌ not checked: the app's totals add up the rides and say "no transfer discounts applied" | — |

### Timetable feeds and licence

| Fact | Status | Source |
|---|---|---|
| Licence of all three feeds: **Public Transportation Open Data Basic License** (公共交通オープンデータ基本ライセンス) plus "specific terms of use" | ✅ licence name verified on each CKAN dataset page; ❌ the full terms at developer.odpt.org/terms render only with JavaScript and were **not read**. Attribution in the app/guide follows the operators' names. | [City Bus](https://ckan.odpt.org/dataset/kyoto_municipal_transportation_kyoto_city_bus_gtfs), [Subway](https://ckan.odpt.org/dataset/kyoto_municipal_transportation_kyoto_city_subway_gtfs), [Kyoto Bus](https://ckan.odpt.org/dataset/kyoto_bus_all_lines), [terms](https://developer.odpt.org/terms) |
| Official download URLs: `https://api.odpt.org/api/v4/files/odpt/{KyotoMunicipalTransportation/Kyoto_City_Bus_GTFS, KyotoMunicipalTransportation/Kyoto_City_Subway_GTFS, KyotoBus/AllLines}.zip?date=YYYYMMDD&acl:consumerKey=…` — need a free ODPT key | ✅ from the CKAN resource pages | same pages |
| Newest official files today: Subway **20260703**, City Bus **20261201**, Kyoto Bus **20261205** (Kyoto Bus publishes updates every 1–2 weeks) | ✅ | same pages |
| **Data in the repo**: Subway 20260314, City Bus 2026_0009_01 (valid 2026-07-29 → 2027-03-31), Kyoto Bus 20260803_20260930 (**expired**) — built from public GitHub mirrors (smartfoloo/shippe, smartfoloo/buslab) of the official feeds, before v2 | ⚠️ **mirror data**; newer official files exist for all three. `check_data.mjs` warns until 2027-01-31, then blocks deploys. Kyoto Bus stays labelled "approximate" (policy exception until 2027-01-31). | `site/data/build-info.json`, `scripts/data_policy.json` |

To replace the mirror data: register a free key at https://developer.odpt.org/, store it as the
`ODPT_KEY` Actions secret, and run the "Refresh timetables" workflow (or run
`ODPT_KEY=… scripts/fetch_data.sh` locally). Waiting on the owner (SPEC-v2 §16 question 2).

### Web platform

| Fact | Status | Source |
|---|---|---|
| Lighthouse no longer has a "PWA" category (removed in Lighthouse 12) | ✅ | Lighthouse 12.0 release notes, https://github.com/GoogleChrome/lighthouse/releases/tag/v12.0.0 |
| Replacement: manifest + icons + offline checks in `test_security.mjs`; real offline reload in `ui_test.mjs` | ✅ | — |
| Lighthouse 13.8.0 on the local build (mobile): **Accessibility 100, Best practices 100** (Performance 34 on a throttled local server without compression; not a Phase 1 criterion) | ✅ 2026-12-14 | `npx lighthouse@13.8.0` |
| `frame-ancestors` is ignored in a `<meta>` CSP, and GitHub Pages can't send headers | Accepted risk (the app has no state-changing actions), as SPEC-v2 §12.2 says | — |
| MapLibre GL JS 5.24.1 runs under `script-src 'self'; style-src 'self'; worker-src 'self' blob:; child-src blob:; img-src … data: blob:` with **no** `unsafe-inline` / `unsafe-eval` | ✅ zero CSP violations in headless Chrome (`ui_test.mjs`) | — |
| Vendored MapLibre files are byte-identical to npm `maplibre-gl@5.24.1` | ✅ | `site/vendor/VERSIONS.md` |
| GitHub Actions tags → commit SHAs (checkout v7.0.1, setup-node v7.2.0, configure-pages v6.0.0, upload-pages-artifact v5.0.0, deploy-pages v5.0.1); gitleaks v8.30.1 binary SHA-256 from its release checksums | ✅ via the GitHub API | `.github/workflows/*.yml` |

### Deliberate deviation from the spec

- **Kyoto bounding box** is 34.86–**35.30** N (spec: 35.16), 135.58–135.90 E. Kyoto Bus serves
  57 real stops north of 35.16 N (Hanase, Hirogawara, up to 35.266 N); the spec's box would have
  made the data gate fail and share links to those stops invalid. Same box in
  `site/js/fragment.js`, `scripts/build_data.py` (checked equal by `check_data.mjs`).
