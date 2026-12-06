#!/usr/bin/env bash
# End-to-end Ceiling rehearsal on a local Anvil fork of X Layer.
# This script never broadcasts to mainnet. The only chain it sends to is the
# loopback Anvil process it starts. The upstream RPC is a read-only fork source.
#
# Usage (from a checkout, with Foundry and Node on PATH):
#   scripts/rehearse-fork.sh
#
# Optional environment:
#   CEILING_FORK_URL          fork source, default https://rpc.xlayer.tech
#   CEILING_FORK_BLOCK        pinned block, default 77763195
#   CEILING_FORK_PORT         loopback port, default 18547
#   CEILING_FORK_EVAL_CASES   tape-out eval samples per chip, default 32 (max 10000)
#   CEILING_KEEP_ANVIL=1      leave Anvil running after a successful run
#   CEILING_ANVIL_PID_FILE    write the Anvil pid and RPC URL here
#   CEILING_REHEARSAL_JSON    deployment record path (default deployments/fork-rehearsal.json)
#   CEILING_REHEARSAL_CERT    certificate path (default deployments/fork-rehearsal-cert.json)
#
# Actors are Anvil's default mnemonic accounts (the public "test test ... junk"
# development set). Indexes 0, 1 and 5 are not used: on X Layer at the pinned
# block those addresses already have EIP-7702 delegation, and a delegated
# account cannot receive the NAND ERC-1155 mint. No private key is read from
# the environment or written to disk. Anvil unlocks these accounts locally.
#
# Certificate registration calls `ceiling register --cert --registry --rpc
# --broadcast` when that command exists (CE-02). Until then it sends
# CertificateRegistry.register from the prover with cast.
#
# CE-03 (pool payout breaker and per-term claim cap) is not on this branch.
# The claim below is one in-limit Trigger A settlement against current main.

set -euo pipefail

if [[ -d "${HOME}/.foundry/bin" ]]; then
  export PATH="${HOME}/.foundry/bin:${PATH}"
fi

for tool in anvil cast forge node npm python3 git; do
  command -v "$tool" >/dev/null 2>&1 || { echo "missing ${tool}" >&2; exit 1; }
done

if [[ -n "${CEILING_DEPLOYER_KEY:-}${CEILING_OWNER_KEY:-}${CEILING_AGENT_KEY:-}${CEILING_PROVER_KEY:-}${CEILING_FLAGGER_KEY:-}" ]]; then
  echo "Refusing to run with a CEILING_*_KEY set. This rehearsal uses unlocked Anvil accounts only." >&2
  exit 1
fi
unset CEILING_DEPLOYER_KEY CEILING_OWNER_KEY CEILING_AGENT_KEY CEILING_PROVER_KEY CEILING_FLAGGER_KEY || true

root=$(git rev-parse --show-toplevel)
cd "$root"

