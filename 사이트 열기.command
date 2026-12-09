#!/bin/zsh
cd -- "${0:A:h}"
if /usr/bin/curl -fsS --max-time 1 http://127.0.0.1:8787/api/status >/dev/null 2>&1; then
    /usr/bin/open http://127.0.0.1:8787/
    exit
fi
exec python3 server.py --open
