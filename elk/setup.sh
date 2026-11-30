#!/usr/bin/env bash
# One-time: download Elasticsearch + Kibana (official tarballs), verify checksums,
# extract into ./elk and write local-only config. Nothing is installed system-wide.
set -euo pipefail
cd "$(dirname "$0")"

V="${ELASTIC_VERSION:-9.5.7}"
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) PLAT=darwin-aarch64 ;;
  Darwin-x86_64) PLAT=darwin-x86_64 ;;
  Linux-x86_64) PLAT=linux-x86_64 ;;
  Linux-aarch64) PLAT=linux-aarch64 ;;
  *) echo "Unsupported platform"; exit 1 ;;
esac
E="elasticsearch-$V" K="kibana-$V"

for p in elasticsearch kibana; do
  [ -d "$p-$V" ] && { echo "✓ $p-$V already present"; continue; }
  f="$p-$V-$PLAT.tar.gz"
  echo "↓ downloading $f"
  curl -fL --progress-bar -O "https://artifacts.elastic.co/downloads/$p/$f"
  curl -fsL "https://artifacts.elastic.co/downloads/$p/$f.sha512" | shasum -a 512 -c -
  tar xzf "$f" && rm "$f"
  # some tarballs extract with a platform suffix (e.g. kibana-9.5.7-linux-x86_64)
  for d in "$p-$V"-*/; do [ -d "$d" ] && mv "$d" "$p-$V"; done
done
[ "$(uname -s)" = Darwin ] && xattr -dr com.apple.quarantine "$E" "$K" 2>/dev/null || true

if ! grep -q 'local testing only' "$E/config/elasticsearch.yml"; then
  cat >> "$E/config/elasticsearch.yml" <<'EOF'

# --- local testing only ---
cluster.name: request-dump-local
discovery.type: single-node
network.host: 127.0.0.1
xpack.security.enabled: false
xpack.security.enrollment.enabled: false
xpack.ml.enabled: false
EOF
  printf -- '-Xms1g\n-Xmx1g\n' > "$E/config/jvm.options.d/heap.options"
fi

if ! grep -q 'local testing only' "$K/config/kibana.yml"; then
  cat >> "$K/config/kibana.yml" <<'EOF'

# --- local testing only ---
server.host: "127.0.0.1"
elasticsearch.hosts: ["http://127.0.0.1:9200"]
telemetry.optIn: false
telemetry.allowChangingOptInStatus: false
security.showInsecureClusterWarning: false
EOF
fi
echo "✓ setup done. Next: ./elk/start.sh"