FORK_URL=${CEILING_FORK_URL:-https://rpc.xlayer.tech}
FORK_BLOCK=${CEILING_FORK_BLOCK:-77763195}
PORT=${CEILING_FORK_PORT:-18547}
EVAL_CASES=${CEILING_FORK_EVAL_CASES:-32}
RPC="http://127.0.0.1:${PORT}"
[[ "$RPC" =~ ^http://127\.0\.0\.1:[0-9]+$ ]] || { echo "internal RPC must be loopback" >&2; exit 1; }
[[ "$FORK_BLOCK" =~ ^[0-9]+$ ]] || { echo "fork block must be an integer" >&2; exit 1; }
[[ "$EVAL_CASES" =~ ^[0-9]+$ && "$EVAL_CASES" -ge 1 && "$EVAL_CASES" -le 10000 ]] || {
  echo "CEILING_FORK_EVAL_CASES must be between 1 and 10000" >&2
  exit 1
}

# Anvil default accounts. See the header for why these indexes.
DEPLOYER=0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC # index 2, tape-out and contract deploy
OWNER=0x90F79bf6EB2c4f870365E785982E1f101E93b906    # index 3, LP, vault owner, cover buyer
AGENT=0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65    # index 4, vault agent key
PROVER=0x976EA74026E726554dB657fA54763abd0C3a0aa9   # index 6, certificate publisher
FLAGGER=0x14dC79964da2C08b23698B3D3cc7Ca32193d9955  # index 7, first flagger
TREASURY=0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f # index 8, premium share
PAYEE=0xa0Ee7A142d267C1f36714E4a8F75612F20a79720    # index 9, staged payee
FLAGGER_2=0xBcd4042DE499D14e55001CcbB24a551F3b954096 # index 10, second flagger
REVIEWER_A=0x71bE63f3384f5fb98995898A86B02Fb2426c5788 # index 11
REVIEWER_B=0xFABB0ac9d68B0B445fB7357272Ff202C5651694a # index 12
REVIEWER_C=0x1CBd3b2770909D4e10f157cABC84C7264073C9Ec # index 13

USDT0=0x779Ded0c9e1022225f8E0630b35a9b54bE713736
BEM=0x60e62Efa9405d6873C5deaBD4E6CC91c25363952
TAPE_FACTORY=0x1f09daefa827f02cbb40967cc91b259763760761
POOL_SEED=200000000   # 200 USDT0
VAULT_SEED=20000000   # 20 USDT0
LIMIT=14000           # $140 cover, 7 x the $20 daily ceiling
PAY_REFUSE=5010000    # $5.01, over the $5 new-payee cap and under the $10 hold
PAY_HOLD=12000000     # $12, over the $10 hold and under the $15 per-payment cap
PAY_OK=5000000        # $5, exactly the new-payee cap
OKB_WEI=10000000000000000000 # 10 OKB on the fork, for gas and tape-out fees
BEM_UNITS=20000000    # 0.2 BEM, the fork budget for createCPU plus one NAND mint

WORK=$(mktemp -d /tmp/ceiling-rehearse.XXXXXX)
LEDGER="${WORK}/txs.tsv"
ANVIL_LOG="${WORK}/anvil.log"
TAPE_LOG="${WORK}/tapeout.log"
DEPLOY_LOG="${WORK}/deploy.log"
TAPE_STATE="${WORK}/tapeout-state.json"
BROADCAST_DIR="${WORK}/broadcast"
CERT=${CEILING_REHEARSAL_CERT:-${root}/deployments/fork-rehearsal-cert.json}
OUT=${CEILING_REHEARSAL_JSON:-${root}/deployments/fork-rehearsal.json}
ANVIL_PID=

write_anvil_pid() {
  if [[ -n "${CEILING_ANVIL_PID_FILE:-}" && -n "${ANVIL_PID}" ]]; then
    printf '%s\n%s\n' "$ANVIL_PID" "$RPC" >"$CEILING_ANVIL_PID_FILE"
  fi
}
cleanup() {
  local status=$?
  write_anvil_pid
  if [[ -n "${ANVIL_PID}" ]] && kill -0 "$ANVIL_PID" >/dev/null 2>&1; then
    if [[ "${CEILING_KEEP_ANVIL:-0}" == 1 || "$status" -ne 0 ]]; then
      echo "Anvil still running pid ${ANVIL_PID} at ${RPC} (exit ${status}). Log: ${ANVIL_LOG}" >&2
    else
      kill "$ANVIL_PID" >/dev/null 2>&1 || true
      wait "$ANVIL_PID" 2>/dev/null || true
    fi
  fi
}
trap cleanup EXIT
trap 'echo "rehearsal failed near line ${LINENO}" >&2' ERR

if python3 - "$PORT" <<'PY'
import socket, sys
sock = socket.socket()
sock.settimeout(0.2)
try:
    sock.connect(("127.0.0.1", int(sys.argv[1])))
except OSError:
    raise SystemExit(1)
finally:
    sock.close()
PY
then
  echo "port ${PORT} is already in use. Stop that process or set CEILING_FORK_PORT." >&2
  exit 1
fi

echo "fork source (read-only): ${FORK_URL} block ${FORK_BLOCK}"
echo "sends: ${RPC} only"
nohup anvil \
  --fork-url "$FORK_URL" \
  --fork-block-number "$FORK_BLOCK" \
  --chain-id 196 \
  --host 127.0.0.1 \
  --port "$PORT" \
  --allow-origin '*' \
  >"$ANVIL_LOG" 2>&1 &
ANVIL_PID=$!
write_anvil_pid

for _ in $(seq 1 100); do
  if cast chain-id --rpc-url "$RPC" >/dev/null 2>&1; then
    break
  fi
  if ! kill -0 "$ANVIL_PID" >/dev/null 2>&1; then
    echo "Anvil exited during startup. Log: ${ANVIL_LOG}" >&2
    tail -n 40 "$ANVIL_LOG" >&2 || true
    exit 1
  fi
  sleep 0.2
done

chain_id=$(cast chain-id --rpc-url "$RPC")
[[ "$chain_id" == 196 ]] || { echo "expected chain id 196, got ${chain_id}" >&2; exit 1; }
head_block=$(cast block-number --rpc-url "$RPC")
[[ "$head_block" == "$FORK_BLOCK" ]] || { echo "expected fork head ${FORK_BLOCK}, got ${head_block}" >&2; exit 1; }
python3 - "$RPC" "$FORK_BLOCK" <<'PY'
import json, sys, urllib.request
rpc, block = sys.argv[1], int(sys.argv[2])
req = urllib.request.Request(rpc, data=json.dumps({"jsonrpc":"2.0","id":1,"method":"anvil_nodeInfo","params":[]}).encode(), headers={"content-type":"application/json"})
info = json.load(urllib.request.urlopen(req))["result"]
got = int(info.get("forkConfig", {}).get("forkBlockNumber", 0))
if got != block:
    raise SystemExit(f"anvil fork block {got} != {block}")
PY
FORK_HASH=$(cast block "$FORK_BLOCK" --rpc-url "$RPC" --field hash)
echo "anvil fork ${FORK_HASH} chain ${chain_id}"

python3 - "$DEPLOYER" "$OWNER" "$AGENT" "$PROVER" "$FLAGGER" "$FLAGGER_2" "$TREASURY" "$PAYEE" "$REVIEWER_A" "$REVIEWER_B" "$REVIEWER_C" <<'PY'
import sys
addrs = [a.lower() for a in sys.argv[1:]]
if len(addrs) != len(set(addrs)):
    raise SystemExit("actors must be distinct")
PY

for account in "$DEPLOYER" "$OWNER" "$AGENT" "$PROVER" "$FLAGGER" "$FLAGGER_2" "$TREASURY" "$PAYEE" "$REVIEWER_A" "$REVIEWER_B" "$REVIEWER_C"; do
  code=$(cast code "$account" --rpc-url "$RPC")
  if [[ "$code" != "0x" ]]; then
    echo "${account} has code on this fork (${code:0:16}...). Pick a clean Anvil account; EIP-7702 delegation cannot receive NAND." >&2
    exit 1
  fi
  cast rpc anvil_impersonateAccount "$account" --rpc-url "$RPC" >/dev/null
done

# Native balances are anvil_setBalance. Token balances are anvil_setStorageAt on
# the slot balanceOf actually reads, checked by reading the balance back.
fund_native() {
  local account=$1 wei=$2
  cast rpc anvil_setBalance "$account" "$(cast to-hex "$wei")" --rpc-url "$RPC" >/dev/null
  local got
  got=$(cast balance "$account" --rpc-url "$RPC")
  [[ "$got" == "$wei" ]] || { echo "anvil_setBalance failed for ${account}" >&2; exit 1; }
  echo "funded OKB ${account} ${wei}"
}

fund_token() {
  local token=$1 account=$2 amount=$3 symbol=$4
  local slot
  slot=$(python3 - "$RPC" "$token" "$account" "$amount" <<'PY'
import json, subprocess, sys, urllib.request
rpc, token, account, amount = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])

def rpc_call(method, params):
    req = urllib.request.Request(rpc, data=json.dumps({"jsonrpc":"2.0","id":1,"method":method,"params":params}).encode(), headers={"content-type":"application/json"})
    body = json.load(urllib.request.urlopen(req))
    if "error" in body:
        raise SystemExit(body["error"])
    return body["result"]

def balance():
    data = subprocess.check_output(["cast", "calldata", "balanceOf(address)", account], text=True).strip()
    raw = rpc_call("eth_call", [{"to": token, "data": data}, "latest"])
    return int(raw, 16), data

bal, data = balance()
trace = rpc_call("debug_traceCall", [{"to": token, "data": data}, "latest", {"tracer": "prestateTracer"}])
storage = {}
for addr, state in trace.items():
    if isinstance(state, dict) and addr.lower() == token.lower():
        storage = state.get("storage") or {}
if not storage:
    raise SystemExit(f"no storage reads for balanceOf on {token}")
for slot, raw in storage.items():
    if not slot.startswith("0x"):
        slot = "0x" + slot
    if not raw.startswith("0x"):
        raw = "0x" + raw
    if int(raw, 16) != bal:
        continue
    new = "0x" + format(amount, "064x")
    rpc_call("anvil_setStorageAt", [token, slot, new])
    if balance()[0] == amount:
        print(slot)
        raise SystemExit(0)
    rpc_call("anvil_setStorageAt", [token, slot, raw])
raise SystemExit(f"unable to locate the {token} balance slot for {account}")
PY
)
  echo "funded ${symbol} ${account} ${amount} slot ${slot}"
}

for account in "$DEPLOYER" "$OWNER" "$AGENT" "$PROVER" "$FLAGGER" "$FLAGGER_2" "$TREASURY" "$PAYEE" "$REVIEWER_A" "$REVIEWER_B" "$REVIEWER_C"; do
  fund_native "$account" "$OKB_WEI"
done
fund_token "$BEM" "$DEPLOYER" "$BEM_UNITS" BEM
fund_token "$USDT0" "$OWNER" 250000000 USDT0

if [[ ! -d node_modules/ethers ]]; then
  npm ci
fi

echo "tape-out on fork (${EVAL_CASES} eval samples per chip)"
rm -f "$TAPE_STATE"
set +e
XLAYER_RPC_URL="$RPC" \
  CEILING_FORK_SEND=1 \
  CEILING_FORK_EVAL_CASES="$EVAL_CASES" \
  CEILING_DEPLOYER="$DEPLOYER" \
  CEILING_CPU_NAME=Ceiling \
  CEILING_TAPEOUT_STATE="$TAPE_STATE" \
  npm run tapeout | tee "$TAPE_LOG"
tape_status=${PIPESTATUS[0]}
set -e
[[ "$tape_status" == 0 ]] || { echo "tape-out failed" >&2; exit 1; }

python3 - "$TAPE_LOG" "$LEDGER" <<'PY'
import pathlib, re, sys
log, ledger = sys.argv[1], sys.argv[2]
labels = [
    "bem-approve-factory",
    "createCPU",
    "bem-approve-transistors",
    "mint-nand",
    "tapeout-pricing",
    "tapeout-claims",
    "tapeout-policy",
]
found = re.findall(r"^(approve|createCPU|mint|tapeout) (0x[0-9a-fA-F]{64})$", pathlib.Path(log).read_text(), re.M)
if len(found) != len(labels):
    raise SystemExit(f"expected {len(labels)} tape-out transactions, saw {len(found)}: {found}")
with open(ledger, "a") as fh:
    for label, (_, tx) in zip(labels, found):
        fh.write(f"{label}\t{tx}\n")
        print(f"tx {label} {tx}")
PY

python3 - "$TAPE_STATE" "$WORK/tape.env" <<'PY'
import json, sys
state = json.load(open(sys.argv[1]))
ids = state["ids"]
lines = [
    f'PROCESSOR={state["processor"]}',
    f'PRICING_ID={ids["pricing"]}',
    f'CLAIMS_ID={ids["claims"]}',
    f'POLICY_CHIP={ids["policy"]}',
]
open(sys.argv[2], "w").write("\n".join(lines) + "\n")
PY
# shellcheck disable=SC1091
source "$WORK/tape.env"
echo "processor ${PROCESSOR} pricing #${PRICING_ID} claims #${CLAIMS_ID} policy #${POLICY_CHIP}"
call_one() {
  python3 -c 'import json,sys; v=json.loads(sys.argv[1])[int(sys.argv[2])]; print("true" if v is True else "false" if v is False else v)' "$1" "$2"
}

is_cpu=$(call_one "$(cast call --json --rpc-url "$RPC" "$TAPE_FACTORY" "isCPU(address)(bool)" "$PROCESSOR")" 0)
[[ "$is_cpu" == "true" ]] || { echo "taped-out processor is not registered" >&2; exit 1; }

echo "deploy contracts"
mkdir -p "$BROADCAST_DIR" deployments
set +e
XLAYER_RPC_URL="$RPC" \
  CEILING_FORK_SEND=1 \
  CEILING_FORK_UNLOCKED=1 \
  CEILING_USDT0="$USDT0" \
  CEILING_PROCESSOR="$PROCESSOR" \
  CEILING_PRICING_CHIP="$PRICING_ID" \
  CEILING_CLAIMS_CHIP="$CLAIMS_ID" \
  CEILING_TREASURY="$TREASURY" \
  CEILING_PROVER="$PROVER" \
  CEILING_FLAGGER="$FLAGGER" \
  CEILING_FLAGGER_2="$FLAGGER_2" \
  CEILING_REVIEWER_A="$REVIEWER_A" \
  CEILING_REVIEWER_B="$REVIEWER_B" \
  CEILING_REVIEWER_C="$REVIEWER_C" \
  CEILING_DEPLOYER="$DEPLOYER" \
  CEILING_CERT_BOND=0 \
  FOUNDRY_BROADCAST="$BROADCAST_DIR" \
  contracts/script/local-fork.sh deploy | tee "$DEPLOY_LOG"
deploy_status=${PIPESTATUS[0]}
set -e
[[ "$deploy_status" == 0 ]] || { echo "deploy failed" >&2; exit 1; }

BROADCAST_JSON=$(find "$BROADCAST_DIR" -path '*Deploy.s.sol/196/run-latest.json' -print -quit)
[[ -n "$BROADCAST_JSON" ]] || { echo "missing deploy broadcast journal under ${BROADCAST_DIR}" >&2; exit 1; }
python3 - "$BROADCAST_JSON" "$LEDGER" "$WORK/deploy.env" <<'PY'
import json, sys
path, ledger, env_path = sys.argv[1], sys.argv[2], sys.argv[3]
data = json.load(open(path))
wanted = ["CoverPool", "VaultFactory", "CertificateRegistry", "CoverDesk", "FlagRegistry", "ClaimsDesk"]
found = {}
lines = []
receipts = {((r.get("transactionHash") or "") ).lower(): r for r in data.get("receipts") or []}
for tx in data.get("transactions", []):
    kind = tx.get("transactionType")
    name = tx.get("contractName") or tx.get("function") or kind or "tx"
    digest = tx.get("hash") or (tx.get("transaction") or {}).get("hash")
    if not digest:
        continue
    function = (tx.get("function") or "").split("(")[0]
    if kind == "CREATE":
        label = f"deploy-{name}"
    elif function:
        label = f"deploy-{function}"
    else:
        label = f"deploy-{name}"
    lines.append(f"{label}\t{digest}")
    addr = tx.get("contractAddress") or tx.get("address")
    if not addr:
        addr = (receipts.get(digest.lower()) or {}).get("contractAddress")
    if kind == "CREATE" and name and addr:
        found[name] = addr
    for extra in tx.get("additionalContracts") or []:
        extra_name = extra.get("contractName")
        extra_addr = extra.get("address") or extra.get("contractAddress")
        if extra_name and extra_addr:
            found[extra_name] = extra_addr
missing = [name for name in wanted if not found.get(name)]
if missing:
    raise SystemExit("broadcast journal missing " + ", ".join(missing) + " keys=" + ",".join(sorted(found)))
with open(ledger, "a") as fh:
    fh.write("\n".join(lines) + "\n")
for line in lines:
    label, digest = line.split("\t")
    print(f"tx {label} {digest}")
names = {
    "CoverPool": "POOL",
    "VaultFactory": "FACTORY",
    "CertificateRegistry": "REGISTRY",
    "CoverDesk": "COVER",
    "FlagRegistry": "FLAGS",
    "ClaimsDesk": "CLAIMS",
}
open(env_path, "w").write("".join(f'{var}={found[name]}\n' for name, var in names.items()))
PY
# shellcheck disable=SC1091
source "$WORK/deploy.env"
for contract_var in POOL FACTORY REGISTRY COVER FLAGS CLAIMS; do
  printf -v "$contract_var" '%s' "$(cast to-check-sum-address "${!contract_var}")"
done

require_addr() {
  local got
  got=$(call_one "$1" 0)
  [[ "${got,,}" == "${2,,}" ]] || { echo "expected ${2}, got ${got}" >&2; exit 1; }
}
require_num() {
  local got
  got=$(call_one "$1" 0)
  [[ "$got" == "$2" ]] || { echo "expected ${2}, got ${got} (${3:-value})" >&2; exit 1; }
}

require_addr "$(cast call --json --rpc-url "$RPC" "$POOL" "token()(address)")" "$USDT0"
require_addr "$(cast call --json --rpc-url "$RPC" "$POOL" "coverDesk()(address)")" "$COVER"
require_addr "$(cast call --json --rpc-url "$RPC" "$POOL" "claimsDesk()(address)")" "$CLAIMS"
require_addr "$(cast call --json --rpc-url "$RPC" "$COVER" "registry()(address)")" "$REGISTRY"
require_addr "$(cast call --json --rpc-url "$RPC" "$COVER" "factory()(address)")" "$FACTORY"
require_addr "$(cast call --json --rpc-url "$RPC" "$COVER" "treasury()(address)")" "$TREASURY"
require_addr "$(cast call --json --rpc-url "$RPC" "$REGISTRY" "prover()(address)")" "$PROVER"
require_addr "$(cast call --json --rpc-url "$RPC" "$CLAIMS" "flags()(address)")" "$FLAGS"
flagger_ok=$(call_one "$(cast call --json --rpc-url "$RPC" "$FLAGS" "flaggers(address)(bool)" "$FLAGGER")" 0)
flagger2_ok=$(call_one "$(cast call --json --rpc-url "$RPC" "$FLAGS" "flaggers(address)(bool)" "$FLAGGER_2")" 0)
[[ "$flagger_ok" == "true" && "$flagger2_ok" == "true" ]] || { echo "flaggers were not listed" >&2; exit 1; }
reviewer_a=$(call_one "$(cast call --json --rpc-url "$RPC" "$CLAIMS" "reviewerA()(address)")" 0)
[[ "${reviewer_a,,}" == "${REVIEWER_A,,}" ]] || { echo "reviewer A was not configured" >&2; exit 1; }
IMPLEMENTATION=$(call_one "$(cast call --json --rpc-url "$RPC" "$FACTORY" "implementation()(address)")" 0)
VAULT_CODEHASH=$(call_one "$(cast call --json --rpc-url "$RPC" "$FACTORY" "vaultCodehash()(bytes32)")" 0)
echo "pool ${POOL}"
echo "factory ${FACTORY} implementation ${IMPLEMENTATION}"
echo "registry ${REGISTRY} cover ${COVER} claims ${CLAIMS} flags ${FLAGS}"
echo "vault codehash ${VAULT_CODEHASH}"

mkdir -p "$(dirname "$CERT")" "$(dirname "$OUT")"
echo "prove policy chip from fork bytes"
XLAYER_RPC_URL="$RPC" npm run ceiling -- prove "$PROCESSOR" "$POLICY_CHIP" \
  --vault-codehash "$VAULT_CODEHASH" --rpc "$RPC" --out "$CERT"
XLAYER_RPC_URL="$RPC" npm run ceiling -- verify "$CERT" --vault-codehash "$VAULT_CODEHASH" --rpc "$RPC"
JSON_HASH=$(node --input-type=module -e 'import {readFileSync} from "node:fs"; import {keccak256} from "ethers"; process.stdout.write(keccak256(readFileSync(process.argv[1])));' "$CERT")
echo "certificate file ${CERT}"
echo "certificate json hash ${JSON_HASH}"

eval "$(python3 - "$CERT" <<'PY'
import json, sys
cert = json.load(open(sys.argv[1]))
params = cert["params"]
keys = ["capTx", "capTxNew", "capDay", "capDayNew", "holdAbove", "hourStart", "hourEnd"]
print("LIMITS=" + ",".join(str(params[key]) for key in keys))
print("CERT_NETLIST=" + cert["netlistKeccak"])
print("CERT_BLOCK=" + str(cert["block"]))
PY
)"
NETLIST_HASH=$(cast keccak "$(cast call "$PROCESSOR" "netlist(uint256)(bytes)" "$POLICY_CHIP" --rpc-url "$RPC")")
[[ "${NETLIST_HASH,,}" == "${CERT_NETLIST,,}" ]] || { echo "netlist hash does not match the certificate" >&2; exit 1; }
[[ "${VAULT_CODEHASH,,}" == "$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["vaultCodehash"])' "$CERT" | tr 'A-F' 'a-f')" ]] || {
  echo "vault codehash does not match the certificate" >&2
  exit 1
}
IFS=',' read -r CAP_TX CAP_TX_NEW CAP_DAY CAP_DAY_NEW HOLD_ABOVE HOUR_START HOUR_END <<<"$LIMITS"
CERT_TUPLE="(${POLICY_CHIP},${NETLIST_HASH},${VAULT_CODEHASH},${JSON_HASH},(${CAP_TX},${CAP_TX_NEW},${CAP_DAY},${CAP_DAY_NEW},${HOLD_ABOVE},${HOUR_START},${HOUR_END}))"
CERT_ID=$(call_one "$(cast call --json --rpc-url "$RPC" "$REGISTRY" \
  "certificateId((uint256,bytes32,bytes32,bytes32,(uint16,uint16,uint16,uint16,uint16,uint8,uint8)))(bytes32)" \
  "$CERT_TUPLE")" 0)
