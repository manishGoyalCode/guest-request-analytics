// Zero-dependency server that dumps everything we can learn about an incoming
// (guest / not-logged-in) browser request as JSON.
//
//   node server.js        -> open http://localhost:3000
//
// Routes:
//   GET  /          -> HTML page; also POSTs browser-only info (JS side) to /dump
//   GET  /dump      -> JSON of everything the SERVER sees from the raw request
//   POST /dump      -> same, plus whatever the browser JS sent in the body

const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const OUT_FILE = path.join(__dirname, "request-dump.json");
const ES_URL = process.env.ES_URL || "http://127.0.0.1:9200";
const ES_INDEX = process.env.ES_INDEX || "request-dumps"; // has default_pipeline = request-enrich (GeoIP + UA)

async function indexToElastic(doc) {
  try {
    const r = await fetch(`${ES_URL}/${ES_INDEX}/_doc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(doc),
    });
    const j = await r.json();
    return r.ok ? { indexed: true, id: j._id } : { indexed: false, error: j.error?.reason || j };
  } catch (e) {
    return { indexed: false, error: e.message };
  }
}

// Promote the most useful browser-JS fields to typed top-level fields so Kibana can chart them.
function clientFields(body) {
  if (!body || typeof body !== "object") return null;
  const s = body.screen || {};
  return {
    timezone: body.timezone ?? null,
    timezoneOffsetMin: body.timezoneOffsetMin ?? null,
    locale: body.locale ?? null,
    languages: body.languages ?? null,
    platform: body.platform ?? null,
    hardwareConcurrency: body.hardwareConcurrency ?? null,
    deviceMemoryGB: body.deviceMemoryGB ?? null,
    maxTouchPoints: body.maxTouchPoints ?? null,
    screenWidth: s.width ?? null,
    screenHeight: s.height ?? null,
    screenResolution: s.width ? `${s.width}x${s.height}` : null,
    devicePixelRatio: body.window?.devicePixelRatio ?? null,
    connectionType: body.connection?.effectiveType ?? null,
    prefersDark: body.prefersDark ?? null,
    webdriver: body.webdriver ?? null,
  };
}

// Ask the browser to send extra User-Agent Client Hints on later requests.
const ACCEPT_CH = [
  "Sec-CH-UA", "Sec-CH-UA-Mobile", "Sec-CH-UA-Platform",
  "Sec-CH-UA-Platform-Version", "Sec-CH-UA-Arch", "Sec-CH-UA-Bitness",
  "Sec-CH-UA-Model", "Sec-CH-UA-Full-Version-List",
  "Sec-CH-Prefers-Color-Scheme", "Sec-CH-Prefers-Reduced-Motion",
  "Device-Memory", "DPR", "Viewport-Width", "Downlink", "ECT", "RTT", "Save-Data",
].join(", ");

function parseCookies(header = "") {
  return Object.fromEntries(
    header.split(";").map((c) => c.trim()).filter(Boolean).map((c) => {
      const i = c.indexOf("=");
      return [c.slice(0, i), decodeURIComponent(c.slice(i + 1))];
    })
  );
}

function parseAcceptLanguage(header = "") {
  return header.split(",").filter(Boolean).map((part) => {
    const [lang, q] = part.trim().split(";q=");
    return { lang, q: q ? Number(q) : 1 };
  });
}

// Real client IP: behind a proxy/CDN it's in these headers, otherwise the socket.
function resolveClientIp(req) {
  const h = req.headers;
  const xff = h["x-forwarded-for"];
  return (
    h["cf-connecting-ip"] ||
    h["true-client-ip"] ||
    h["x-real-ip"] ||
    (xff && xff.split(",")[0].trim()) ||
    req.socket.remoteAddress
  );
}

// Region/geo is NOT part of HTTP. It only shows up if a CDN/edge adds it.
function geoFromHeaders(h) {
  const pick = (...keys) => keys.map((k) => h[k]).find(Boolean) || null;
  return {
    country: pick("cf-ipcountry", "x-vercel-ip-country", "cloudfront-viewer-country", "x-appengine-country", "x-country-code"),
    region: pick("x-vercel-ip-country-region", "cloudfront-viewer-country-region", "x-appengine-region"),
    city: pick("x-vercel-ip-city", "cloudfront-viewer-city", "x-appengine-city"),
    latLong: pick("x-vercel-ip-latitude", "x-appengine-citylatlong", "cloudfront-viewer-latitude"),
    timezone: pick("x-vercel-ip-timezone", "cloudfront-viewer-time-zone"),
    note: "Only filled when behind a CDN (Cloudflare/Vercel/CloudFront/GAE). Otherwise use a GeoIP DB (e.g. MaxMind) on the IP.",
  };
}

function buildServerDump(req, body) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const s = req.socket;
  const h = req.headers;

  return {
    receivedAt: new Date().toISOString(),

    request: {
      method: req.method,
      httpVersion: req.httpVersion,
      rawUrl: req.url,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      host: h.host,
      protocol: s.encrypted ? "https" : (h["x-forwarded-proto"] || "http"),
    },

    network: {
      clientIp: resolveClientIp(req),
      socketRemoteAddress: s.remoteAddress,
      socketRemotePort: s.remotePort,
      socketFamily: s.remoteFamily,
      serverLocalAddress: s.localAddress,
      serverLocalPort: s.localPort,
      forwardedFor: h["x-forwarded-for"] || null,
      forwarded: h["forwarded"] || null,
      tls: s.encrypted ? { protocol: s.getProtocol?.(), cipher: s.getCipher?.() } : null,
    },

    geo: geoFromHeaders(h),

    browser: {
      userAgent: h["user-agent"] || null,
      clientHints: {
        brands: h["sec-ch-ua"] || null,
        mobile: h["sec-ch-ua-mobile"] || null,
        platform: h["sec-ch-ua-platform"] || null,
        platformVersion: h["sec-ch-ua-platform-version"] || null,
        arch: h["sec-ch-ua-arch"] || null,
        bitness: h["sec-ch-ua-bitness"] || null,
        model: h["sec-ch-ua-model"] || null,
        fullVersionList: h["sec-ch-ua-full-version-list"] || null,
        prefersColorScheme: h["sec-ch-prefers-color-scheme"] || null,
        deviceMemoryGB: h["device-memory"] || null,
        dpr: h["dpr"] || null,
        viewportWidth: h["viewport-width"] || null,
        network: { downlink: h["downlink"] || null, ect: h["ect"] || null, rtt: h["rtt"] || null, saveData: h["save-data"] || null },
      },
      acceptLanguage: parseAcceptLanguage(h["accept-language"]),
      primaryLanguage: parseAcceptLanguage(h["accept-language"])[0]?.lang || null,
      accept: h["accept"] || null,
      acceptEncoding: h["accept-encoding"] || null,
      doNotTrack: h["dnt"] || null,
      globalPrivacyControl: h["sec-gpc"] || null,
    },

    fetchMetadata: {
      site: h["sec-fetch-site"] || null,   // same-origin / cross-site / none (typed URL)
      mode: h["sec-fetch-mode"] || null,   // navigate / cors / no-cors
      dest: h["sec-fetch-dest"] || null,   // document / image / script / empty
      user: h["sec-fetch-user"] || null,   // ?1 if user-initiated navigation
      referer: h["referer"] || null,
      origin: h["origin"] || null,
    },

    identity: {
      loggedIn: false,
      authorizationHeader: h["authorization"] ? "(present)" : null,
      cookieNames: Object.keys(parseCookies(h["cookie"])), // values deliberately not stored
      note: "Guest: no auth header, no session. Only cookies we (or prior visits) set can identify a returning browser.",
    },

    rawHeaders: { ...h, ...(h.cookie && { cookie: "(redacted)" }) }, // every header, lower-cased
    rawHeadersInOrder: req.rawHeaders.map((v, i, a) => (i % 2 && /^cookie$/i.test(a[i - 1]) ? "(redacted)" : v)),

    client: clientFields(body), // browser-only info (timezone, screen, ...) sent by the page's JS
    body: body || null,
  };
}

const HTML = `<!doctype html><meta charset="utf-8"><title>Request dump</title>
<body style="font:14px ui-monospace,monospace;padding:16px">
<h3>Server view + browser-only info</h3><pre id="out">loading…</pre>
<script>
const nav = navigator, scr = screen;
const clientSide = {
  note: "Collected by JS in the browser — NOT sent automatically with an HTTP request.",
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  timezoneOffsetMin: new Date().getTimezoneOffset(),
  locale: Intl.DateTimeFormat().resolvedOptions().locale,
  languages: nav.languages,
  platform: nav.platform,
  hardwareConcurrency: nav.hardwareConcurrency,
  deviceMemoryGB: nav.deviceMemory ?? null,
  maxTouchPoints: nav.maxTouchPoints,
  cookieEnabled: nav.cookieEnabled,
  online: nav.onLine,
  webdriver: nav.webdriver,
  connection: nav.connection ? { effectiveType: nav.connection.effectiveType, downlink: nav.connection.downlink, rtt: nav.connection.rtt, saveData: nav.connection.saveData } : null,
  screen: { width: scr.width, height: scr.height, availWidth: scr.availWidth, availHeight: scr.availHeight, colorDepth: scr.colorDepth, orientation: scr.orientation?.type },
  window: { innerWidth, innerHeight, devicePixelRatio },
  prefersDark: matchMedia("(prefers-color-scheme: dark)").matches,
  reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
  referrer: document.referrer,
  pageUrl: location.href,
};
fetch("/dump?from=page", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(clientSide) })
  .then(r => r.json()).then(j => out.textContent = JSON.stringify(j, null, 2));
</script>`;

http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", async () => {
    res.setHeader("Accept-CH", ACCEPT_CH);
    res.setHeader("Critical-CH", "Sec-CH-UA-Platform-Version, Sec-CH-UA-Full-Version-List");

    if (req.url === "/" || req.url.startsWith("/?")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(HTML);
    }
    if (req.url.startsWith("/dump")) {
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
      const dump = buildServerDump(req, body);
      fs.writeFileSync(OUT_FILE, JSON.stringify(dump, null, 2));
      const es = await indexToElastic(dump);
      console.log(`[${dump.receivedAt}] ${req.method} ${req.url} from ${dump.network.clientIp} -> ES ${es.indexed ? es.id : "FAILED: " + JSON.stringify(es.error)}`);
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ elasticsearch: es, ...dump }, null, 2));
    }
    res.writeHead(404).end();
  });
}).listen(PORT, () => console.log(`Open http://localhost:${PORT}  (JSON also saved to ${OUT_FILE})`));
