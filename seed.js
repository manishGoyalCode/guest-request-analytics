// Sends simulated guest-browser traffic to server.js so Kibana has varied data.
// Uses X-Forwarded-For with real public IPs (well-known DNS/ISP ranges) so the
// GeoIP pipeline resolves countries/cities. Tagged ?source=simulated.
//
//   node seed.js [count=150]

const N = Number(process.argv[2] || 150);
const BASE = process.env.BASE || "http://localhost:3000";

const IPS = [
  "8.8.8.8", "1.1.1.1", "9.9.9.9", "208.67.222.222", // US
  "49.44.0.10", "103.21.244.10", "117.192.0.5", "59.144.0.10", // India
  "81.2.69.142", "2.125.160.216", // UK
  "85.214.132.117", "91.198.174.192", // Germany
  "133.242.0.5", "1.0.16.5", // Japan
  "177.0.0.5", "200.160.2.3", // Brazil
  "203.2.218.214", "1.120.0.5", // Australia
  "41.0.0.5", "196.1.0.5", // Africa
  "77.88.55.60", "185.15.59.224", "212.58.244.20", "24.48.0.1", "142.250.183.14",
];

const BROWSERS = [
  { ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", ch: '"Chromium";v="131", "Google Chrome";v="131"', plat: '"macOS"', mob: "?0", screen: [1512, 982], dpr: 2, touch: 0 },
  { ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0", ch: '"Chromium";v="131", "Microsoft Edge";v="131"', plat: '"Windows"', mob: "?0", screen: [1920, 1080], dpr: 1, touch: 0 },
  { ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0", plat: null, mob: null, screen: [1366, 768], dpr: 1, touch: 0 },
  { ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", plat: null, mob: null, screen: [393, 852], dpr: 3, touch: 5 },
  { ua: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36", ch: '"Chromium";v="131", "Google Chrome";v="131"', plat: '"Android"', mob: "?1", screen: [412, 915], dpr: 2.625, touch: 5 },
  { ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", plat: null, mob: null, screen: [1440, 900], dpr: 2, touch: 0 },
  { ua: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36", ch: '"Chromium";v="130", "Google Chrome";v="130"', plat: '"Linux"', mob: "?0", screen: [2560, 1440], dpr: 1, touch: 0 },
];

const LANGS = [["en-US", "en"], ["en-IN", "hi", "en"], ["en-GB", "en"], ["de-DE", "de", "en"], ["ja-JP", "ja"], ["pt-BR", "pt", "en"], ["fr-FR", "fr", "en"]];
const TZ = ["America/New_York", "Asia/Kolkata", "Europe/London", "Europe/Berlin", "Asia/Tokyo", "America/Sao_Paulo", "Australia/Sydney"];
const REFERERS = [null, null, "https://www.google.com/", "https://t.co/", "https://www.linkedin.com/", "https://news.ycombinator.com/"];
const PATHS = ["/dump", "/dump?utm_source=google", "/dump?utm_source=twitter&utm_campaign=launch", "/dump?ref=newsletter"];
const NET = ["4g", "4g", "4g", "3g", null];
const pick = (a) => a[Math.floor(Math.random() * a.length)];

async function one() {
  const b = pick(BROWSERS), langs = pick(LANGS), ref = pick(REFERERS);
  const headers = {
    "Content-Type": "application/json",
    "User-Agent": b.ua,
    "X-Forwarded-For": pick(IPS),
    "Accept-Language": langs.map((l, i) => (i ? `${l};q=${(1 - i * 0.1).toFixed(1)}` : l)).join(","),
    "Accept-Encoding": "gzip, deflate, br, zstd",
    "Sec-Fetch-Site": ref ? "cross-site" : "none",
    "Sec-Fetch-Mode": "cors",
    "Sec-Fetch-Dest": "empty",
    ...(ref && { Referer: ref }),
    ...(b.ch && { "sec-ch-ua": b.ch, "sec-ch-ua-mobile": b.mob, "sec-ch-ua-platform": b.plat }),
    ...(Math.random() < 0.15 && { DNT: "1" }),
    ...(Math.random() < 0.4 && { Cookie: "_ga=GA1.1.x; visitor_id=abc" }),
  };
  const body = {
    timezone: pick(TZ), timezoneOffsetMin: 0, languages: langs, locale: langs[0],
    hardwareConcurrency: pick([4, 8, 8, 10, 12, 16]), deviceMemoryGB: b.ch ? pick([4, 8, 8]) : null,
    maxTouchPoints: b.touch, screen: { width: b.screen[0], height: b.screen[1], colorDepth: 24 },
    window: { devicePixelRatio: b.dpr }, connection: b.ch ? { effectiveType: pick(NET) } : null,
    prefersDark: Math.random() < 0.45, webdriver: false,
  };
  const p = pick(PATHS);
  const url = `${BASE}${p}${p.includes("?") ? "&" : "?"}source=simulated`;
  const r = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  return (await r.json()).elasticsearch?.indexed;
}

(async () => {
  let ok = 0;
  for (let i = 0; i < N; i++) if (await one()) ok++;
  console.log(`Indexed ${ok}/${N} simulated requests`);

  // Spread simulated docs over the last 7 days so time-series charts are meaningful.
  const ES = process.env.ES_URL || "http://127.0.0.1:9200";
  const r = await fetch(`${ES}/request-dumps/_update_by_query?refresh=true&conflicts=proceed`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: { term: { "request.query.source": "simulated" } },
      script: { lang: "painless", source: "ctx._source.receivedAt = Instant.ofEpochMilli(System.currentTimeMillis() - (long)(Math.random() * 7L*24*3600*1000)).toString();" },
    }),
  });
  console.log(`Back-dated ${(await r.json()).updated} simulated docs across the last 7 days`);
})();
