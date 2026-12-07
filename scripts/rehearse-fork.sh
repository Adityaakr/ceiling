#!/usr/bin/env bash
# Delegates to the unified fork E2E rehearsal script.
set -euo pipefail
exec bash "$(cd "$(dirname "$0")" && pwd)/e2e.sh" "$@"
