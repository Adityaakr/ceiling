#!/usr/bin/env bash
# Deploy the seven Ceiling contracts on X Layer (chain 196).
#
# Dry run is the default: forge script simulates, prints addresses, gas and the
# confirm hash, and does not broadcast. A mainnet send needs all three of
# CEILING_MAINNET_SEND=1, --send, and --confirm <hash printed by that dry run>.
# The send re-simulates against https://rpc.xlayer.tech and broadcasts only when
# the hash still matches. Aditya runs that himself.
#
# Keys: set CEILING_DEPLOYER_KEY in the shell, or pass --keystore <path> and
# --password-file <path>. The key is never printed and is not written to
# deployments/xlayer-mainnet.json.
#
# Fork rehearsal: CEILING_REHEARSAL=1 and XLAYER_RPC_URL on 127.0.0.1.
# Add CEILING_FORK_SEND=1 to broadcast to that fork. CEILING_FORK_UNLOCKED=1
# impersonates CEILING_DEPLOYER. CEILING_FORK_RESUME=1 passes --resume.
#
# Runbook card M5. Verification is scripts/verify-oklink.sh. See deployments/README.md.

set -euo pipefail

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
deployments=${CEILING_DEPLOYMENTS:-$root/deployments/xlayer-mainnet.json}
mainnet_rpc="https://rpc.xlayer.tech"

send=0
confirm=""
resume=0
keystore=""
password_file=""

