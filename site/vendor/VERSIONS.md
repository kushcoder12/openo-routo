# Vendored files

Every file in this folder, with its exact version and SHA-256. CI (`scripts/check_vendor.mjs`)
fails if a file changes, is added, or is removed without updating this table.

| File | Package | Version | Source | SHA-256 |
|---|---|---|---|---|
| maplibre-gl.js | maplibre-gl | 5.24.1 | npm `maplibre-gl@5.24.1` → `dist/maplibre-gl.js` | a9c9e2aa36d4d5b63b131f27c1272f1a28883eeecc0eddd1e0dbfae4033bc7c9 |
| maplibre-gl.css | maplibre-gl | 5.24.1 | npm `maplibre-gl@5.24.1` → `dist/maplibre-gl.css` | ab1e70d59ec40465bae7e7030da2f3ccf28133fd502e62bd598eefbadfd7a732 |
| maplibre-LICENSE.txt | maplibre-gl | 5.24.1 | npm `maplibre-gl@5.24.1` → `LICENSE.txt` (BSD-3-Clause) | ee5fc05a0677eaf69601d2c7db0d9ecd6cc27c3abc1d0733bc9ed34707cf8ef2 |

npm tarball integrity of `maplibre-gl@5.24.1`:
`sha512-HyiYBwtsbk3L1n1EPLJHWqdoyMiF80n7tEYXFZyu2m1TjvaNx6KMLiFeDdmszt1/mq2zvsR1TJuX/NMu5BonXQ==`
(checked 2026-12-14: the three files above are byte-identical to the files in that tarball).

To update: `npm pack maplibre-gl@<version>`, copy the three files, update this table, and run
`node scripts/check_vendor.mjs`.
