// openo routo — place search that tolerates romaji spelling variants
// ("shoji" ~ "Shijō", "kinkakuji" ~ "Kinkaku-ji"), Japanese input, and exit numbers.

export function norm(s) {
  if (!s) return "";
  let out = "";
  for (const ch of String(s).toLowerCase()) {
    out += ch.charCodeAt(0) < 0x3000 ? ch.normalize("NFKD").replace(/[̀-ͯ]/g, "") : ch.normalize("NFKC");
  }
  return out
    .replace(/[^a-z0-9぀-ヿ㐀-鿿々]+/g, "")
    .replace(/ou/g, "o").replace(/oo/g, "o").replace(/uu/g, "u").replace(/aa/g, "a");
}
const words = (s) => String(s || "").split(/[\s,;()\[\]/・·~\-→]+/).map(norm).filter(Boolean);
// consonant skeleton: catches vowel mix-ups like "shoji" vs "shijo"
const skel = (w) => w.replace(/[aeiouy]/g, "").replace(/(.)\1+/g, "$1");

function dl(a, b, max) {
  // Damerau–Levenshtein with an early exit
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d = [];
  for (let i = 0; i <= a.length; i++) { d[i] = [i]; }
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      rowMin = Math.min(rowMin, d[i][j]);
    }
    if (rowMin > max) return max + 1;
  }
  return d[a.length][b.length];
}

export const KIND = {
  station: { icon: "🚇", label: "Subway station", w: 14 },
  exit: { icon: "🚪", label: "Subway exit", w: 5 },
  stop: { icon: "🚌", label: "Bus stop", w: 8 },
  rail: { icon: "🚆", label: "Train station (other railway)", w: 8 },
  sight: { icon: "📍", label: "Sight", w: 6 },
  temple: { icon: "⛩️", label: "Temple", w: 5 },
  shrine: { icon: "⛩️", label: "Shrine", w: 5 },
  park: { icon: "🌳", label: "Park / garden", w: 5 },
  museum: { icon: "🏛️", label: "Museum", w: 5 },
  shop: { icon: "🛍️", label: "Shopping", w: 4 },
  street: { icon: "🚶", label: "Street", w: 4 },
  hotel: { icon: "🏨", label: "Hotel / stay", w: 3 },
  facility: { icon: "🏢", label: "Place", w: 2 },
  busterminal: { icon: "🚏", label: "Bus terminal", w: 4 },
  area: { icon: "🏘️", label: "Neighbourhood", w: 0 },
  gps: { icon: "📍", label: "Your location", w: 0 },
  map: { icon: "📌", label: "Point on map", w: 0 },
};

export function buildIndex(net, places) {
  const items = [];
  const add = (it, names) => {
    const all = names.filter(Boolean);
    it.keys = [...new Set(all.map(norm).filter(Boolean))];
    it.words = [...new Set(all.flatMap(words))];
    it.skels = it.words.filter((w) => w.length >= 4 && /^[a-z]+$/.test(w)).map(skel).filter((s) => s.length >= 3);
    items.push(it);
  };
  net.stations.forEach((st) => {
    const lines = st.lines.map((l) => (l === "KAR" ? "Karasuma Line" : l === "TOZ" ? "Tozai Line" : l)).join(" · ");
    add({ kind: "station", title: `${st.en} Station`, sub: `${st.ja}駅 · ${st.code} · ${lines}`, lat: st.lat, lon: st.lon, station: st.i, imp: 10 },
      [st.en, st.ja, st.ja + "駅", st.rom, st.kana, st.code, st.en + " station"]);
    st.exits.forEach((e) => {
      add({ kind: "exit", title: `${st.en} Station · Exit ${e.no}`, sub: `${e.en || e.ja} · ${st.ja} ${e.no}番出入口`, lat: e.lat, lon: e.lon, station: st.i, exitNo: e.no, imp: 2,
        stationKeys: [st.en, st.ja, st.rom].map(norm).filter(Boolean) },
        [st.en + " exit " + e.no, st.ja + e.no + "番出口", st.ja + e.no + "番出入口", st.rom + " " + e.no, e.en, e.ja]);
    });
  });
  net.groups.forEach((g, gi) => {
    const codes = g.stops.map((s) => net.stops[s].code).filter(Boolean);
    add({ kind: "stop", title: g.en || g.ja, sub: `${g.ja} · bus stop${codes.length ? " · poles " + [...new Set(codes)].sort().join(" ") : ""}${g.note ? " (" + g.note + ")" : ""}`,
      lat: g.lat, lon: g.lon, group: gi, imp: 3 + Math.min(4, g.stops.length) },
    [g.en, g.ja]);
  });
  places.forEach((p) => {
    const [cat, en, ja, lat, lon, alias, imp, extra] = p;
    const K = KIND[cat] || KIND.sight;
    const aliasList = alias ? alias.split(/;\s*/) : [];
    const title = en || aliasList[0] || ja;
    const subBits = [ja !== title ? ja : "", K.label, extra].filter(Boolean);
    add({ kind: cat, title, sub: subBits.join(" · "), lat, lon, imp, extra }, [en, ja, ...aliasList]);
  });
  return items;
}

