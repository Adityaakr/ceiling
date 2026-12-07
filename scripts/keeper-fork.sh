#!/usr/bin/env bash
# Keeper rehearsal on a local Anvil fork of X Layer.
# Sends only to the loopback Anvil process this script starts.
# No private key is read from the environment or written to disk.
# Anvil accounts 0, 1, and 5 are skipped: at the pinned block they already
# have EIP-7702 delegation and cannot receive the NAND mint.

set -euo pipefail

if [[ -d "${HOME}/.foundry/bin" ]]; then
  export PATH="${HOME}/.foundry/bin:${PATH}"
fi
if [[ -s "${HOME}/.nvm/nvm.sh" ]]; then
  node_major=$(node -v 2>/dev/null | sed 's/v\([0-9]*\).*/\1/' || echo 0)
  if [[ "${node_major}" -lt 22 ]]; then
    # shellcheck disable=SC1090
    . "${HOME}/.nvm/nvm.sh"
    nvm use 24 >/dev/null 2>&1 || nvm use 22 >/dev/null 2>&1 || true
  fi
fi

for tool in anvil cast forge node npm python3 git; do
  command -v "$tool" >/dev/null 2>&1 || { echo "missing ${tool}" >&2; exit 1; }
done

if env | grep -q '^CEILING_.*_KEY='; then
  echo "Refusing to run with a CEILING_*_KEY set. This rehearsal uses unlocked Anvil accounts only." >&2
  exit 1
fi

root=$(git rev-parse --show-toplevel)
cd "$root"

