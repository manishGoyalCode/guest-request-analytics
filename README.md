# Guest Request Analytics

**What can a server learn about an anonymous, not‑logged‑in visitor from a single browser request?**

This project captures every piece of information available from a guest's HTTP request (IP, headers, client hints, fetch metadata) plus what the page's JavaScript can see (timezone, screen, hardware). It enriches the data with **GeoIP** and **User‑Agent parsing**, stores it in **Elasticsearch**, and visualises it on a **Kibana** dashboard.

Everything runs **locally** (bound to `127.0.0.1`) and is fully removable with one command.

![Kibana dashboard](docs/dashboard.png)

---

## Contents

- [High-level design](#high-level-design)
- [How it works](#how-it-works)
- [What data you actually get](#what-data-you-actually-get)
- [Quick start](#quick-start)
- [What the setup scripts do](#what-the-setup-scripts-do)
- [Using it](#using-it)
- [Project structure](#project-structure)
- [Configuration](#configuration)
- [Troubleshooting](#troubleshooting)
- [Cleanup](#cleanup)

---

## High-level design

![High-level design](docs/hld.png)

<sub>Source: [`docs/hld.svg`](docs/hld.svg)</sub>

```
Guest browser ──HTTP──▶ server.js (:3000) ──POST _doc──▶ Elasticsearch (:9200) ──search/aggs──▶ Kibana (:5601)
  headers + IP            parse, redact,                 ingest pipeline:                     dashboard,
  + JS payload            promote fields                 GeoIP City/ASN + user_agent           map, Discover
```

---

## How it works

### 1. Browser → `server.js`

A guest opens `http://localhost:3000`.

| Step | What happens |
|---|---|
| `GET /` | Server returns a small HTML page. The response includes an `Accept-CH` header asking Chromium browsers to send extra **Client Hints** (OS version, architecture, model…) on later requests. |
| Page JS | Collects data that is **never sent automatically** over HTTP: timezone, locale, screen size, device pixel ratio, CPU cores, device memory, network type, dark‑mode preference, `navigator.webdriver`. |
| `POST /dump` | The JS posts that payload. The server combines it with everything it can read from the request itself. |

### 2. `server.js` builds the document

For each `/dump` request the server:

1. **Resolves the client IP**: `CF-Connecting-IP` › `True-Client-IP` › `X-Real-IP` › first `X-Forwarded-For` › TCP socket address.
2. **Parses headers**: User‑Agent, Client Hints (`Sec-CH-UA-*`), `Accept-Language` (with q‑weights), `Accept-Encoding`, `DNT`, `Sec-GPC`.
3. **Reads fetch metadata**: `Sec-Fetch-Site/Mode/Dest/User`, `Referer`, `Origin` (typed URL vs clicked link, same‑site vs cross‑site).
4. **Redacts cookie values**: only cookie *names* are stored (`identity.cookieNames`); `rawHeaders.cookie` becomes `(redacted)`.
5. **Promotes JS fields** from the request body into typed `client.*` fields so Kibana can chart them.
6. **Writes** `request-dump.json` (the latest request, handy for quick inspection).
7. **Indexes** the document into Elasticsearch (`POST /request-dumps/_doc`). If Elasticsearch is down, the request still succeeds and the error is reported in the response.

### 3. Elasticsearch enriches and stores

The `request-dumps` index has `index.default_pipeline: request-enrich`, so **every write** runs through:

| Processor | Input | Output |
|---|---|---|
| `geoip` (GeoLite2‑City) | `network.clientIp` | `geoip.country_name`, `region_name`, `city_name`, `location` (geo_point), `timezone` |
| `geoip` (GeoLite2‑ASN) | `network.clientIp` | `asn.asn`, `asn.organization_name` (ISP / network owner) |
| `user_agent` | `browser.userAgent` | `user_agent.name`, `version`, `os.name`, `os.full`, `device.name` |

The GeoLite2 databases are downloaded automatically by Elasticsearch on first use. No MaxMind account is needed.

The index uses an **explicit mapping** ([`elk/es/index.json`](elk/es/index.json)): `ip` for IPs, `geo_point` for locations, `keyword` for anything you aggregate on, `date` for `receivedAt`, and `flattened` for open‑ended objects (`rawHeaders`, `body`, `request.query`) to avoid mapping explosions.

### 4. Kibana visualises

[`elk/kibana-setup.js`](elk/kibana-setup.js) creates these through the Saved Objects API (idempotent):

- **Data view** `request-dumps` (time field `receivedAt`)
- **16 Lens charts**: totals, unique IPs/countries/cities, requests over time by browser, top countries/cities/ISPs, browser/OS/device donuts, language, timezone, screen resolution, dark mode, referer, top‑IP table
- **Map**: geo‑grid clusters of `geoip.location`
- **Discover saved search**: raw documents, newest first
- **Dashboard** "Guest request data" (last 7 days)

---

## What data you actually get

| Category | Available? | Source |
|---|---|---|
| IP address and port | ✅ always | TCP socket (or `X-Forwarded-For` behind a proxy/CDN) |
| Country / region / city / lat‑long | ⚠️ derived | **Not in HTTP.** GeoIP lookup on the IP, or CDN headers like `CF-IPCountry` |
| ISP / network owner | ⚠️ derived | GeoIP ASN lookup on the IP |
| Browser, OS, device | ✅ | `User-Agent`, plus `Sec-CH-UA-*` Client Hints in Chromium browsers |
| Detailed OS version, arch, model | ⚠️ Chromium only | High‑entropy Client Hints, sent after `Accept-CH` and only over HTTPS or localhost |
| Preferred languages | ✅ | `Accept-Language` |
| Where they came from | ✅ | `Referer`, `Origin`, `Sec-Fetch-*` |
| Privacy signals | ✅ | `DNT`, `Sec-GPC` |
| Timezone, screen, CPU, memory, network type | ⚠️ JS only | `navigator`, `screen`, `Intl` (page must send them) |
| Name, email, user ID | ❌ never | A guest has no identity. Only cookies **you** set on earlier visits can recognise a returning browser. |

> Running locally, your own requests arrive from `::1` / `127.0.0.1`, which has no GeoIP data. That's why `seed.js` exists. To see your real public IP and location, expose the server through a tunnel, e.g. `cloudflared tunnel --url http://localhost:3000`.

---

## Quick start

**Prerequisites:** macOS or Linux, Node.js 18+, `curl`, ~2 GB free RAM, ~2 GB disk, and internet for the first download.
No Docker needed: Elasticsearch and Kibana run from the official tarballs inside `./elk`.

```bash
git clone <this-repo> && cd guest-request-analytics

./elk/setup.sh     # one-time: download + verify + configure Elasticsearch & Kibana (~900 MB)
./elk/start.sh     # start ES, Kibana, server.js; create pipeline, index and dashboard (~1 min)
node seed.js 150   # optional: 150 simulated guest requests from 11 countries
```

Then open:

| What | URL |
|---|---|
| App (each visit is captured) | http://localhost:3000 |
| Kibana dashboard | http://127.0.0.1:5601/app/dashboards#/view/rd-dashboard |
| Elasticsearch | http://127.0.0.1:9200 |

Stop everything:

```bash
./elk/stop.sh            # stop processes, keep data
./elk/stop.sh --purge    # stop and delete Elasticsearch/Kibana installs, data and logs
```

---

## What the setup scripts do

You can run these steps by hand instead of using the scripts.

### `elk/setup.sh`: download and configure (one-time)

```bash
cd elk
V=9.5.7; PLAT=darwin-aarch64   # or darwin-x86_64 / linux-x86_64 / linux-aarch64

for p in elasticsearch kibana; do
  curl -fLO https://artifacts.elastic.co/downloads/$p/$p-$V-$PLAT.tar.gz
  curl -fsL https://artifacts.elastic.co/downloads/$p/$p-$V-$PLAT.tar.gz.sha512 | shasum -a 512 -c -
  tar xzf $p-$V-$PLAT.tar.gz && rm $p-$V-$PLAT.tar.gz
done
xattr -dr com.apple.quarantine elasticsearch-$V kibana-$V   # macOS only
```

Appended to `elasticsearch-$V/config/elasticsearch.yml`:

```yaml
cluster.name: request-dump-local
discovery.type: single-node
network.host: 127.0.0.1          # not reachable from your network
xpack.security.enabled: false    # local testing only
xpack.security.enrollment.enabled: false
xpack.ml.enabled: false
```

Plus a 1 GB heap: `-Xms1g` / `-Xmx1g` in `config/jvm.options.d/heap.options`.

Appended to `kibana-$V/config/kibana.yml`:

```yaml
server.host: "127.0.0.1"
elasticsearch.hosts: ["http://127.0.0.1:9200"]
telemetry.optIn: false
security.showInsecureClusterWarning: false
```

### `elk/start.sh`: run and provision (idempotent)

```bash
nohup elasticsearch-9.5.7/bin/elasticsearch > logs/es.out 2>&1 &

curl -XPUT localhost:9200/_ingest/pipeline/request-enrich -H 'Content-Type: application/json' -d @es/pipeline.json
curl -XPUT localhost:9200/request-dumps                   -H 'Content-Type: application/json' -d @es/index.json

nohup kibana-9.5.7/bin/kibana > logs/kibana.out 2>&1 &
node kibana-setup.js            # data view, charts, map, saved search, dashboard

nohup node ../server.js > logs/server.out 2>&1 &
```

---

## Using it

**Capture a real browser:** open http://localhost:3000. The page shows the full JSON dump, and the document appears in Kibana within a second or two.

**Simulate a visitor from anywhere** (the server trusts `X-Forwarded-For`, as it would behind a proxy):

```bash
curl -X POST 'localhost:3000/dump?source=manual' \
  -H 'X-Forwarded-For: 49.44.0.10' \
  -H 'User-Agent: Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' \
  -H 'Accept-Language: hi-IN,hi;q=0.9,en;q=0.8'
```

**Generate demo traffic:** `node seed.js 300` sends simulated requests (random browsers, languages, referrers, and IPs from 11 countries) and back-dates them across the last 7 days. They are tagged `request.query.source: simulated`.

**Useful KQL filters on the dashboard:**

```
not request.query.source : "simulated"     # only real traffic
geoip.country_name : "India"
user_agent.device.name : "iPhone"
fetchMetadata.site : "cross-site"          # arrived via a link from another site
```

**Query Elasticsearch directly:**

```bash
curl -s 'localhost:9200/request-dumps/_search?size=1&sort=receivedAt:desc&pretty'
curl -s 'localhost:9200/request-dumps/_search?size=0&pretty' -H 'Content-Type: application/json' \
  -d '{"aggs":{"countries":{"terms":{"field":"geoip.country_name"}}}}'
```

---

## Project structure

```
.
├── server.js              # zero-dependency Node server: captures, redacts, indexes requests
├── seed.js                # simulated guest traffic (X-Forwarded-For + varied UAs)
├── docs/
│   ├── hld.svg / hld.png  # high-level design diagram
│   └── dashboard.png      # dashboard screenshot
└── elk/
    ├── setup.sh           # download + verify + configure Elasticsearch & Kibana
    ├── start.sh           # start everything, create pipeline/index/dashboard
    ├── stop.sh            # stop everything (--purge to delete installs + data)
    ├── kibana-setup.js    # data view, Lens charts, map, saved search, dashboard
    └── es/
        ├── index.json     # index settings + explicit mapping
        └── pipeline.json  # GeoIP (City + ASN) + user_agent ingest pipeline
```

The Elasticsearch/Kibana binaries (`elk/elasticsearch-*`, `elk/kibana-*`), logs and captured data are git‑ignored.

---

## Configuration

| Variable | Default | Used by |
|---|---|---|
| `PORT` | `3000` | `server.js` |
| `ES_URL` | `http://127.0.0.1:9200` | `server.js`, `seed.js` |
| `ES_INDEX` | `request-dumps` | `server.js` |
| `BASE` | `http://localhost:3000` | `seed.js` |
| `KIBANA` | `http://127.0.0.1:5601` | `kibana-setup.js` |
| `ELASTIC_VERSION` | `9.5.7` | `setup.sh`, `start.sh` |

---

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Map panel: *"Unable to initialize map – Cannot read properties of undefined (reading 'disable')"* | Kibana Maps needs **WebGL**. In Chrome turn on `chrome://settings/system` → *Use graphics acceleration when available* → Relaunch. Check that `chrome://gpu` says WebGL: Hardware accelerated. |
| Docs have no `geoip.*` | IP is private or localhost (`::1`, `127.0.0.1`, `192.168.*`), or not in GeoLite2. A `tags: _geoip_database_unavailable_*` value means the DB was still downloading; wait a minute and retry. |
| `ES FAILED` in `elk/logs/server.out` | Elasticsearch isn't running. Run `./elk/start.sh`. |
| `start.sh` times out | Check `elk/logs/es.out` / `elk/logs/kibana.out`. The usual cause is ports 9200/5601/3000 already in use (`lsof -i :9200`). |
| No high-entropy Client Hints | Only Chromium sends them, only after `Accept-CH`, and only on HTTPS/localhost. Firefox and Safari don't send them. |

---

## Cleanup

```bash
./elk/stop.sh --purge        # removes Elasticsearch/Kibana installs, all indexed data and logs
```

Nothing is installed system‑wide. After purging, deleting the repo folder removes every trace.

---

> ⚠️ **Local testing only.** Security is disabled on Elasticsearch and Kibana; both bind to `127.0.0.1`. `server.js` trusts `X-Forwarded-For` (spoofable). Don't expose this setup to a network as-is.
