#!/bin/sh
# Serve Better Books at http://localhost:8000
# (Browsers block cookies, storage and the voice engines on file:// pages.)
exec python3 "$(dirname "$0")/serve.py" "$@"