FORK_URL=${CEILING_FORK_URL:-https://rpc.xlayer.tech}
FORK_BLOCK=${CEILING_FORK_BLOCK:-77763195}
PORT=${CEILING_FORK_PORT:-18548}
EVAL_CASES=${CEILING_FORK_EVAL_CASES:-1}
RPC="http://127.0.0.1:${PORT}"
[[ "$RPC" =~ ^http://127\.0\.0\.1:[0-9]+$ ]] || { echo "internal RPC must be loopback" >&2; exit 1; }

DEPLOYER=0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC
OWNER=0x90F79bf6EB2c4f870365E785982E1f101E93b906
AGENT=0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65
PROVER=0x976EA74026E726554dB657fA54763abd0C3a0aa9
FLAGGER=0x14dC79964da2C08b23698B3D3cc7Ca32193d9955
FLAGGER_2=0xBcd4042DE499D14e55001CcbB24a551F3b954096
REVIEWER_A=0x71bE63f3384f5fb98995898A86B02Fb2426c5788
REVIEWER_B=0xFABB0ac9d68B0B445fB7357272Ff202C5651694a
REVIEWER_C=0x1CBd3b2770909D4e10f157cABC84C7264073C9Ec
GUARDIAN=0xce100000000000000000000000000000000000d2
FLAG_OWNER=0xce100000000000000000000000000000000000d3
PRICING_ADMIN=0xce100000000000000000000000000000000000d4
TREASURY=0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f
PAYEE=0xa0Ee7A142d267C1f36714E4a8F75612F20a79720
USDT0=0x779Ded0c9e1022225f8E0630b35a9b54bE713736
BEM=0x60e62Efa9405d6873C5deaBD4E6CC91c25363952
TAPE_FACTORY=0x1f09daefa827f02cbb40967cc91b259763760761
POOL_SEED=200000000
VAULT_SEED=20000000
LIMIT=14000
PAY_OK=5000000
OKB_WEI=10000000000000000000
BEM_UNITS=20000000

WORK=$(mktemp -d /tmp/ceiling-keeper.XXXXXX)
ANVIL_LOG="${WORK}/anvil.log"
ANVIL_PID=
cleanup() {
  local status=$?
  if [[ -n "${ANVIL_PID}" ]] && kill -0 "$ANVIL_PID" >/dev/null 2>&1; then
    if [[ "$status" -ne 0 || "${CEILING_KEEP_ANVIL:-0}" == 1 ]]; then
      echo "Anvil still running pid ${ANVIL_PID} at ${RPC} (exit ${status}). Log: ${ANVIL_LOG}" >&2
    else
      kill "$ANVIL_PID" >/dev/null 2>&1 || true
      wait "$ANVIL_PID" 2>/dev/null || true
    fi
  fi
}
trap cleanup EXIT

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
  echo "port ${PORT} is already in use" >&2
  exit 1
fi

echo "fork source (read-only): ${FORK_URL} block ${FORK_BLOCK}"
nohup anvil --fork-url "$FORK_URL" --fork-block-number "$FORK_BLOCK" --chain-id 196 \
  --host 127.0.0.1 --port "$PORT" >"$ANVIL_LOG" 2>&1 &
ANVIL_PID=$!
for _ in $(seq 1 120); do
  if cast chain-id --rpc-url "$RPC" >/dev/null 2>&1; then break; fi
  if ! kill -0 "$ANVIL_PID" >/dev/null 2>&1; then
    echo "Anvil exited during startup" >&2
    tail -n 40 "$ANVIL_LOG" >&2 || true
    exit 1
  fi
  sleep 0.25
done
[[ "$(cast chain-id --rpc-url "$RPC")" == 196 ]] || { echo "expected chain id 196" >&2; exit 1; }
[[ "$(cast block-number --rpc-url "$RPC")" == "$FORK_BLOCK" ]] || { echo "unexpected fork head" >&2; exit 1; }

for account in "$DEPLOYER" "$OWNER" "$AGENT" "$PROVER" "$FLAGGER" "$FLAGGER_2" \
  "$REVIEWER_A" "$REVIEWER_B" "$REVIEWER_C" "$GUARDIAN" "$FLAG_OWNER" "$PRICING_ADMIN" "$TREASURY" "$PAYEE"; do
  code=$(cast code "$account" --rpc-url "$RPC")
  [[ "$code" == "0x" ]] || { echo "${account} has code on this fork" >&2; exit 1; }
  cast rpc anvil_impersonateAccount "$account" --rpc-url "$RPC" >/dev/null
  cast rpc anvil_setBalance "$account" "$(cast to-hex "$OKB_WEI")" --rpc-url "$RPC" >/dev/null
done

python3 - "$RPC" "$BEM" "$DEPLOYER" "$BEM_UNITS" "$USDT0" "$OWNER" 250000000 <<'PY'
import json, subprocess, sys, urllib.request
rpc = sys.argv[1]
jobs = [(sys.argv[2], sys.argv[3], int(sys.argv[4]), "BEM"), (sys.argv[5], sys.argv[6], int(sys.argv[7]), "USDT0")]

def rpc_call(method, params):
    req = urllib.request.Request(rpc, data=json.dumps({"jsonrpc":"2.0","id":1,"method":method,"params":params}).encode(), headers={"content-type":"application/json"})
    body = json.load(urllib.request.urlopen(req))
    if "error" in body:
        raise SystemExit(body["error"])
    return body["result"]

def fund(token, account, amount, symbol):
    data = subprocess.check_output(["cast", "calldata", "balanceOf(address)", account], text=True).strip()
    def balance():
        return int(rpc_call("eth_call", [{"to": token, "data": data}, "latest"]), 16)
    bal = balance()
    trace = rpc_call("debug_traceCall", [{"to": token, "data": data}, "latest", {"tracer": "prestateTracer"}])
    storage = {}
    for addr, state in trace.items():
        if isinstance(state, dict) and addr.lower() == token.lower():
            storage = state.get("storage") or {}
    if not storage:
        raise SystemExit(f"no storage reads for {symbol} balanceOf")
    for slot, raw in storage.items():
        if not slot.startswith("0x"):
            slot = "0x" + slot
        if not raw.startswith("0x"):
            raw = "0x" + raw
        if int(raw, 16) != bal:
            continue
        new = "0x" + format(amount, "064x")
        rpc_call("anvil_setStorageAt", [token, slot, new])
        if balance() == amount:
            print(f"funded {symbol} {account} {amount} slot {slot}")
            return
        rpc_call("anvil_setStorageAt", [token, slot, raw])
    raise SystemExit(f"unable to locate the {symbol} balance slot")

for token, account, amount, symbol in jobs:
    fund(token, account, amount, symbol)
PY

if [[ ! -d node_modules/ethers ]]; then npm ci; fi
export PATH="${root}/node_modules/.bin:${PATH}"
echo "work ${WORK}"
TAPE_STATE="${WORK}/tapeout-state.json"
echo "tape-out (${EVAL_CASES} eval sample per chip)"
XLAYER_RPC_URL="$RPC" CEILING_FORK_SEND=1 CEILING_FORK_EVAL_CASES="$EVAL_CASES" \
  CEILING_DEPLOYER="$DEPLOYER" CEILING_CPU_NAME=Ceiling CEILING_TAPEOUT_STATE="$TAPE_STATE" \
  npm run tapeout >"${WORK}/tapeout.log"
python3 - "$TAPE_STATE" "$WORK/tape.env" <<'PY'
import json, sys
state = json.load(open(sys.argv[1]))
ids = state["ids"]
open(sys.argv[2], "w").write(
    f'PROCESSOR={state["processor"]}\nPRICING_ID={ids["pricing"]}\nCLAIMS_ID={ids["claims"]}\nPOLICY_CHIP={ids["policy"]}\n')
PY
# shellcheck disable=SC1091
source "$WORK/tape.env"
echo "processor ${PROCESSOR} pricing #${PRICING_ID} claims #${CLAIMS_ID} policy #${POLICY_CHIP}"

BROADCAST_DIR="${WORK}/broadcast"
mkdir -p "$BROADCAST_DIR"
XLAYER_RPC_URL="$RPC" CEILING_FORK_SEND=1 CEILING_FORK_UNLOCKED=1 \
  CEILING_USDT0="$USDT0" CEILING_PROCESSOR="$PROCESSOR" CEILING_PRICING_CHIP="$PRICING_ID" \
  CEILING_CLAIMS_CHIP="$CLAIMS_ID" CEILING_TREASURY="$TREASURY" CEILING_PROVER="$PROVER" \
  CEILING_FLAGGER="$FLAGGER" CEILING_FLAGGER_2="$FLAGGER_2" \
  CEILING_REVIEWER_A="$REVIEWER_A" CEILING_REVIEWER_B="$REVIEWER_B" CEILING_REVIEWER_C="$REVIEWER_C" \
  CEILING_GUARDIAN="$GUARDIAN" CEILING_FLAG_OWNER="$FLAG_OWNER" CEILING_PRICING_ADMIN="$PRICING_ADMIN" \
  CEILING_DEPLOYER="$DEPLOYER" CEILING_CERT_BOND=0 \
  FOUNDRY_BROADCAST="$BROADCAST_DIR" contracts/script/local-fork.sh deploy >"${WORK}/deploy.log"

python3 - "$BROADCAST_DIR" "$WORK/deploy.env" "$root/contracts/broadcast" <<'PY'
import json, pathlib, sys
broadcast, env_path, fallback = sys.argv[1], sys.argv[2], sys.argv[3]
found = list(pathlib.Path(broadcast).glob("**/Deploy.s.sol/196/run-latest.json"))
if not found:
    found = list(pathlib.Path(fallback).glob("**/Deploy.s.sol/196/run-latest.json"))
if len(found) != 1:
    raise SystemExit(f"expected one deploy journal, found {len(found)}")
data = json.load(open(found[0]))
wanted = {"CoverPool": "POOL", "VaultFactory": "FACTORY", "CertificateRegistry": "REGISTRY",
          "CoverDesk": "COVER", "FlagRegistry": "FLAGS", "ClaimsDesk": "CLAIMS"}
addresses = {}
receipts = {((item.get("transactionHash") or "").lower()): item for item in data.get("receipts") or []}
for tx in data.get("transactions", []):
    if tx.get("transactionType") != "CREATE":
        continue
    name = tx.get("contractName")
    addr = tx.get("contractAddress") or tx.get("address")
    if not addr:
        addr = (receipts.get((tx.get("hash") or "").lower()) or {}).get("contractAddress")
    if name and addr:
        addresses[name] = addr
    for extra in tx.get("additionalContracts") or []:
        if extra.get("contractName") and (extra.get("address") or extra.get("contractAddress")):
            addresses[extra["contractName"]] = extra.get("address") or extra["contractAddress"]
missing = [name for name in wanted if name not in addresses]
if missing:
    raise SystemExit("missing " + ", ".join(missing))
open(env_path, "w").write("".join(f"{var}={addresses[name]}\n" for name, var in wanted.items()))
PY
# shellcheck disable=SC1091
source "$WORK/deploy.env"
for contract_var in POOL FACTORY REGISTRY COVER FLAGS CLAIMS; do
  printf -v "$contract_var" '%s' "$(cast to-check-sum-address "${!contract_var}")"
done
echo "cover ${COVER} flags ${FLAGS} factory ${FACTORY}"

call_one() {
  python3 -c 'import json,sys; v=json.loads(sys.argv[1])[int(sys.argv[2])]; print("true" if v is True else "false" if v is False else v)' "$1" "$2"
}
flagger_ok=$(call_one "$(cast call --json --rpc-url "$RPC" "$FLAGS" "flaggers(address)(bool)" "$FLAGGER")" 0)
[[ "$flagger_ok" == "true" ]] || { echo "flagger was not listed" >&2; exit 1; }
VAULT_CODEHASH=$(call_one "$(cast call --json --rpc-url "$RPC" "$FACTORY" "vaultCodehash()(bytes32)")" 0)
CERT="${WORK}/cert.json"
XLAYER_RPC_URL="$RPC" npm run ceiling -- prove "$PROCESSOR" "$POLICY_CHIP" \
  --vault-codehash "$VAULT_CODEHASH" --rpc "$RPC" --out "$CERT" >"${WORK}/prove.log"
eval "$(python3 - "$CERT" <<'PY'
import json, sys
cert = json.load(open(sys.argv[1]))
params = cert["params"]
keys = ["capTx", "capTxNew", "capDay", "capDayNew", "holdAbove", "hourStart", "hourEnd"]
print("LIMITS=" + ",".join(str(params[key]) for key in keys))
print("CERT_NETLIST=" + cert["netlistKeccak"])
PY
)"
JSON_HASH=$(node --input-type=module -e 'import {readFileSync} from "node:fs"; import {keccak256} from "ethers"; process.stdout.write(keccak256(readFileSync(process.argv[1])));' "$CERT")
NETLIST_HASH=$(cast keccak "$(cast call "$PROCESSOR" "netlist(uint256)(bytes)" "$POLICY_CHIP" --rpc-url "$RPC")")
[[ "$(printf '%s' "$NETLIST_HASH" | tr '[:upper:]' '[:lower:]')" == "$(printf '%s' "$CERT_NETLIST" | tr '[:upper:]' '[:lower:]')" ]] || { echo "netlist hash mismatch" >&2; exit 1; }
IFS=',' read -r CAP_TX CAP_TX_NEW CAP_DAY CAP_DAY_NEW HOLD_ABOVE HOUR_START HOUR_END <<<"$LIMITS"
CERT_TUPLE="(${POLICY_CHIP},${NETLIST_HASH},${VAULT_CODEHASH},${JSON_HASH},(${CAP_TX},${CAP_TX_NEW},${CAP_DAY},${CAP_DAY_NEW},${HOLD_ABOVE},${HOUR_START},${HOUR_END}))"

send() {
  local label=$1
  shift
  local out
  if ! out=$(cast send --json --unlocked --rpc-url "$RPC" "$@"); then
    echo "transaction failed: ${label}" >&2
    exit 1
  fi
  python3 - "$label" "$out" "${WORK}/last-send.json" <<'PY'
import json, pathlib, sys
label, raw, dest = sys.argv[1], sys.argv[2], sys.argv[3]
body = json.loads(raw)
status = body.get("status")
if status not in ("0x1", 1, "1"):
    raise SystemExit(f"{label} status {status}")
pathlib.Path(dest).write_text(raw)
print(f"tx {label} {body['transactionHash']}")
PY
}

send register-certificate --from "$PROVER" "$REGISTRY" \
  "register((uint256,bytes32,bytes32,bytes32,(uint16,uint16,uint16,uint16,uint16,uint8,uint8)),bytes)" \
  "$CERT_TUPLE" 0x
send approve-pool --from "$OWNER" "$USDT0" "approve(address,uint256)" "$POOL" "$POOL_SEED"
send deposit-pool --from "$OWNER" "$POOL" "deposit(uint256)" "$POOL_SEED"
send create-vault --from "$OWNER" "$FACTORY" "create(address,address,address,uint256)" \
  "$OWNER" "$AGENT" "$PROCESSOR" "$POLICY_CHIP"
TOPIC=$(cast keccak "VaultCreated(address,address,address,uint256)")
VAULT=$(python3 -c 'import json,sys; logs=json.load(open(sys.argv[1]))["logs"]; topic=sys.argv[2].lower();
match=[log for log in logs if log["topics"][0].lower()==topic];
assert len(match)==1; print("0x"+match[0]["topics"][1][-40:])' "${WORK}/last-send.json" "$TOPIC")
VAULT=$(cast to-check-sum-address "$VAULT")
CREATE_BLOCK=$(python3 -c 'import json,sys; print(int(json.load(open(sys.argv[1]))["blockNumber"], 16))' "${WORK}/last-send.json")
echo "vault ${VAULT} created in block ${CREATE_BLOCK}"
send fund-vault --from "$OWNER" "$USDT0" "transfer(address,uint256)" "$VAULT" "$VAULT_SEED"
CERT_ID=$(call_one "$(cast call --json --rpc-url "$RPC" "$REGISTRY" "certificateId((uint256,bytes32,bytes32,bytes32,(uint16,uint16,uint16,uint16,uint16,uint8,uint8)))(bytes32)" "$CERT_TUPLE")" 0)
QUOTE=$(call_one "$(cast call --json --rpc-url "$RPC" "$COVER" "quote(bytes32,uint32)(uint256)" "$CERT_ID" "$LIMIT")" 0)
[[ "$QUOTE" == 109 ]] || { echo "expected premium 109 cents, got ${QUOTE}" >&2; exit 1; }
send approve-premium --from "$OWNER" "$USDT0" "approve(address,uint256)" "$COVER" $((QUOTE * 10000))
send buy-cover --from "$OWNER" "$COVER" "buy(address,bytes32,uint32,uint256)" "$VAULT" "$CERT_ID" "$LIMIT" $((QUOTE * 10000))
POLICY_NUM=$(call_one "$(cast call --json --rpc-url "$RPC" "$COVER" "policyCount()(uint256)")" 0)
send pay-unapproved --from "$AGENT" "$VAULT" "pay(address,uint256,bytes32)" "$PAYEE" "$PAY_OK" "$(cast keccak "keeper-fork")"
PAY_HASH=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["transactionHash"])' "${WORK}/last-send.json")
PAY_BLOCK=$(python3 -c 'import json,sys; print(int(json.load(open(sys.argv[1]))["blockNumber"], 16))' "${WORK}/last-send.json")
OUTCOME=$(call_one "$(cast call --json --rpc-url "$RPC" "$VAULT" "payment(uint256)(address,uint64,uint8,bool,uint256,uint256,bytes32)" 1)" 2)
[[ "$OUTCOME" == 1 ]] || { echo "staged payment outcome ${OUTCOME}, expected Paid" >&2; exit 1; }
LOCKED_BEFORE=$(call_one "$(cast call --json --rpc-url "$RPC" "$POOL" "locked()(uint256)")" 0)
echo "paid unapproved ${PAY_HASH} block ${PAY_BLOCK} locked ${LOCKED_BEFORE}"

export XLAYER_RPC_URL="$RPC" CEILING_FLAGS="$FLAGS" CEILING_FLAGGER="$FLAGGER" CEILING_FLAGGER_2="$FLAGGER_2" \
  CEILING_REVIEWER_A="$REVIEWER_A" CEILING_REVIEWER_B="$REVIEWER_B" CEILING_REVIEWER_C="$REVIEWER_C" \
  CEILING_COVER="$COVER" CEILING_CLAIMS="$CLAIMS" CEILING_REGISTRY="$REGISTRY" \
  CEILING_KEEPER="$FLAGGER" CEILING_FACTORY="$FACTORY"
unset CEILING_FORK_SEND CEILING_MAINNET_SEND || true
CONFIRMATIONS=1
if got=$(cast call "$FLAGS" "CONFIRMATIONS()(uint256)" --rpc-url "$RPC" 2>/dev/null); then
  CONFIRMATIONS=$got
fi
echo "flag confirmations required: ${CONFIRMATIONS}"

EVIDENCE_DIR="${WORK}/evidence"
mkdir -p "$EVIDENCE_DIR"
echo "watch one poll from the vault creation block"
tsx api/keeper/watch.ts --once --from-block "$CREATE_BLOCK" --factory "$FACTORY" --claims "$CLAIMS" \
  --goplus --evidence-dir "$EVIDENCE_DIR" >"${WORK}/watch.out"
python3 - "$WORK/watch.out" "$PAYEE" "$VAULT" "$PAY_HASH" <<'PY'
import json, pathlib, sys
path, payee, vault, tx = sys.argv[1:]
lines = [json.loads(line) for line in pathlib.Path(path).read_text().splitlines() if line.strip()]
payments = [line for line in lines if line.get("type") == "unapproved-payment"]
matched = [line for line in payments if line["payee"].lower() == payee.lower() and line["outcome"] == "Paid"
           and line["vault"].lower() == vault.lower() and line["transactionHash"].lower() == tx.lower()]
if len(matched) != 1:
    raise SystemExit(f"expected one staged payment, saw {payments}")
goplus = [line for line in lines if line.get("type") == "goplus"]
if len(goplus) != 1:
    raise SystemExit(f"expected one goplus line, saw {goplus}")
print("goplus", "ok" if goplus[0].get("ok") else "degraded", goplus[0].get("error", goplus[0].get("evidenceFile", "")))
pathlib.Path(path).with_name("goplus.json").write_text(json.dumps(goplus[0]) + "\n")
PY

echo "flag stays dry-run without --send"
tsx api/keeper/flag.ts "$PAYEE" 1 "$CERT" >"${WORK}/flag-dry.out"
python3 - "$WORK/flag-dry.out" "$CERT" <<'PY'
import json, pathlib, subprocess, sys
report, cert = json.loads(pathlib.Path(sys.argv[1]).read_text()), sys.argv[2]
if report["mode"] != "dry-run" or report["simulation"] != "ok" or report["source"] != 1:
    raise SystemExit(report)
digest = subprocess.check_output(["node", "--input-type=module", "-e",
    'import {readFileSync} from "node:fs"; import {keccak256} from "ethers"; process.stdout.write(keccak256(readFileSync(process.argv[1])));',
    cert], text=True)
if report["evidence"] != digest:
    raise SystemExit("evidence hash mismatch")
print("dry-run", report["dryRunHash"])
PY
BEFORE=$(call_one "$(cast call --json --rpc-url "$RPC" "$FLAGS" "flaggedAt(address)(uint64)" "$PAYEE")" 0)
[[ "$BEFORE" == 0 ]] || { echo "dry-run flagged the payee" >&2; exit 1; }

echo "flag send refuses without the fork gate"
set +e
tsx api/keeper/flag.ts "$PAYEE" 1 "$CERT" --send >"${WORK}/flag-refused.out" 2>"${WORK}/flag-refused.err"
refused=$?
set -e
[[ "$refused" -ne 0 ]] || { echo "ungated send returned success" >&2; exit 1; }
grep -q "CEILING_FORK_SEND" "${WORK}/flag-refused.err"
echo "flag send refuses mainnet flags on the loopback fork"
set +e
CEILING_MAINNET_SEND=1 tsx api/keeper/flag.ts "$PAYEE" 1 "$CERT" --send --confirm "0x$(printf 'ab%.0s' {1..32})" \
  >"${WORK}/flag-mainnet.out" 2>"${WORK}/flag-mainnet.err"
mainnet_status=$?
set -e
[[ "$mainnet_status" -ne 0 ]] || { echo "loopback accepted a mainnet send" >&2; exit 1; }
grep -q "loopback" "${WORK}/flag-mainnet.err"
AFTER_REFUSAL=$(call_one "$(cast call --json --rpc-url "$RPC" "$FLAGS" "flaggedAt(address)(uint64)" "$PAYEE")" 0)
[[ "$AFTER_REFUSAL" == 0 ]] || { echo "a refused send changed the registry" >&2; exit 1; }

echo "a mismatched flagger key is not printed"
python3 - "$PAYEE" "$CERT" "$RPC" "$FLAGS" "$FLAGGER" <<'PY'
import os, secrets, subprocess, sys
payee, evidence, rpc, flags, flagger = sys.argv[1:]
key = "0x" + secrets.token_hex(32)
env = os.environ.copy()
env["CEILING_FLAGGER_KEY"] = key
env["XLAYER_RPC_URL"] = rpc
env["CEILING_FLAGS"] = flags
env["CEILING_FLAGGER"] = flagger
proc = subprocess.run(["tsx", "api/keeper/flag.ts", payee, "1", evidence], env=env, text=True, capture_output=True)
blob = proc.stdout + proc.stderr
if key in blob or key[2:] in blob:
    raise SystemExit("key material appeared in keeper output")
if proc.returncode == 0:
    raise SystemExit("mismatched key was accepted")
print("mismatched key refused without appearing in output")
PY

GOPLUS_FILE=$(python3 -c 'import json,sys; body=json.load(open(sys.argv[1])); print(body.get("evidenceFile",""))' "${WORK}/goplus.json")
if [[ -n "$GOPLUS_FILE" && -s "$GOPLUS_FILE" ]]; then
  FLAG_FILE="$GOPLUS_FILE"
  echo "flagging the GoPlus response"
else
  FLAG_FILE="${WORK}/local-evidence.bin"
  printf 'keeper fork local evidence' >"$FLAG_FILE"
  echo "GoPlus did not write evidence; flagging a local file"
fi
echo "flag send on the fork"
CEILING_FORK_SEND=1 tsx api/keeper/flag.ts "$PAYEE" 1 "$FLAG_FILE" --send >"${WORK}/flag-send.out"
python3 - "$WORK/flag-send.out" "$FLAG_FILE" <<'PY'
import json, pathlib, subprocess, sys
report, evidence = json.loads(pathlib.Path(sys.argv[1]).read_text()), sys.argv[2]
if report["mode"] != "fork" or not report.get("transactions"):
    raise SystemExit(report)
digest = subprocess.check_output(["node", "--input-type=module", "-e",
    'import {readFileSync} from "node:fs"; import {keccak256} from "ethers"; process.stdout.write(keccak256(readFileSync(process.argv[1])));',
    evidence], text=True)
if report["evidence"] != digest:
    raise SystemExit("sent evidence hash mismatch")
print("flagged", report["transactions"][0])
PY
FLAGGED=$(call_one "$(cast call --json --rpc-url "$RPC" "$FLAGS" "flags(address)(uint64,uint8,bytes32,uint8)" "$PAYEE")" 0)
SOURCE=$(call_one "$(cast call --json --rpc-url "$RPC" "$FLAGS" "flags(address)(uint64,uint8,bytes32,uint8)" "$PAYEE")" 1)
STORED=$(call_one "$(cast call --json --rpc-url "$RPC" "$FLAGS" "flags(address)(uint64,uint8,bytes32,uint8)" "$PAYEE")" 2)
VISIBLE=$(call_one "$(cast call --json --rpc-url "$RPC" "$FLAGS" "flaggedAt(address)(uint64)" "$PAYEE")" 0)
if [[ "$CONFIRMATIONS" == 1 ]]; then
  [[ "$FLAGGED" != 0 && "$VISIBLE" == "$FLAGGED" && "$SOURCE" == 1 ]] || {
    echo "flag storage ${FLAGGED} visible ${VISIBLE} source ${SOURCE}" >&2
    exit 1
  }
else
  # firstAt is recorded immediately. flaggedAt stays zero until the second flagger confirms.
  [[ "$FLAGGED" != 0 && "$VISIBLE" == 0 && "$SOURCE" == 1 ]] || {
    echo "first confirmation visible ${VISIBLE} firstAt ${FLAGGED} source ${SOURCE}" >&2
    exit 1
  }
  echo "second flagger confirmation"
  CEILING_FORK_SEND=1 tsx api/keeper/flag.ts "$PAYEE" 1 "$FLAG_FILE" --flagger 2 --send >"${WORK}/flag-second.out"
  VISIBLE=$(call_one "$(cast call --json --rpc-url "$RPC" "$FLAGS" "flaggedAt(address)(uint64)" "$PAYEE")" 0)
  [[ "$VISIBLE" == "$FLAGGED" ]] || { echo "flaggedAt ${VISIBLE} firstAt ${FLAGGED}" >&2; exit 1; }
fi
EXPECTED=$(node --input-type=module -e 'import {readFileSync} from "node:fs"; import {keccak256} from "ethers"; process.stdout.write(keccak256(readFileSync(process.argv[1])));' "$FLAG_FILE")
[[ "$(printf '%s' "$STORED" | tr '[:upper:]' '[:lower:]')" == "$(printf '%s' "$EXPECTED" | tr '[:upper:]' '[:lower:]')" ]] || { echo "stored evidence ${STORED} != ${EXPECTED}" >&2; exit 1; }

echo "expire finds nothing before the claim window"
tsx api/keeper/expire.ts >"${WORK}/expire-early.out"
python3 -c 'import json,sys; body=json.load(open(sys.argv[1])); assert body["policies"]==[]' "${WORK}/expire-early.out"
REMAINING_EARLY=$(call_one "$(cast call --json --rpc-url "$RPC" "$COVER" "policy(uint256)(address,bytes32,uint64,uint64,uint32,uint32,uint256)" "$POLICY_NUM")" 5)
[[ "$REMAINING_EARLY" != 0 ]] || { echo "policy was already empty" >&2; exit 1; }

echo "advance past the 14 day reserve"
cast rpc evm_increaseTime $((14 * 24 * 60 * 60 + 120)) --rpc-url "$RPC" >/dev/null
cast rpc evm_mine --rpc-url "$RPC" >/dev/null
tsx api/keeper/expire.ts >"${WORK}/expire-dry.out"
python3 - "$WORK/expire-dry.out" "$POLICY_NUM" <<'PY'
import json, sys
body, policy = json.load(open(sys.argv[1])), sys.argv[2]
if body["mode"] != "dry-run":
    raise SystemExit(body)
ids = [item["policyId"] for item in body["policies"]]
if ids != [policy]:
    raise SystemExit(f"expected policy {policy}, saw {ids}")
print("expirable", policy, "dryRunHash", body["dryRunHash"])
PY
STILL=$(call_one "$(cast call --json --rpc-url "$RPC" "$COVER" "policy(uint256)(address,bytes32,uint64,uint64,uint32,uint32,uint256)" "$POLICY_NUM")" 5)
[[ "$STILL" == "$REMAINING_EARLY" ]] || { echo "dry-run changed remaining" >&2; exit 1; }
echo "expire send on the fork"
CEILING_FORK_SEND=1 tsx api/keeper/expire.ts --send >"${WORK}/expire-send.out"
python3 -c 'import json,sys; body=json.load(open(sys.argv[1])); assert body["mode"]=="fork" and body["transactions"]' "${WORK}/expire-send.out"
REMAINING=$(call_one "$(cast call --json --rpc-url "$RPC" "$COVER" "policy(uint256)(address,bytes32,uint64,uint64,uint32,uint32,uint256)" "$POLICY_NUM")" 5)
LOCKED_AFTER=$(call_one "$(cast call --json --rpc-url "$RPC" "$POOL" "locked()(uint256)")" 0)
[[ "$REMAINING" == 0 ]] || { echo "remaining ${REMAINING}" >&2; exit 1; }
[[ "$LOCKED_AFTER" == 0 ]] || { echo "locked ${LOCKED_AFTER}, was ${LOCKED_BEFORE}" >&2; exit 1; }
tsx api/keeper/expire.ts >"${WORK}/expire-again.out"
python3 -c 'import json,sys; body=json.load(open(sys.argv[1])); assert body["policies"]==[]' "${WORK}/expire-again.out"

echo "keeper fork green"
echo "watch printed pay ${PAY_HASH}"
echo "flag source 1 evidence ${STORED}"
echo "expired policy ${POLICY_NUM}; locked ${LOCKED_BEFORE} -> ${LOCKED_AFTER}"
python3 -c 'import json,sys; print("goplus-summary", open(sys.argv[1]).read().strip())' "${WORK}/goplus.json"
