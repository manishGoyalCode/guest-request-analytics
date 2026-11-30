#!/usr/bin/env bash
# Stop all three processes. Data stays in elk/elasticsearch-*/data.
# Pass --purge to also delete the downloaded Elasticsearch/Kibana, data and logs.
cd "$(dirname "$0")"
pkill -f 'node .*server.js' && echo "✓ dump server stopped"
pkill -f 'elk/kibana-' && echo "✓ Kibana stopped"
pkill -f 'elk/elasticsearch-' && echo "✓ Elasticsearch stopped"
if [ "${1:-}" = --purge ]; then
  sleep 3
  rm -rf elasticsearch-[0-9]*/ kibana-[0-9]*/ logs ../request-dump.json
  echo "✓ purged Elasticsearch/Kibana installs, data and logs"
fi