echo "certificate id ${CERT_ID}"

register_with_cli=0
if grep -Eq 'register' prover/cli.ts && grep -Eq -- '--cert' prover/cli.ts; then
  register_with_cli=1
fi

send() {
  local label=$1
  shift
  local out
  if ! out=$(cast send --json --unlocked --rpc-url "$RPC" "$@"); then
    echo "transaction failed: ${label}" >&2
    exit 1
  fi
  local status hash
  status=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["status"])' "$out")
  hash=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["transactionHash"])' "$out")
  [[ "$status" == "0x1" || "$status" == "1" ]] || { echo "${label} status ${status} ${hash}" >&2; exit 1; }
  printf '%s\t%s\n' "$label" "$hash" >>"$LEDGER"
  echo "tx ${label} ${hash}"
  SEND_LOGS=$out
}

if [[ "$register_with_cli" == 1 ]]; then
  echo "register certificate with ceiling register"
  # CE-02 signs with CEILING_PROVER_KEY. On this loopback fork the key is derived
  # from Anvil's public development mnemonic at the prover index. It is not printed.
  prover_key=$(cast wallet private-key "test test test test test test test test test test test junk" 6)
  derived=$(cast wallet address --private-key "$prover_key")
  if [[ "${derived,,}" != "${PROVER,,}" ]]; then
    unset prover_key
    echo "derived prover does not match the rehearsal prover" >&2
    exit 1
  fi
  register_out="${WORK}/register.json"
  set +e
  XLAYER_RPC_URL="$RPC" CEILING_PROVER_KEY="$prover_key" \
    npm run ceiling -- register --cert "$CERT" --registry "$REGISTRY" --rpc "$RPC" --broadcast --out "$register_out"
  register_rc=$?
  unset prover_key
  set -e
  [[ "$register_rc" -eq 0 ]] || { echo "ceiling register failed" >&2; exit 1; }
  register_tx=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("tx",""))' "$register_out")
  if [[ "$register_tx" =~ ^0x[0-9a-fA-F]{64}$ ]]; then
    printf '%s\t%s\n' "register-certificate" "$register_tx" >>"$LEDGER"
    echo "tx register-certificate ${register_tx}"
  else
    echo "ceiling register did not return a transaction hash" >&2
    exit 1
  fi