const EXIT_RE = /^(.*?)(?:\s*(?:exit|ex\.?|deguchi|出口|出入口|no\.?|#))?\s*(\d{1,2}(?:-\d)?)\s*(?:番出口|番出入口|番|号)?\s*$/i;

export function search(items, query, limit = 12) {
  const q = norm(query);
  if (!q) return [];
  const qWords = words(query).filter((w) => !["station", "eki", "the", "to", "near", "kyoto"].includes(w) || words(query).length === 1);
  const allWords = words(query);
  const exitM = query.match(EXIT_RE);
  const exitNo = exitM && exitM[1].trim() ? exitM[2] : null;
  const exitBase = exitNo ? norm(exitM[1].replace(/\b(exit|station|eki)\b/gi, "")) : null;

  const scored = [];
  for (const it of items) {
    let s = 0;
    for (const k of it.keys) {
      if (k === q) s = Math.max(s, 100);
      else if (k.startsWith(q)) s = Math.max(s, 88 - Math.min(10, (k.length - q.length) * 0.3));
      else if (q.length >= 2 && k.includes(q)) s = Math.max(s, 70);
    }
    if (s < 65 && allWords.length > 1) {
      const joined = it.keys.join(" ");
      if (allWords.every((w) => joined.includes(w))) s = Math.max(s, 66);
    }
    if (s < 60 && qWords.length) {
      // fuzzy, word by word
      let hit = 0;
      for (const w of qWords) {
        const tol = w.length >= 8 ? 2 : w.length >= 4 ? 1 : 0;
        let ok = false;
        for (const iw of it.words) {
          if (iw.startsWith(w) || (w.length >= 3 && iw.includes(w))) { ok = true; break; }
          if (tol && dl(w, iw.slice(0, w.length + 1), tol) <= tol) { ok = true; break; }
          if (tol && dl(w, iw, tol) <= tol) { ok = true; break; }
        }
        if (!ok && w.length >= 4 && /^[a-z]+$/.test(w)) {
          const sk = skel(w);
          if (sk.length >= 3 && it.skels.some((x) => x === sk || x.startsWith(sk))) ok = true;
        }
        if (ok) hit++;
      }
      if (hit) s = Math.max(s, (hit / qWords.length) * (it.kind === "station" ? 80 : 55));
    }
    if (exitNo && it.kind === "exit" && it.exitNo === exitNo && exitBase) {
      const latin = /^[a-z0-9]+$/.test(exitBase);
      const tol = exitBase.length >= 7 ? 2 : 1;
      const st = it.stationKeys.some((k) => k.startsWith(exitBase) ||
        (latin && (dl(exitBase, k.slice(0, exitBase.length), tol) <= tol ||
          (exitBase.length >= 4 && skel(exitBase) === skel(k)))));
      if (st) s = Math.max(s, 120);
    }
    if (it.kind === "exit" && !exitNo && s < 100) s *= 0.6; // exits only when asked for
    if (s <= 0) continue;
    scored.push({ it, score: s + it.imp * 1.6 + (KIND[it.kind]?.w || 0) });
  }
  scored.sort((a, b) => b.score - a.score);
  const out = [], seen = new Set();
  for (const { it } of scored) {
    const key = it.kind + it.title + Math.round(it.lat * 500) + Math.round(it.lon * 500);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(it);
    if (out.length >= limit) break;
  }
  return out;
}

export function nearestPlaces(items, lat, lon, kinds, maxM, haversine, limit = 8) {
  return items
    .filter((it) => kinds.includes(it.kind))
    .map((it) => ({ it, m: haversine(lat, lon, it.lat, it.lon) }))
    .filter((x) => x.m <= maxM)
    .sort((a, b) => a.m - b.m)
    .slice(0, limit);
}
