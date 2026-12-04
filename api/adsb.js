// Vercel Serverless Function (AWS IP Pool) -> /api/adsb
// Features: 18s in-memory cache, adsb.lol primary + adsb.fi fallback, real 429 cooldown guard.

const memCache = new Map();
let lolCooldownUntil = 0;

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "public, s-maxage=15, stale-while-revalidate=15");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  const q = req.query || {};
  const lat = Number(q.lat || "42.93").toFixed(2);
  const lon = Number(q.lon || "-71.44").toFixed(2);
  const dist = Math.max(5, Math.min(60, Math.round(Number(q.dist || "15"))));
  const ttlMs = Math.max(15, Math.min(60, Math.round(Number(q.ttl || "18")))) * 1000;

  const key = `${lat}/${lon}/${dist}`;
  const now = Date.now();
  const cached = memCache.get(key);

  if (cached && (now - cached.ts) < ttlMs) {
    res.setHeader("X-Cache", "HIT");
    return res.status(200).send(cached.body);
  }

  const sources = [];
  if (now >= lolCooldownUntil) {
    sources.push({ name: "adsb.lol", url: `https://api.adsb.lol/v2/point/${lat}/${lon}/${dist}` });
  }
  sources.push({ name: "adsb.fi", url: `https://opendata.adsb.fi/api/v3/lat/${lat}/lon/${lon}/dist/${dist}` });

  const errors = [];
  for (const src of sources) {
    try {
      const resp = await fetch(src.url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; MatrixDisplayWeb/1.0)",
          "Accept": "application/json",
        },
      });
      if (resp.ok) {
        const data = await resp.json();
        const ac = data.ac || data.aircraft || [];
        const body = JSON.stringify({
          source: src.name,
          count: ac.length,
          stale: false,
          ts: now,
          ac,
        });
        memCache.set(key, { ts: now, body, count: ac.length, source: src.name, ac });
        res.setHeader("X-Cache", "MISS");
        return res.status(200).send(body);
      }
      if (src.name === "adsb.lol" && resp.status === 429) {
        lolCooldownUntil = now + 35000;
      }
      errors.push(`${src.name}: HTTP ${resp.status}`);
    } catch (e) {
      errors.push(`${src.name}: ${e.message}`);
    }
  }

  if (cached && (now - cached.ts) < 300000) {
    res.setHeader("X-Cache", "STALE");
    return res.status(200).json({
      source: cached.source,
      count: cached.count,
      stale: true,
      error: errors.join(", "),
      ts: cached.ts,
      ac: cached.ac,
    });
  }

  return res.status(502).json({ source: "none", error: errors.join(", ") });
}
