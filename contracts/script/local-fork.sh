#!/usr/bin/env bash
set -euo pipefail

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
rpc=${XLAYER_RPC_URL:?Set XLAYER_RPC_URL to the pinned loopback Anvil fork}
[[ "$rpc" =~ ^http://127\.0\.0\.1:[0-9]+$ ]] || { echo 'Expected a loopback HTTP RPC' >&2; exit 1; }
cast rpc anvil_nodeInfo --rpc-url "$rpc" | python3 -c '
import json, sys
info = json.load(sys.stdin)
assert info.get("forkConfig", {}).get("forkBlockNumber", 0), "Expected a pinned Anvil fork"
'
[[ "$(cast chain-id --rpc-url "$rpc")" == 196 ]] || { echo 'Expected X Layer fork chain ID 196' >&2; exit 1; }

case "${1:-}" in
  deploy) target='script/Deploy.s.sol:Deploy' ;;
  rehearse) target='script/Rehearse.s.sol:Rehearse' ;;
  *) echo 'Usage: local-fork.sh deploy|rehearse' >&2; exit 1 ;;
esac
flags=()
if [[ "${CEILING_FORK_SEND:-0}" == 1 ]]; then
  flags+=(--broadcast --slow)
  if [[ "${CEILING_FORK_UNLOCKED:-0}" == 1 ]]; then flags+=(--unlocked); fi
  if [[ "${CEILING_FORK_RESUME:-0}" == 1 ]]; then flags+=(--resume); fi
fi
exec forge script "$root/contracts/$target" --root "$root/contracts" --rpc-url "$rpc" ${flags[@]+"${flags[@]}"}
