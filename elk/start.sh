#!/usr/bin/env bash
# Start Elasticsearch + Kibana + the Node dump server, then (idempotently) create the
# ingest pipeline, the index and the Kibana dashboard.
set -euo pipefail
cd "$(dirname "$0")"
V="${ELASTIC_VERSION:-9.5.7}"
ES=http://127.0.0.1:9200 KB=http://127.0.0.1:5601
mkdir -p logs

wait_for() { # url, name
  printf "… waiting for %s" "$2"
  for _ in $(seq 1 120); do curl -sf "$1" >/dev/null 2>&1 && { echo " ✓"; return; }; printf .; sleep 2; done
  echo " ✗ timed out (see elk/logs)"; exit 1
}

if ! curl -sf $ES >/dev/null 2>&1; then
  nohup "$PWD/elasticsearch-$V/bin/elasticsearch" > logs/es.out 2>&1 < /dev/null &
fi
wait_for "$ES/_cluster/health?wait_for_status=yellow" Elasticsearch

curl -s -XPUT "$ES/_ingest/pipeline/request-enrich" -H 'Content-Type: application/json' -d @es/pipeline.json >/dev/null
if [ "$(curl -s -o /dev/null -w '%{http_code}' "$ES/request-dumps")" = 404 ]; then
  curl -s -XPUT "$ES/request-dumps" -H 'Content-Type: application/json' -d @es/index.json >/dev/null && echo "✓ index request-dumps created"
fi

if ! curl -sf "$KB/api/status" >/dev/null 2>&1; then
  nohup "$PWD/kibana-$V/bin/kibana" > logs/kibana.out 2>&1 < /dev/null &
fi
printf "… waiting for Kibana"
for _ in $(seq 1 120); do
  curl -s "$KB/api/status" 2>/dev/null | grep -q '"level":"available"' && { echo " ✓"; break; }; printf .; sleep 2
done
node kibana-setup.js

if ! curl -sf http://localhost:3000/ >/dev/null 2>&1; then
  nohup node "$(cd .. && pwd)/server.js" > logs/server.out 2>&1 < /dev/null &
  wait_for http://localhost:3000/ "dump server"
fi

cat <<EOF

  App (generate requests) : http://localhost:3000
  Kibana dashboard        : $KB/app/dashboards#/view/rd-dashboard
  Elasticsearch           : $ES
  Seed demo data          : node seed.js 150
EOF
