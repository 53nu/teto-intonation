#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")"
mkdir -p guide/.build public/vendor

p5_file=$(mktemp guide/.build/p5.XXXXXX)
trap 'rm -f "$p5_file"' EXIT
curl -fsSL https://cdn.jsdelivr.net/npm/p5@1.11.3/lib/p5.min.js -o "$p5_file"
printf '%s  %s\n' 'af51e6211e061b5ae463fbc5c3c1c272e5ca67fa560ed3513fde17325d837506' "$p5_file" | shasum -a 256 -c -
mv "$p5_file" public/vendor/p5.min.js

xcrun swiftc -O -target "$(uname -m)-apple-macos14.0" \
    -module-cache-path guide/.build/module-cache guide/*.swift -o guide/.build/TetoGuide
