#!/usr/bin/env bash
# Local verification: backend logic (Node), then the real page in Chrome against the mock backend.
# Usage: bash tools/run-local-tests.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
stop_servers() { pkill -f "mock-backend.py 8001" 2>/dev/null || true; pkill -f "http.server 8000" 2>/dev/null || true; }
stop_servers; trap 'stop_servers; rm -rf "$TMP"' EXIT

echo "== Code.gs syntax"
cp "$ROOT/apps-script/Code.gs" "$TMP/Code.js" && node --check "$TMP/Code.js" && echo "  ok  node --check"
echo "== Code.gs logic (mocked Google services)"
node "$ROOT/tools/test-codegs.js"

echo "== Front end against mock backend"
# Test copy: same files, but the form posts to the local mock and the CSP allows it.
mkdir "$TMP/site" && cp -r "$ROOT"/index.html "$ROOT"/404.html "$ROOT"/assets "$ROOT"/*.png "$ROOT"/favicon.* "$ROOT"/andrew-kresses.vcf "$TMP/site/"
python3 - "$TMP/site/index.html" <<'EOF'
import re, sys
p = sys.argv[1]; s = open(p, encoding="utf-8").read()
s = re.sub(r'action="https://script\.google\.com[^"]*"', 'action="http://127.0.0.1:8001/exec"', s)
s = s.replace("https://script.google.com https://script.googleusercontent.com", "http://127.0.0.1:8001")
s = s.replace("; upgrade-insecure-requests", "")
open(p, "w", encoding="utf-8").write(s)
EOF
python3 "$ROOT/tools/mock-backend.py" 8001 >/dev/null 2>&1 &
python3 -m http.server 8000 --bind 127.0.0.1 --directory "$TMP/site" >/dev/null 2>&1 &
sleep 1
node "$ROOT/tools/test-site.mjs"

echo "== Print assets (QR decode) and vCard"
node "$ROOT/tools/verify-print.mjs" 2>/dev/null && python3 "$ROOT/tools/verify-print.py"
