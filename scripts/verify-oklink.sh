#!/usr/bin/env bash
# Verify the deployed Ceiling contracts on OKLink, or write standard JSON for a manual upload.
#
# The Foundry verifier URL is the one OKX publishes for X Layer mainnet:
#   https://www.oklink.com/api/v5/explorer/contract/verify-source-code-plugin/XLAYER
# A GET of that URL on 6 Dec 2026 returned an Etherscan-shaped JSON body, so forge's
# oklink verifier can talk to it. Foundry 1.10.1 also ships
#   https://www.oklink.com/api/v5/explorer/xlayer/api
# as chain 196's explorer API; that route answers 401 unless the OK-ACCESS-KEY header
# is set, and it is not the URL the OKX Foundry guide names. Neither path has been
# confirmed by a successful Ceiling verification, because these contracts are not on
# mainnet yet. Override the URL with CEILING_OKLINK_URL if OKX changes it.
#
# The API key is OKLINK_API_KEY, passed to forge through VERIFIER_API_KEY. It is not
# printed and is not put on the forge command line.
#
# When the API call fails, or the address has no code on X Layer mainnet, the script
# writes deployments/verify/<Name>.standard-input.json and a constructor-args file.
# Upload those at https://www.oklink.com/xlayer (standard JSON input). Compiler
# settings are solc 0.8.30, optimizer on, 200 runs, evmVersion cancun, viaIR off, MIT.
#
# Runbook card M5, after scripts/deploy-mainnet.sh.

set -euo pipefail

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
deployments=${CEILING_DEPLOYMENTS:-$root/deployments/xlayer-mainnet.json}
mainnet_rpc="https://rpc.xlayer.tech"
oklink_url=${CEILING_OKLINK_URL:-https://www.oklink.com/api/v5/explorer/contract/verify-source-code-plugin/XLAYER}
out="$root/deployments/verify"
offline=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --offline) offline=1; shift ;;
    -h|--help)
      cat <<'EOF'
Usage: scripts/verify-oklink.sh [--offline]

Tries forge verify-contract against OKLink for each deployed contract. On failure,
writes standard-JSON-input files under deployments/verify/ for a manual upload.
--offline skips the API and only writes those files. No transaction is sent.
EOF
      exit 0 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

command -v forge >/dev/null || { echo "forge is not on PATH" >&2; exit 1; }
command -v cast >/dev/null || { echo "cast is not on PATH" >&2; exit 1; }
[[ -f "$deployments" ]] || { echo "Missing $deployments" >&2; exit 1; }

manifest=$(mktemp)
trap 'rm -f "$manifest"' EXIT
node "$root/scripts/write-deployment.mjs" verify-manifest --deployments "$deployments" >"$manifest"

mkdir -p "$out"
if [[ -n "${OKLINK_API_KEY:-}" ]]; then
  export VERIFIER_API_KEY="$OKLINK_API_KEY"
  export ETHERSCAN_API_KEY="$OKLINK_API_KEY"
fi

python3 - "$manifest" "$out" <<'PY'
import json, sys
manifest, out = sys.argv[1:]
entries = json.load(open(manifest))
for entry in entries:
    path = f"{out}/{entry['name']}.constructor-args.txt"
    open(path, "w").write(entry["args"] + "\n")
print(f"Wrote constructor args for {len(entries)} contracts")
PY

failed=0
count=$(python3 -c 'import json,sys; print(len(json.load(open(sys.argv[1]))))' "$manifest")
for ((i = 0; i < count; i++)); do
  name=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[int(sys.argv[2])]["name"])' "$manifest" "$i")
  spec=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[int(sys.argv[2])]["spec"])' "$manifest" "$i")
  addr=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[int(sys.argv[2])]["address"])' "$manifest" "$i")
  args_file="$out/${name}.constructor-args.txt"
  json_file="$out/${name}.standard-input.json"
  code=$(cast codesize "$addr" --rpc-url "$mainnet_rpc" || echo 0)
  try_api=0
  if [[ "$offline" != 1 && "$code" != 0 && -n "${VERIFIER_API_KEY:-}" ]]; then
    try_api=1
  fi
  if [[ "$try_api" == 1 ]]; then
    echo "Trying OKLink verification for ${name} at ${addr}"
    if forge verify-contract "$addr" "$spec" \
      --root "$root/contracts" \
      --chain 196 \
      --verifier oklink \
      --verifier-url "$oklink_url" \
      --constructor-args "$(tr -d '[:space:]' <"$args_file")" \
      --license-type MIT \
      --watch; then
      echo "OKLink accepted ${name}"
      continue
    fi
    echo "OKLink verification failed for ${name}; writing standard JSON input" >&2
    failed=1
  else
    if [[ "$code" == 0 ]]; then
      echo "${name} has no code on X Layer mainnet; writing standard JSON input" >&2
    elif [[ -z "${VERIFIER_API_KEY:-}" ]]; then
      echo "OKLINK_API_KEY is unset; writing standard JSON input for ${name}" >&2
    else
      echo "Offline; writing standard JSON input for ${name}" >&2
    fi
    failed=1
  fi
  forge verify-contract "$addr" "$spec" \
    --root "$root/contracts" \
    --chain 196 \
    --constructor-args "$(tr -d '[:space:]' <"$args_file")" \
    --show-standard-json-input \
    >"$json_file"
  echo "Wrote ${json_file}"
done

cat >"$out/README.md" <<EOF
# Manual OKLink upload

These files were generated because \`forge verify-contract\` did not verify the contracts.

For each contract, open the address on <https://www.oklink.com/xlayer> and submit a standard JSON input:

- compiler: solc 0.8.30 (the version in the JSON \`settings\`)
- optimizer: enabled, 200 runs
- evmVersion: cancun
- viaIR: false
- license: MIT
- constructor arguments: the hex in the matching \`.constructor-args.txt\` (no \`0x\` if the form rejects it)

The API URL this script tries first is \`${oklink_url}\` (\`--verifier oklink\`). That URL is the one OKX documents for Foundry on X Layer mainnet. It has not been confirmed by a completed Ceiling verification.
EOF

if [[ "$failed" != 0 ]]; then
  echo "Standard JSON input is in ${out}" >&2
  exit 1
fi
echo "OKLink verification submitted for every contract"