usage() {
  cat <<'EOF'
Usage: scripts/deploy-mainnet.sh [--send --confirm <hash>] [--keystore <path> --password-file <path>] [--resume]

Dry run (default) prints the address list, gas and confirm hash. No transaction is sent.

Mainnet send requires CEILING_MAINNET_SEND=1, --send and --confirm together.
The deployer key is CEILING_DEPLOYER_KEY or --keystore. It is not printed.

Public env: CEILING_DEPLOYER (if no key), CEILING_OWNER, CEILING_TREASURY,
CEILING_PROVER, CEILING_FLAGGER, CEILING_FLAGGER_2, CEILING_GUARDIAN,
CEILING_FLAG_OWNER, CEILING_PRICING_ADMIN, CEILING_REVIEWER_A,
CEILING_REVIEWER_B, CEILING_REVIEWER_C, optional CEILING_CERT_BOND (wei, default 0).
Chip ids come from deployments/xlayer-mainnet.json (or CEILING_CHIPS_FILE) via deployments/chips.ts.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --send) send=1; shift ;;
    --confirm)
      [[ $# -ge 2 ]] || { echo "Missing value for --confirm" >&2; exit 2; }
      confirm=$2; shift 2 ;;
    --resume) resume=1; shift ;;
    --keystore)
      [[ $# -ge 2 ]] || { echo "Missing value for --keystore" >&2; exit 2; }
      keystore=$2; shift 2 ;;
    --password-file)
      [[ $# -ge 2 ]] || { echo "Missing value for --password-file" >&2; exit 2; }
      password_file=$2; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -n "$keystore" && -n "${CEILING_DEPLOYER_KEY:-}" ]]; then
  echo "Set only one of CEILING_DEPLOYER_KEY or --keystore" >&2
  exit 2
fi
if [[ -n "$password_file" && -z "$keystore" ]]; then
  echo "--password-file requires --keystore" >&2
  exit 2
fi

rehearsal=0
if [[ "${CEILING_REHEARSAL:-0}" == 1 ]]; then rehearsal=1; fi
fork_send=0
if [[ "${CEILING_FORK_SEND:-0}" == 1 ]]; then fork_send=1; fi

if [[ "$rehearsal" == 1 && "$send" == 1 ]]; then
  echo "Refusing to mix CEILING_REHEARSAL with a mainnet --send" >&2
  exit 2
fi
if [[ "$fork_send" == 1 && "$rehearsal" != 1 ]]; then
  echo "CEILING_FORK_SEND requires CEILING_REHEARSAL=1" >&2
  exit 2
fi
if [[ "$fork_send" == 1 && "$send" == 1 ]]; then
  echo "Refusing to mix a fork send with a mainnet --send" >&2
  exit 2
fi

# Mainnet send gates are checked before forge runs, so a missing flag never broadcasts.
if [[ "$send" == 1 ]]; then
  if [[ "${CEILING_MAINNET_SEND:-0}" != 1 ]]; then
    echo "Refusing send without CEILING_MAINNET_SEND=1" >&2
    exit 2
  fi
  if [[ -z "$confirm" ]]; then
    echo "Refusing send without --confirm <hash of the dry-run address list>" >&2
    exit 2
  fi
  if [[ -z "${CEILING_DEPLOYER_KEY:-}" && -z "$keystore" ]]; then
    echo "Refusing send without CEILING_DEPLOYER_KEY or --keystore" >&2
    exit 2
  fi
fi

if [[ "$rehearsal" == 1 ]]; then
  rpc=${XLAYER_RPC_URL:?Set XLAYER_RPC_URL to the loopback Anvil fork}
  [[ "$rpc" =~ ^http://127\.0\.0\.1:[0-9]+$ ]] || { echo "Rehearsal requires a loopback HTTP RPC" >&2; exit 2; }
elif [[ "$send" == 1 ]]; then
  rpc=$mainnet_rpc
  if [[ -n "${CEILING_MAINNET_RPC:-}" ]]; then
    [[ "$CEILING_MAINNET_RPC" =~ ^http://127\.0\.0\.1:[0-9]+$ ]] || {
      echo "CEILING_MAINNET_RPC must be a loopback URL. Mainnet sends use ${mainnet_rpc}" >&2
      exit 2
    }
    rpc=$CEILING_MAINNET_RPC
  fi
else
  rpc=${CEILING_RPC_URL:-$mainnet_rpc}
fi

command -v forge >/dev/null || { echo "forge is not on PATH" >&2; exit 1; }
command -v cast >/dev/null || { echo "cast is not on PATH" >&2; exit 1; }
[[ -f "$deployments" ]] || { echo "Missing $deployments" >&2; exit 1; }

for name in \
  CEILING_OWNER \
  CEILING_TREASURY \
  CEILING_PROVER \
  CEILING_FLAGGER \
  CEILING_FLAGGER_2 \
  CEILING_GUARDIAN \
  CEILING_FLAG_OWNER \
  CEILING_PRICING_ADMIN \
  CEILING_REVIEWER_A \
  CEILING_REVIEWER_B \
  CEILING_REVIEWER_C; do
  if [[ -z "${!name:-}" ]]; then
    echo "Set $name to a public address" >&2
    exit 2
  fi
done

if [[ -n "$keystore" ]]; then
  wallet_args=(--keystore "$keystore")
  if [[ -n "$password_file" ]]; then wallet_args+=(--password-file "$password_file"); fi
  # Public address only. The password file is not read by this script.
  CEILING_DEPLOYER=$(cast wallet address "${wallet_args[@]}" | tail -n 1)
  export CEILING_DEPLOYER
fi

if [[ -z "${CEILING_DEPLOYER:-}" && -z "${CEILING_DEPLOYER_KEY:-}" ]]; then
  echo "Set CEILING_DEPLOYER to a public address, or CEILING_DEPLOYER_KEY, or --keystore" >&2
  exit 2
fi
if [[ -n "${CEILING_DEPLOYER_KEY:-}" ]]; then
  derived=$(node --input-type=module -e 'import { Wallet } from "ethers"; process.stdout.write(new Wallet(process.env.CEILING_DEPLOYER_KEY).address);')
  if [[ -n "${CEILING_DEPLOYER:-}" ]]; then
    deployer_lower=$(printf '%s' "$CEILING_DEPLOYER" | tr '[:upper:]' '[:lower:]')
    derived_lower=$(printf '%s' "$derived" | tr '[:upper:]' '[:lower:]')
    if [[ "$deployer_lower" != "$derived_lower" ]]; then
      echo "CEILING_DEPLOYER does not match CEILING_DEPLOYER_KEY" >&2
      exit 2
    fi
  fi
  CEILING_DEPLOYER=$derived
  export CEILING_DEPLOYER
fi

chain=$(cast chain-id --rpc-url "$rpc")
if [[ "$chain" != 196 ]]; then
  echo "Wrong chain: expected 196, RPC returned ${chain}" >&2
  exit 1
fi

stage_dir="$root/contracts/out"
mkdir -p "$stage_dir"
stage="$stage_dir/ceiling-deploy-input.json"
chips_args=()
if [[ -n "${CEILING_CHIPS_FILE:-}" ]]; then
  chips_args=(--chips "$CEILING_CHIPS_FILE")
fi
node "$root/scripts/write-deployment.mjs" prepare-input --deployments "$deployments" ${chips_args[@]+"${chips_args[@]}"} --out "$stage"
export CEILING_DEPLOYMENTS_FILE=$stage

if [[ -z "${CEILING_POOL:-}" ]]; then
  pool=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); p=d.get("pool"); print("" if p in (None,"", "0x0000000000000000000000000000000000000000") else p)' "$deployments")
  if [[ -n "$pool" ]]; then export CEILING_POOL=$pool; fi
fi

redact() {
  python3 -c '
import os, sys
key = os.environ.get("CEILING_DEPLOYER_KEY", "")
text = sys.stdin.read()
if key:
    text = text.replace(key, "[redacted]")
    bare = key[2:] if key[:2].lower() == "0x" else key
    if bare:
        text = text.replace(bare, "[redacted]")
sys.stdout.write(text)
'
}

run_forge() {
  local log status
  log=$(mktemp)
  set +e
  forge script "$root/contracts/script/DeployMainnet.s.sol:DeployMainnet" \
    --root "$root/contracts" \
    --rpc-url "$rpc" \
    --non-interactive \
    --color never \
    "$@" >"$log" 2>&1
  status=$?
  set -e
  script_ok=0
  if grep -q "Script ran successfully" "$log"; then script_ok=1; fi
  redact <"$log"
  journal_path=$(python3 -c '
import re, sys
text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
found = re.findall(r"Transactions saved to: (.+)", text)
print(found[-1].strip() if found else "")
' "$log")
  rm -f "$log"
  return "$status"
}

broadcast=0
if [[ "$send" == 1 || "$fork_send" == 1 ]]; then broadcast=1; fi

forge_common=()
if [[ -n "${CEILING_DEPLOYER:-}" ]]; then forge_common+=(--sender "$CEILING_DEPLOYER"); fi

echo "Dry run against ${rpc}"
if ! run_forge ${forge_common[@]+"${forge_common[@]}"}; then
  echo "Dry run failed; not broadcasting" >&2
  exit 1
fi
if [[ -z "${journal_path:-}" || ! -f "$journal_path" ]]; then
  if [[ "${script_ok:-0}" == 1 ]]; then
    echo "Existing deployment matches this configuration. Not broadcasting."
    exit 0
  fi
  echo "Dry run did not write a transaction journal" >&2
  exit 1
fi

plan=$(node "$root/scripts/write-deployment.mjs" plan --dry-run "$journal_path" --deployments "$deployments")
printf '%s\n' "$plan"
hash=$(printf '%s\n' "$plan" | awk -F= '$1=="confirm"{print $2}')
gas=$(printf '%s\n' "$plan" | awk -F= '$1=="gas"{print $2}')
tx_count=$(python3 -c 'import json,sys; print(len(json.load(open(sys.argv[1]))["transactions"]))' "$journal_path")
echo "Estimated gas (sum of transaction gas limits): ${gas}"
echo "confirm=${hash}"

if [[ "$broadcast" != 1 ]]; then
  echo "Simulation only. Re-run with the gates in deployments/README.md to broadcast."
  exit 0
fi

if [[ "$tx_count" == 0 ]]; then
  echo "Deployment already recorded; not broadcasting" >&2
  exit 2
fi

if [[ "$send" == 1 ]]; then
  want=$(printf '%s' "$confirm" | tr '[:upper:]' '[:lower:]')
  want=${want#0x}
  if [[ "$want" != "$hash" ]]; then
    echo "Refusing send: --confirm does not match this dry run (${hash})" >&2
    exit 2
  fi
fi

broadcast_args=(--broadcast --slow)
if [[ "$fork_send" == 1 && "${CEILING_FORK_UNLOCKED:-0}" == 1 ]]; then
  broadcast_args+=(--unlocked)
fi
if [[ -n "$keystore" ]]; then
  export CEILING_USE_KEYSTORE=1
  broadcast_args+=(--keystore "$keystore")
  if [[ -n "$password_file" ]]; then broadcast_args+=(--password-file "$password_file"); fi
fi
if [[ "$resume" == 1 ]] || [[ "$rehearsal" == 1 && "${CEILING_FORK_RESUME:-0}" == 1 ]]; then
  broadcast_args+=(--resume)
fi
echo "Broadcasting to ${rpc}"
if ! run_forge ${forge_common[@]+"${forge_common[@]}"} ${broadcast_args[@]+"${broadcast_args[@]}"}; then
  echo "Broadcast failed; deployments file was not updated" >&2
  exit 1
fi
if [[ -z "${journal_path:-}" || ! -f "$journal_path" ]]; then
  echo "Broadcast did not write a transaction journal" >&2
  exit 1
fi
node "$root/scripts/write-deployment.mjs" write --broadcast "$journal_path" --deployments "$deployments" ${chips_args[@]+"${chips_args[@]}"} --rpc "$rpc"
echo "Broadcast recorded in ${deployments}"