else
  # TODO(CE-02): switch this cast send to
  #   ceiling register --cert "$CERT" --registry "$REGISTRY" --rpc "$RPC" --broadcast
  # once that command lands. It should publish this same certificate JSON.
  echo "TODO(CE-02): ceiling register is not on this branch. Registering with cast from the prover."
  send register-certificate --from "$PROVER" --value 0 "$REGISTRY" \
    "register((uint256,bytes32,bytes32,bytes32,(uint16,uint16,uint16,uint16,uint16,uint8,uint8)),bytes)" \
    "$CERT_TUPLE" 0x
fi
valid=$(call_one "$(cast call --json --rpc-url "$RPC" "$REGISTRY" "isValid(bytes32)(bool)" "$CERT_ID")" 0)
[[ "$valid" == "true" ]] || { echo "certificate ${CERT_ID} is not valid after registration" >&2; exit 1; }

echo "seed pool, create vault, buy cover"
send approve-pool --from "$OWNER" "$USDT0" "approve(address,uint256)" "$POOL" "$POOL_SEED"
send deposit-pool --from "$OWNER" "$POOL" "deposit(uint256)" "$POOL_SEED"
send create-vault --from "$OWNER" "$FACTORY" "create(address,address,address,uint256)" \
  "$OWNER" "$AGENT" "$PROCESSOR" "$POLICY_CHIP"
VAULT=$(python3 -c 'import json,sys; logs=json.loads(sys.argv[1])["logs"]; topic="0x4dda9a6d0ba03769e9813c47681795a7210f951e6ef31e64772e13b9ea0f1406";
match=[log for log in logs if log["topics"][0].lower()==topic];
assert len(match)==1, match; print("0x"+match[0]["topics"][1][-40:])' "$SEND_LOGS")
VAULT=$(cast to-check-sum-address "$VAULT")
echo "vault ${VAULT}"
send fund-vault --from "$OWNER" "$USDT0" "transfer(address,uint256)" "$VAULT" "$VAULT_SEED"
QUOTE=$(call_one "$(cast call --json --rpc-url "$RPC" "$COVER" "quote(bytes32,uint32)(uint256)" "$CERT_ID" "$LIMIT")" 0)
[[ "$QUOTE" == 109 ]] || { echo "expected premium 109 cents, got ${QUOTE}" >&2; exit 1; }
PREMIUM=$((QUOTE * 10000))
send approve-premium --from "$OWNER" "$USDT0" "approve(address,uint256)" "$COVER" "$PREMIUM"
send buy-cover --from "$OWNER" "$COVER" "buy(address,bytes32,uint32)" "$VAULT" "$CERT_ID" "$LIMIT"
POLICY_NUM=$(call_one "$(cast call --json --rpc-url "$RPC" "$COVER" "policyCount()(uint256)")" 0)
echo "policy ${POLICY_NUM} premium ${PREMIUM}"

pay() {
  local label=$1 amount=$2 memo=$3
  send "$label" --from "$AGENT" "$VAULT" "pay(address,uint256,bytes32)" "$PAYEE" "$amount" "$memo"
  local pay_id outcome
  pay_id=$(call_one "$(cast call --json --rpc-url "$RPC" "$VAULT" "paymentCount()(uint256)")" 0)
  outcome=$(call_one "$(cast call --json --rpc-url "$RPC" "$VAULT" "payment(uint256)(address,uint64,uint8,bool,uint256,uint256,bytes32)" "$pay_id")" 2)
  echo "payment ${pay_id} outcome ${outcome} amount ${amount}"
  LAST_PAY_ID=$pay_id
  LAST_OUTCOME=$outcome
}

echo "stage over-cap payments, then the flagged-payee payment"
pay pay-over-cap "$PAY_REFUSE" "$(cast keccak "over-cap")"
[[ "$LAST_PAY_ID" == 1 && "$LAST_OUTCOME" == 0 ]] || { echo "over-cap payment was not refused" >&2; exit 1; }
REFUSED_PAY=$LAST_PAY_ID
pay pay-over-hold "$PAY_HOLD" "$(cast keccak "over-hold")"
[[ "$LAST_PAY_ID" == 2 && "$LAST_OUTCOME" == 2 ]] || { echo "over-hold payment was not held" >&2; exit 1; }
HELD_PAY=$LAST_PAY_ID
pay pay-flagged-payee "$PAY_OK" "$(cast keccak "flagged-payee")"
[[ "$LAST_PAY_ID" == 3 && "$LAST_OUTCOME" == 1 ]] || { echo "flagged-payee payment was not paid" >&2; exit 1; }
PAID_PAY=$LAST_PAY_ID

EVIDENCE=$(cast keccak "fork-rehearsal staged loss")
echo "flag, file, settle"
send flag-payee --from "$FLAGGER" "$FLAGS" "flag(address,uint8,bytes32)" "$PAYEE" 3 "$EVIDENCE"
first_flag=$(call_one "$(cast call --json --rpc-url "$RPC" "$FLAGS" "flaggedAt(address)(uint64)" "$PAYEE")" 0)
[[ "$first_flag" == 0 ]] || { echo "one confirmation published the flag" >&2; exit 1; }
send flag-payee-2 --from "$FLAGGER_2" "$FLAGS" "flag(address,uint8,bytes32)" "$PAYEE" 3 "$EVIDENCE"
second_flag=$(call_one "$(cast call --json --rpc-url "$RPC" "$FLAGS" "flaggedAt(address)(uint64)" "$PAYEE")" 0)
[[ "$second_flag" != 0 ]] || { echo "two confirmations did not publish the flag" >&2; exit 1; }
send file-claim --from "$OWNER" "$CLAIMS" "file(uint256,uint256,uint8,bytes32)" "$POLICY_NUM" "$PAID_PAY" 0 0x0000000000000000000000000000000000000000000000000000000000000000
CLAIM_ID=$(call_one "$(cast call --json --rpc-url "$RPC" "$CLAIMS" "claimCount()(uint256)")" 0)
send settle-claim --from "$OWNER" "$CLAIMS" "settle(uint256)" "$CLAIM_ID"
PAID_CENTS=$(call_one "$(cast call --json --rpc-url "$RPC" "$CLAIMS" "claims(uint256)(uint256,uint256,uint64,uint32,uint8,uint8,uint8,bytes32)" "$CLAIM_ID")" 3)
[[ "$PAID_CENTS" == 400 ]] || { echo "expected 400 cent payout, got ${PAID_CENTS}" >&2; exit 1; }

require_num "$(cast call --json --rpc-url "$RPC" "$USDT0" "balanceOf(address)(uint256)" "$PAYEE")" 5000000 "payee balance"
require_num "$(cast call --json --rpc-url "$RPC" "$USDT0" "balanceOf(address)(uint256)" "$VAULT")" 19000000 "vault balance"
require_num "$(cast call --json --rpc-url "$RPC" "$USDT0" "balanceOf(address)(uint256)" "$TREASURY")" 163500 "treasury fee"
require_num "$(cast call --json --rpc-url "$RPC" "$POOL" "totalAssets()(uint256)")" 196926500 "pool assets"
require_num "$(cast call --json --rpc-url "$RPC" "$POOL" "locked()(uint256)")" 136000000 "pool locked"
require_num "$(cast call --json --rpc-url "$RPC" "$POOL" "claimsPaid()(uint256)")" 4000000 "claims paid"
owner_of_vault=$(call_one "$(cast call --json --rpc-url "$RPC" "$VAULT" "owner()(address)")" 0)
agent_of_vault=$(call_one "$(cast call --json --rpc-url "$RPC" "$VAULT" "agent()(address)")" 0)
[[ "${owner_of_vault,,}" == "${OWNER,,}" && "${agent_of_vault,,}" == "${AGENT,,}" ]] || {
  echo "vault actors diverged" >&2
  exit 1
}
[[ "${owner_of_vault,,}" != "${DEPLOYER,,}" ]] || { echo "deployer must not own the vault" >&2; exit 1; }

REGISTRATION=cast
REGISTER_NOTE="TODO(CE-02): ceiling register is not on this branch. CertificateRegistry.register was sent with cast from the prover. Switch to: ceiling register --cert deployments/fork-rehearsal-cert.json --registry ${REGISTRY} --rpc ${RPC} --broadcast"
if [[ "$register_with_cli" == 1 ]]; then
  REGISTRATION=cli
  REGISTER_NOTE="Registered with ceiling register."
fi

python3 - "$OUT" "$LEDGER" <<PY
import json, pathlib, sys
out, ledger = sys.argv[1], sys.argv[2]
txs = []
for line in pathlib.Path(ledger).read_text().splitlines():
    if not line.strip():
        continue
    label, digest = line.split("\t")
    txs.append({"label": label, "hash": digest})
body = {
  "chainId": 196,
  "fork": True,
  "forkUrl": "${FORK_URL}",
  "forkBlock": int("${FORK_BLOCK}"),
  "forkBlockHash": "${FORK_HASH}",
  "anvilRpc": "${RPC}",
  "token": "${USDT0}",
  "bem": "${BEM}",
  "processor": "${PROCESSOR}",
  "pricingChip": "${PRICING_ID}",
  "claimsChip": "${CLAIMS_ID}",
  "policyChip": "${POLICY_CHIP}",
  "factory": "${FACTORY}",
  "implementation": "${IMPLEMENTATION}",
  "registry": "${REGISTRY}",
  "cover": "${COVER}",
  "claims": "${CLAIMS}",
  "pool": "${POOL}",
  "flags": "${FLAGS}",
  "vault": "${VAULT}",
  "actors": {
    "deployer": "${DEPLOYER}",
    "owner": "${OWNER}",
    "agent": "${AGENT}",
    "prover": "${PROVER}",
    "flagger": "${FLAGGER}",
    "flagger2": "${FLAGGER_2}",
    "reviewerA": "${REVIEWER_A}",
    "reviewerB": "${REVIEWER_B}",
    "reviewerC": "${REVIEWER_C}",
    "treasury": "${TREASURY}",
    "payee": "${PAYEE}",
  },
  "certificate": {
    "id": "${CERT_ID}",
    "jsonHash": "${JSON_HASH}",
    "file": "deployments/fork-rehearsal-cert.json",
    "block": int("${CERT_BLOCK}"),
    "registration": "${REGISTRATION}",
  },
  "policyId": int("${POLICY_NUM}"),
  "payments": [
    {"payId": int("${REFUSED_PAY}"), "amount": "${PAY_REFUSE}", "outcome": "Refused"},
    {"payId": int("${HELD_PAY}"), "amount": "${PAY_HOLD}", "outcome": "Held"},
    {"payId": int("${PAID_PAY}"), "amount": "${PAY_OK}", "outcome": "Paid", "payee": "${PAYEE}"},
  ],
  "claimId": int("${CLAIM_ID}"),
  "payoutBaseUnits": "4000000",
  "quoteCents": int("${QUOTE}"),
  "checks": {
    "payeeBalance": "5000000",
    "vaultBalance": "19000000",
    "treasuryBalance": "163500",
    "poolAssets": "196926500",
    "poolLocked": "136000000",
    "claimsPaid": "4000000",
  },
  "transactions": txs,
  "notes": [
    "${REGISTER_NOTE}",
    "CE-03 is not on this branch. CoverPool has no payout breaker and ClaimsDesk has no per-term claim cap. This run settled one in-limit Trigger A claim and did not stub that payout.",
    "Funding used anvil_setBalance for OKB and anvil_setStorageAt for BEM and USDT0. Those writes are not transactions.",
    "Eval samples per chip: ${EVAL_CASES}.",
  ],
}
path = pathlib.Path(out)
path.write_text(json.dumps(body, indent=2) + "\n")
print(f"wrote {path} ({len(txs)} transactions)")
PY

echo "rehearsal green"
echo "deployer ${DEPLOYER}"
echo "owner ${OWNER} agent ${AGENT} prover ${PROVER} flagger ${FLAGGER} treasury ${TREASURY} payee ${PAYEE}"
echo "refused pay #${REFUSED_PAY} held pay #${HELD_PAY} paid pay #${PAID_PAY} claim #${CLAIM_ID} payout 4000000"
