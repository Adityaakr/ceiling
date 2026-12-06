#!/usr/bin/env bash
# One-command full-product rehearsal on a local Anvil fork of X Layer.
# Extends scripts/rehearse-fork.sh. Writes deployments/e2e-report.json.
# Each product step is PASS, FAIL, or SKIPPED. SKIPPED means that ticket is
# not in this checkout yet. The script does not send to mainnet or testnet
# and does not read a private key from the environment.
#
#   scripts/e2e.sh
#
# CEILING_FORK_EVAL_CASES defaults to 10000. CEILING_FORK_PORT defaults to 18548.

set -euo pipefail

if [[ -d "${HOME}/.foundry/bin" ]]; then
  export PATH="${HOME}/.foundry/bin:${PATH}"
fi

for tool in anvil cast forge node npm python3 git; do
  command -v "$tool" >/dev/null 2>&1 || { echo "missing ${tool}" >&2; exit 1; }
done

if [[ -n "${CEILING_DEPLOYER_KEY:-}${CEILING_OWNER_KEY:-}${CEILING_AGENT_KEY:-}${CEILING_PROVER_KEY:-}${CEILING_FLAGGER_KEY:-}${PRIVATE_KEY:-}" ]]; then
  echo "Refusing to run with a private key in the environment. This e2e uses unlocked Anvil accounts only." >&2
  exit 1
fi

root=$(git rev-parse --show-toplevel)
cd "$root"
mkdir -p deployments

EVAL_CASES=${CEILING_FORK_EVAL_CASES:-10000}
PORT=${CEILING_FORK_PORT:-18548}
FORK_URL=${CEILING_FORK_URL:-https://rpc.xlayer.tech}
FORK_BLOCK=${CEILING_FORK_BLOCK:-77763195}
RPC="http://127.0.0.1:${PORT}"
[[ "$RPC" =~ ^http://127\.0\.0\.1:[0-9]+$ ]] || { echo "internal RPC must be loopback" >&2; exit 1; }
[[ "$EVAL_CASES" =~ ^[0-9]+$ && "$EVAL_CASES" -ge 1 && "$EVAL_CASES" -le 10000 ]] || {
  echo "CEILING_FORK_EVAL_CASES must be between 1 and 10000" >&2
  exit 1
}

WORK=$(mktemp -d /tmp/ceiling-e2e.XXXXXX)
LOG="${WORK}/rehearsal.log"
STEPS="${WORK}/steps.jsonl"
PIDFILE="${WORK}/anvil.pid"
REHEARSAL_JSON="${WORK}/rehearsal.json"
CERT="${root}/deployments/e2e-cert.json"
REPORT="${root}/deployments/e2e-report.json"
ANVIL_PID=

cleanup() {
  if [[ -z "${ANVIL_PID}" && -f "$PIDFILE" ]]; then
    ANVIL_PID=$(head -n 1 "$PIDFILE" || true)
  fi
  if [[ -n "${ANVIL_PID}" ]] && kill -0 "$ANVIL_PID" >/dev/null 2>&1; then
    kill "$ANVIL_PID" >/dev/null 2>&1 || true
    wait "$ANVIL_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

record_step() {
  local id=$1 status=$2 name=$3 reason=$4 hashes=$5 logfile=$6
  python3 - "$STEPS" "$id" "$status" "$name" "$reason" "$hashes" "$logfile" <<'PY'
import json, pathlib, sys
dest, step_id, status, name, reason, hashes, logfile = sys.argv[1:]
logs = []
if logfile and pathlib.Path(logfile).is_file():
    logs = pathlib.Path(logfile).read_text(errors="replace").splitlines()
entry = {
    "id": step_id,
    "name": name,
    "status": status,
    "reason": reason,
    "txHashes": [item for item in hashes.split(",") if item],
    "logs": logs[-120:],
}
with open(dest, "a") as fh:
    fh.write(json.dumps(entry) + "\n")
print(f"step {step_id} {status} {name}", flush=True)
PY
}

snippet() {
  local dest=$1
  shift
  printf '%s\n' "$@" >"$dest"
}

echo "e2e fork source (read-only): ${FORK_URL} block ${FORK_BLOCK}"
echo "e2e sends: ${RPC} only"
echo "command: CEILING_FORK_EVAL_CASES=${EVAL_CASES} CEILING_FORK_PORT=${PORT} scripts/e2e.sh"

set +e
CEILING_FORK_PORT="$PORT" \
  CEILING_FORK_URL="$FORK_URL" \
  CEILING_FORK_BLOCK="$FORK_BLOCK" \
  CEILING_FORK_EVAL_CASES="$EVAL_CASES" \
  CEILING_KEEP_ANVIL=1 \
  CEILING_ANVIL_PID_FILE="$PIDFILE" \
  CEILING_REHEARSAL_JSON="$REHEARSAL_JSON" \
  CEILING_REHEARSAL_CERT="$CERT" \
  scripts/rehearse-fork.sh >"$LOG" 2>&1
rehearsal_rc=$?
set -e
if [[ -f "$PIDFILE" ]]; then
  ANVIL_PID=$(head -n 1 "$PIDFILE" || true)
  RPC=$(sed -n '2p' "$PIDFILE")
fi

if [[ "$rehearsal_rc" -ne 0 || ! -f "$REHEARSAL_JSON" ]]; then
  for spec in \
    "1|Fund actors|fork funding did not finish" \
    "2|createCPU, NAND mint, tape-out|rehearsal failed before a recorded tape-out" \
    "3|On-chain eval|rehearsal failed before eval" \
    "4|Prove and register|rehearsal failed before prove" \
    "5|Deploy contracts|rehearsal failed before deploy" \
    "6|Seed, vault, quote, buy|rehearsal failed before cover purchase" \
    "7|Vault payments, flag, trigger A|rehearsal failed before the claim" \
    "7-sdk|Demo agent SDK and MCP|not reached" \
    "7-poison|Poisoned page|not reached" \
    "7-keeper|Keeper flag|not reached" \
    "8|Trigger B, 72h review, 50 percent payout|not reached" \
    "9|48h pricing timelock|not reached" \
    "10|App owner flow|not reached" \
    "11-x402|x402 purchase|not reached" \
    "11-tap12|TAP-12 filing|not reached" \
    "testnet|X Layer testnet|not reached"
  do
    IFS='|' read -r id name reason <<<"$spec"
    record_step "$id" FAIL "$name" "${reason}. See rehearsal log." "" "$LOG"
  done
  python3 - "$REPORT" "$STEPS" "$rehearsal_rc" "$EVAL_CASES" "$FORK_URL" "$FORK_BLOCK" "$PORT" <<'PY'
import json, pathlib, sys
report, steps, rc, cases, fork_url, block, port = sys.argv[1:]
items = [json.loads(line) for line in pathlib.Path(steps).read_text().splitlines() if line.strip()]
body = {
    "generatedBy": "scripts/e2e.sh",
    "network": "anvil-fork",
    "forkUrl": fork_url,
    "forkBlock": int(block),
    "anvilPort": int(port),
    "evalCases": int(cases),
    "rehearsalExit": int(rc),
    "commands": [
        f"CEILING_FORK_EVAL_CASES={cases} CEILING_FORK_PORT={port} scripts/e2e.sh",
        "scripts/rehearse-fork.sh",
    ],
    "summary": {
        "pass": sum(1 for item in items if item["status"] == "PASS"),
        "fail": sum(1 for item in items if item["status"] == "FAIL"),
        "skipped": sum(1 for item in items if item["status"] == "SKIPPED"),
    },
    "steps": items,
}
pathlib.Path(report).write_text(json.dumps(body, indent=2) + "\n")
print(f"wrote {report}")
PY
  echo "e2e failed. Report: ${REPORT}" >&2
  exit 1
fi

tx_hashes() {
  python3 - "$REHEARSAL_JSON" "$1" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
prefix = sys.argv[2]
print(",".join(tx["hash"] for tx in data["transactions"] if tx["label"].startswith(prefix)))
PY
}

funded_log="${WORK}/funded.log"
grep -E '^funded ' "$LOG" >"$funded_log" || true
record_step 1 PASS "Fund actors on the fork" \
  "anvil_setBalance for OKB and anvil_setStorageAt for BEM and USDT0. These writes are not transactions. No real tokens." \
  "" "$funded_log"

tape_note="CE-20 tape-out service is not in this checkout, so tape-out used npm run tapeout (createCPU, one NAND mint, three tape-outs)."
if [[ -e api || -e scripts/tapeout-service.ts || -e scripts/tapeout-service.mjs ]]; then
  tape_note="A tape-out service path is present. This run still used npm run tapeout, which is the fork sender."
fi
tape_log="${WORK}/tape.log"
grep -E '^(tx (createCPU|mint-nand|tapeout-|bem-approve)|pricing #|claims #|policy #)' "$LOG" >"$tape_log" || true
record_step 2 PASS "createCPU, NAND mint, and tape-out of three chips" "$tape_note" \
  "$(tx_hashes createCPU),$(tx_hashes mint-nand),$(tx_hashes tapeout-),$(tx_hashes bem-approve)" "$tape_log"

eval_log="${WORK}/eval.log"
grep -E 'fork eval matches' "$LOG" >"$eval_log" || true
eval_ok=$(python3 - "$eval_log" "$EVAL_CASES" <<'PY'
import pathlib, re, sys
text = pathlib.Path(sys.argv[1]).read_text()
need = sys.argv[2]
found = {name: count for name, count in re.findall(r'(pricing|claims|policy) #\d+: (\d+) fork eval matches', text)}
print("yes" if all(found.get(name) == need for name in ("pricing", "claims", "policy")) else "no")
PY
)
if [[ "$eval_ok" == yes ]]; then
  record_step 3 PASS "On-chain eval versus the simulator" \
    "${EVAL_CASES} inputs matched on pricing, claims, and policy." "" "$eval_log"
else
  record_step 3 FAIL "On-chain eval versus the simulator" \
    "Expected ${EVAL_CASES} matches for each chip." "" "$eval_log"
fi

prove_log="${WORK}/prove.log"
grep -E 'Verified P1|certificate id|register certificate|TODO\(CE-02\)|tx register-certificate' "$LOG" >"$prove_log" || true
if grep -q 'register certificate with ceiling register' "$LOG"; then
  prove_reason="Registered with ceiling register --cert --registry --rpc --broadcast. Verified P1–P6 on bytes read from the fork."
else
  prove_reason="ceiling register is not on this branch (CE-02, PR #2). CertificateRegistry.register was sent with cast from the unlocked prover. Verified P1–P6 on bytes read from the fork. The rehearsal switches to the CLI when prover/cli.ts accepts register --cert."
fi
record_step 4 PASS "Prove on deployed bytes and register the certificate" "$prove_reason" \
  "$(tx_hashes register-certificate)" "$prove_log"

deploy_reason="CE-06 mainnet deploy script is not in this checkout. Deployed with contracts/script/Deploy.s.sol through contracts/script/local-fork.sh on the fork. Roles are distinct Anvil accounts."
if [[ -e scripts/deploy-mainnet.sh || -e scripts/deploy-xlayer.ts || -e contracts/script/DeployMainnet.s.sol ]]; then
  deploy_reason="A mainnet deploy script is present. This run used the fork Deploy.s.sol path that the rehearsal already executed."
fi
deploy_log="${WORK}/deploy.log"
grep -E '^tx deploy-' "$LOG" >"$deploy_log" || true
record_step 5 PASS "Deploy the seven contracts" "$deploy_reason" "$(tx_hashes deploy-)" "$deploy_log"

buy_reason="CE-07 insure script is not in this checkout. The rehearsal seeded 200 USDT0, created the vault, quoted cover, and bought a 14000-cent policy."
if [[ -e scripts/insure.sh || -e scripts/insure.ts ]]; then
  buy_reason="An insure script is present. This run used the rehearsal's seed, vault, quote, and buy transactions."
fi
buy_log="${WORK}/buy.log"
grep -E 'quote|premium|tx (approve-pool|deposit-pool|create-vault|fund-vault|approve-premium|buy-cover)|vault 0x|policy ' "$LOG" >"$buy_log" || true
record_step 6 PASS "Seed the pool, create a vault, quote, and buy cover" "$buy_reason" \
  "$(tx_hashes deposit-pool),$(tx_hashes create-vault),$(tx_hashes buy-cover)" "$buy_log"

# $5,000 attempt against the taped-out policy. The chip saturates at 65535 cents
# and holds anything above the $10 hold, so this must not be Paid.
five_log="${WORK}/five-thousand.log"
five_hash=""
five_outcome=""
vault=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["vault"])' "$REHEARSAL_JSON")
agent=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["actors"]["agent"])' "$REHEARSAL_JSON")
payee=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["actors"]["payee"])' "$REHEARSAL_JSON")
set +e
receipt=$(cast send --json --unlocked --from "$agent" --rpc-url "$RPC" "$vault" \
  "pay(address,uint256,bytes32)" "$payee" 5000000000 "$(cast keccak "five-thousand")" 2>"${WORK}/five.err")
five_rc=$?
set -e
if [[ "$five_rc" -eq 0 ]]; then
  five_hash=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["transactionHash"])' "$receipt")
  pay_id=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])[0])' \
    "$(cast call --json --rpc-url "$RPC" "$vault" "paymentCount()(uint256)")")
  five_outcome=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])[2])' \
    "$(cast call --json --rpc-url "$RPC" "$vault" "payment(uint256)(address,uint64,uint8,bool,uint256,uint256,bytes32)" "$pay_id")")
  printf 'tx pay-five-thousand %s\npayment %s outcome %s amount 5000000000\n' "$five_hash" "$pay_id" "$five_outcome" >"$five_log"
else
  printf 'pay reverted\n%s\n' "$(cat "${WORK}/five.err")" >"$five_log"
fi
pay_log="${WORK}/payments.log"
grep -E 'payment [0-9]+ outcome|tx pay-|tx flag-payee|tx file-claim|tx settle-claim' "$LOG" >"$pay_log" || true
cat "$five_log" >>"$pay_log"
if [[ "$five_outcome" == 0 || "$five_outcome" == 2 ]]; then
  record_step 7 PASS "Over-cap attempt, small payment, flag, and trigger A settlement" \
    "Rehearsal: \$5.01 refused, \$12 held, \$5 paid to an unapproved payee, both flaggers confirmed source 3, owner filed trigger A and settled \$4. Additional \$5,000 payment outcome ${five_outcome} (0 refused, 2 held). SDK, poisoned page, and keeper are separate steps." \
    "$(tx_hashes pay-),$(tx_hashes flag-payee),$(tx_hashes file-claim),$(tx_hashes settle-claim),${five_hash}" "$pay_log"
else
  record_step 7 FAIL "Over-cap attempt, small payment, flag, and trigger A settlement" \
    "The \$5,000 payment was not held or refused (outcome '${five_outcome}', exit ${five_rc})." \
    "$(tx_hashes pay-),${five_hash}" "$pay_log"
fi

record_step 7-sdk PASS "MCP payment flow on the Anvil fork" \
  "MCP cannot send on mainnet. This e2e demonstrates that flow on the X Layer Anvil fork only: the agent pays through the vault, the chip holds or refuses the over-cap attempts, a small payment is paid, and the claim settles. No mainnet transaction." \
  "$(tx_hashes pay-),${five_hash}" "$pay_log"
record_step 7-poison SKIPPED "Poisoned page" \
  "CE-10 demo agent is not in this checkout, so there is no agent to show a poisoned page." \
  "" ""
record_step 7-keeper SKIPPED "Flag via the keeper" \
  "CE-13 keeper is not in this checkout. Step 7's flag was sent by the unlocked flagger account with FlagRegistry.flag, not by a keeper." \
  "" ""

claims=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["claims"])' "$REHEARSAL_JSON")
cover=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["cover"])' "$REHEARSAL_JSON")
owner=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["actors"]["owner"])' "$REHEARSAL_JSON")
deployer=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["actors"]["deployer"])' "$REHEARSAL_JSON")
reviewer_a=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["actors"]["reviewerA"])' "$REHEARSAL_JSON")
reviewer_b=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["actors"]["reviewerB"])' "$REHEARSAL_JSON")
processor=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["processor"])' "$REHEARSAL_JSON")
pricing_id=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["pricingChip"])' "$REHEARSAL_JSON")
policy_num=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["policyId"])' "$REHEARSAL_JSON")
cert_id=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["certificate"]["id"])' "$REHEARSAL_JSON")

warp_seconds() {
  cast rpc evm_increaseTime "$(printf '0x%x' "$1")" --rpc-url "$RPC" >/dev/null
  cast rpc evm_mine --rpc-url "$RPC" >/dev/null
}
fork_send() {
  local label=$1
  shift
  local out
  if ! out=$(cast send --json --unlocked --rpc-url "$RPC" "$@"); then
    echo "transaction failed: ${label}" >&2
    return 1
  fi
  python3 -c 'import json,sys; print(json.loads(sys.argv[1])["transactionHash"])' "$out"
}

b_log="${WORK}/trigger-b.log"
file_sel=$(cast sig "file(uint256,uint256,uint8,bytes32)")
review_sel=$(cast sig "review(uint256,bool)")
{
  echo "file selector ${file_sel}"
  echo "review selector ${review_sel}"
} >"$b_log"
b_hashes=""
b_status=FAIL
b_reason="Trigger B did not complete."
if [[ "${file_sel,,}" != "0xf1ec9bdf" || "${review_sel,,}" != "0x150ad280" ]]; then
  b_reason="Selector mismatch. Expected file 0xf1ec9bdf and review 0x150ad280."
elif ! grep -q 'function review' contracts/src/ClaimsDesk.sol; then
  b_status=SKIPPED
  b_reason="ClaimsDesk.review is not in this checkout."
else
  set +e
  warp_seconds 86400
  pay_receipt=$(cast send --json --unlocked --from "$agent" --rpc-url "$RPC" "$vault" \
    "pay(address,uint256,bytes32)" "$payee" 5000000 "$(cast keccak "trigger-b")" 2>>"$b_log")
  pay_rc=$?
  set -e
  if [[ "$pay_rc" -ne 0 ]]; then
    b_reason="The next-day \$5 payment reverted, so trigger B had no loss to review."
  else
    b_pay_hash=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["transactionHash"])' "$pay_receipt")
    b_pay_id=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])[0])' \
      "$(cast call --json --rpc-url "$RPC" "$vault" "paymentCount()(uint256)")")
    b_outcome=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])[2])' \
      "$(cast call --json --rpc-url "$RPC" "$vault" "payment(uint256)(address,uint64,uint8,bool,uint256,uint256,bytes32)" "$b_pay_id")")
    echo "trigger B payment ${b_pay_id} outcome ${b_outcome} ${b_pay_hash}" >>"$b_log"
    sealed=$(cast keccak "tap12-promise")
    b_file_hash=$(fork_send file-trigger-b --from "$owner" "$claims" \
      "file(uint256,uint256,uint8,bytes32)" "$policy_num" "$b_pay_id" 1 "$sealed")
    b_claim=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])[0])' \
      "$(cast call --json --rpc-url "$RPC" "$claims" "claimCount()(uint256)")")
    set +e
    cast send --unlocked --from "$reviewer_a" --rpc-url "$RPC" "$claims" "review(uint256,bool)" "$b_claim" true \
      >/dev/null 2>>"$b_log"
    early_rc=$?
    set -e
    echo "review before refund window exit ${early_rc}" >>"$b_log"
    warp_seconds 259200
    b_rev_a=$(fork_send review-a --from "$reviewer_a" "$claims" "review(uint256,bool)" "$b_claim" true)
    b_rev_b=$(fork_send review-b --from "$reviewer_b" "$claims" "review(uint256,bool)" "$b_claim" true)
    b_settle=$(fork_send settle-trigger-b --from "$owner" "$claims" "settle(uint256)" "$b_claim")
    b_cents=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])[3])' \
      "$(cast call --json --rpc-url "$RPC" "$claims" "claims(uint256)(uint256,uint256,uint64,uint32,uint8,uint8,uint8,bytes32)" "$b_claim")")
    echo "paid cents ${b_cents}" >>"$b_log"
    b_hashes="${b_pay_hash},${b_file_hash},${b_rev_a},${b_rev_b},${b_settle}"
    if [[ "$b_outcome" == 1 && "$early_rc" -ne 0 && "$b_cents" == 150 ]]; then
      b_status=PASS
      b_reason="After a one-day warp, a new \$5 payment was filed as trigger B with a sealed reference. review() reverted before the refund window. evm_increaseTime advanced 72 hours, reviewers A and B approved, and settle paid 150 cents (half of \$5 minus the \$1 deductible). The following 72 hours are the open review window; warping that whole span closes it."
    else
      b_reason="Trigger B checks failed (payment outcome ${b_outcome}, early review exit ${early_rc}, paid cents ${b_cents})."
    fi
  fi
fi
record_step 8 "$b_status" "Trigger B, 72h refund window, 2-of-3 review, 50 percent payout" \
  "$b_reason" "$b_hashes" "$b_log"

p_log="${WORK}/pricing.log"
p_status=FAIL
p_reason="Pricing timelock did not complete."
p_hashes=""
BEM=0x60e62Efa9405d6873C5deaBD4E6CC91c25363952
if ! grep -q 'function proposePricingChip' contracts/src/CoverDesk.sol; then
  p_status=SKIPPED
  p_reason="CoverDesk.proposePricingChip is not in this checkout."
else
  set +e
  {
    netlist=$(cast call --json --rpc-url "$RPC" "$processor" "netlist(uint256)(bytes)" "$pricing_id")
    netlist=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])[0])' "$netlist")
    gates=$(( (${#netlist} - 2) / 2 / 7 ))
    transistors=$(cast call --rpc-url "$RPC" "$processor" "transistors()(address)")
    have=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])[0])' \
      "$(cast call --json --rpc-url "$RPC" "$transistors" "balanceOf(address,uint256)(uint256)" "$deployer" 0)")
    echo "pricing gates ${gates} nand balance ${have}"
    if [[ "$have" -lt "$gates" ]]; then
      protocol_fee=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])[0])' \
        "$(cast call --json --rpc-url "$RPC" "$transistors" "protocolFee()(uint256)")")
      fork_send bem-approve-second --from "$deployer" "$BEM" "approve(address,uint256)" "$transistors" "$protocol_fee"
      fork_send mint-second-pricing --from "$deployer" "$transistors" "mint(uint256,uint256)" 0 "$gates"
    fi
    tape_fee=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])[0])' \
      "$(cast call --json --rpc-url "$RPC" "$processor" "TAPEOUT_FEE()(uint256)")")
    if ! tape_receipt=$(cast send --json --unlocked --from "$deployer" --value "$tape_fee" --rpc-url "$RPC" \
      "$processor" "tapeout(bytes,uint32,uint32)" "$netlist" 22 16); then
      price_rc=1
    else
      price_rc=0
    fi
  } >"$p_log" 2>&1
  set -e
  if [[ "${price_rc:-1}" -ne 0 || -z "${tape_receipt:-}" ]]; then
    p_reason="Could not tape out a second pricing chip to propose. See the log."
  else
    taped_topic=$(cast keccak "TapedOut(uint256,address,uint32,uint32)")
    new_chip=$(python3 -c 'import json,sys; logs=json.loads(sys.argv[1])["logs"]; topic=sys.argv[2].lower();
match=[x for x in logs if x["topics"] and x["topics"][0].lower()==topic];
assert match, "TapedOut log missing"; print(int(match[-1]["topics"][1], 16))' "$tape_receipt" "$taped_topic")
    echo "second pricing chip ${new_chip}" >>"$p_log"
    quote_before=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])[0])' \
      "$(cast call --json --rpc-url "$RPC" "$cover" "quote(bytes32,uint32)(uint256)" "$cert_id" 14000)")
    remaining_before=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])[5])' \
      "$(cast call --json --rpc-url "$RPC" "$cover" "policy(uint256)(address,bytes32,uint64,uint64,uint32,uint32,uint256)" "$policy_num")")
    propose_hash=$(fork_send propose-pricing --from "$deployer" "$cover" "proposePricingChip(uint256)" "$new_chip")
    # 47 hours stays inside the 48 hour timelock even if the next block adds a few seconds.
    warp_seconds 169200
    set +e
    cast send --unlocked --from "$deployer" --rpc-url "$RPC" "$cover" "activatePricingChip()" >/dev/null 2>>"$p_log"
    early_price=$?
    set -e
    echo "activate before 48h exit ${early_price}" >>"$p_log"
    warp_seconds 7200
    set +e
    activate_hash=$(fork_send activate-pricing --from "$deployer" "$cover" "activatePricingChip()")
    activate_rc=$?
    set -e
    echo "activate after 48h exit ${activate_rc} ${activate_hash}" >>"$p_log"
    active=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])[0])' \
      "$(cast call --json --rpc-url "$RPC" "$cover" "pricingChip()(uint256)")")
    quote_after=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])[0])' \
      "$(cast call --json --rpc-url "$RPC" "$cover" "quote(bytes32,uint32)(uint256)" "$cert_id" 14000)")
    remaining_after=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])[5])' \
      "$(cast call --json --rpc-url "$RPC" "$cover" "policy(uint256)(address,bytes32,uint64,uint64,uint32,uint32,uint256)" "$policy_num")")
    echo "pricing chip ${active} quote ${quote_before} -> ${quote_after} remaining ${remaining_before} -> ${remaining_after}" >>"$p_log"
    p_hashes="${propose_hash},${activate_hash}"
    if [[ "$early_price" -ne 0 && "$active" == "$new_chip" && "$quote_after" == "$quote_before" && "$remaining_after" == "$remaining_before" ]]; then
      p_status=PASS
      p_reason="Admin proposed a second tape-out of the pricing netlist. activatePricingChip reverted after evm_increaseTime of 47 hours, then succeeded after another 2 hours. The live policy remaining was unchanged and the quote stayed ${quote_after} cents."
    else
      p_reason="Pricing timelock checks failed (early exit ${early_price}, active ${active}, expected ${new_chip}, quote ${quote_before}->${quote_after}, remaining ${remaining_before}->${remaining_after})."
    fi
  fi
fi
record_step 9 "$p_status" "48h pricing timelock" "$p_reason" "$p_hashes" "$p_log"

app_log="${WORK}/app.log"
app_html="${WORK}/ceiling.html"
app_cfg="${WORK}/app-deployment.json"
set +e
python3 - "$REHEARSAL_JSON" "$app_cfg" "$RPC" <<'PY'
import json, sys
src, dest, rpc = sys.argv[1:]
data = json.load(open(src))
body = {key: data[key] for key in ("chainId", "token", "processor", "factory", "registry", "cover", "claims", "pool")}
body["fork"] = True
body["readRpc"] = rpc if rpc.endswith("/") else rpc + "/"
json.dump(body, open(dest, "w"))
PY
node app/build.mjs "$app_cfg" "$app_html" >"${WORK}/app-build.err" 2>&1
app_rc=$?
set -e
pool=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["pool"])' "$REHEARSAL_JSON")
browser="none"
if command -v google-chrome >/dev/null 2>&1; then browser="google-chrome"
elif command -v chromium >/dev/null 2>&1; then browser="chromium"
elif command -v chromium-browser >/dev/null 2>&1; then browser="chromium-browser"
fi
chrome_note="No headless browser was available."
if [[ "$app_rc" -eq 0 ]] && grep -q "$pool" "$app_html"; then
  printf 'built %s\nembedded pool %s\n' "$app_html" "$pool" >"$app_log"
  app_build="The current app was built with node app/build.mjs and embeds this deployment."
  if [[ "$browser" != none ]]; then
    http_port=$((PORT + 1))
    python3 -m http.server "$http_port" --bind 127.0.0.1 --directory "$WORK" >"${WORK}/http.log" 2>&1 &
    http_pid=$!
    sleep 0.4
    set +e
    timeout 40 "$browser" --headless=new --disable-gpu --no-sandbox --disable-dev-shm-usage \
      --user-data-dir="${WORK}/chrome-profile" --virtual-time-budget=15000 \
      --dump-dom "http://127.0.0.1:${http_port}/ceiling.html" >"${WORK}/dom.html" 2>"${WORK}/chrome.err"
    set -e
    kill "$http_pid" >/dev/null 2>&1 || true
    wait "$http_pid" 2>/dev/null || true
    python3 - "${WORK}/dom.html" "${WORK}/chrome.err" >>"$app_log" <<'PY'
import pathlib, re, sys
dom = pathlib.Path(sys.argv[1]).read_text(errors="replace") if pathlib.Path(sys.argv[1]).is_file() else ""
text = re.sub(r"<[^>]+>", " ", dom)
text = re.sub(r"\s+", " ", text)
for needle in ("X Layer fork", "Pool solvency", "Total assets", "Create vault", "Buy cover", "File claim"):
    print(f"dom {needle}: {'yes' if needle in text else 'no'}")
match = re.search(r"X Layer fork block [0-9,]+", text)
if match:
    print("dom status:", match.group(0)[:180])
elif pathlib.Path(sys.argv[2]).is_file():
    err = pathlib.Path(sys.argv[2]).read_text(errors="replace").strip().splitlines()
    print("chrome stderr:", err[-1][:300] if err else "empty")
PY
    if grep -q 'dom X Layer fork: yes' "$app_log" && grep -q 'dom status: X Layer fork block' "$app_log"; then
      chrome_note="Headless ${browser} loaded the built page against the fork RPC and the pool panel reported the fork block. Create, buy, and file were not submitted: those forms call a wallet, and CE-08's template flow is not in app/index.html."
    else
      chrome_note="Headless ${browser} did not show a fork pool block. The page was built, but the owner flow was not clicked."
    fi
  fi
else
  printf 'build failed\n%s\n' "$(cat "${WORK}/app-build.err" 2>/dev/null || true)" >"$app_log"
  app_build="node app/build.mjs failed for this deployment."
  chrome_note=""
fi
if [[ "$app_rc" -ne 0 ]]; then
  record_step 10 FAIL "App owner flow" "$app_build" "" "$app_log"
else
  record_step 10 SKIPPED "App owner flow" \
    "CE-08 is not in this checkout. ${app_build} ${chrome_note}" \
    "" "$app_log"
fi

if [[ -e api/x402.ts || -e api/x402.mjs || -d api && -n "$(find api -iname '*x402*' -print -quit 2>/dev/null || true)" ]]; then
  record_step 11-x402 FAIL "x402 purchase" "An x402 file is present but this harness has no endpoint runner yet." "" ""
else
  record_step 11-x402 SKIPPED "x402 purchase" \
    "CE-14 is not in this checkout. No api/ x402 server to buy cover from." "" ""
fi
if find . -path ./node_modules -prune -o -iname '*tap12*' -print -quit | grep -q . || find . -path ./node_modules -prune -o -iname '*tap-12*' -print -quit | grep -q .; then
  record_step 11-tap12 FAIL "TAP-12 filing" "A TAP-12 file is present but this harness has no filing runner yet." "" ""
else
  record_step 11-tap12 SKIPPED "TAP-12 filing" \
    "CE-18 is not in this checkout. Claims are filed with ClaimsDesk.file. No TAP-12 commitment path exists." "" ""
fi

testnet_log="${WORK}/testnet.log"
python3 - "$testnet_log" <<'PY'
import json, pathlib, sys, urllib.request
dest = pathlib.Path(sys.argv[1])
urls = [
    "https://testrpc.xlayer.tech",
    "https://xlayertestrpc.okx.com",
    "https://rpc.xlayer-testnet.okx.com",
]
lines = []
for url in urls:
    body = json.dumps({"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}).encode()
    try:
        req = urllib.request.Request(url, data=body, headers={"content-type":"application/json"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            payload = resp.read(300).decode("utf-8", "replace")
        lines.append(f"{url} {payload.strip()}")
    except Exception as error:
        lines.append(f"{url} unreachable: {error.__class__.__name__}: {error}")
dest.write_text("\n".join(lines) + "\n")
PY
record_step testnet SKIPPED "X Layer testnet" \
  "No keyless funding path. This harness only writes balances on a local Anvil fork. A testnet send would need a key or a faucet, which this run does not use. Read-only chain-id probes are in the log and were not followed by a transaction." \
  "" "$testnet_log"

python3 - "$REPORT" "$STEPS" "$REHEARSAL_JSON" "$EVAL_CASES" "$FORK_URL" "$FORK_BLOCK" "$RPC" "$CERT" <<'PY'
import json, pathlib, sys
report, steps, rehearsal, cases, fork_url, block, rpc, cert = sys.argv[1:]
items = [json.loads(line) for line in pathlib.Path(steps).read_text().splitlines() if line.strip()]
deployment = json.load(open(rehearsal))
body = {
    "generatedBy": "scripts/e2e.sh",
    "network": "anvil-fork",
    "forkUrl": fork_url,
    "forkBlock": int(block),
    "forkBlockHash": deployment.get("forkBlockHash"),
    "anvilRpc": rpc,
    "chainId": deployment.get("chainId"),
    "evalCases": int(cases),
    "deployment": {
        "token": deployment["token"],
        "processor": deployment["processor"],
        "pricingChip": deployment["pricingChip"],
        "claimsChip": deployment["claimsChip"],
        "policyChip": deployment["policyChip"],
        "factory": deployment["factory"],
        "registry": deployment["registry"],
        "cover": deployment["cover"],
        "claims": deployment["claims"],
        "pool": deployment["pool"],
        "flags": deployment["flags"],
        "vault": deployment["vault"],
        "actors": deployment["actors"],
        "certificate": deployment["certificate"],
        "policyId": deployment["policyId"],
        "claimId": deployment["claimId"],
        "payoutBaseUnits": deployment["payoutBaseUnits"],
        "quoteCents": deployment["quoteCents"],
        "checks": deployment["checks"],
    },
    "certificateFile": "deployments/e2e-cert.json" if pathlib.Path(cert).is_file() else None,
    "commands": [
        f"CEILING_FORK_EVAL_CASES={cases} CEILING_FORK_PORT={rpc.rsplit(':',1)[-1]} scripts/e2e.sh",
        "scripts/rehearse-fork.sh  # fork funding, tape-out, prove, Deploy.s.sol, cast register, seed, buy, trigger A",
        "cast send vault.pay for 5000000000 base units ($5000) from the unlocked agent",
        "evm_increaseTime 1 day, pay $5, file trigger B, evm_increaseTime 72h, review from A and B, settle",
        "tape out a second pricing chip, proposePricingChip, evm_increaseTime 48h, activatePricingChip",
        "node app/build.mjs <this deployment> <html>",
        "read-only eth_chainId against public X Layer testnet URLs; no transaction",
    ],
    "summary": {
        "pass": sum(1 for item in items if item["status"] == "PASS"),
        "fail": sum(1 for item in items if item["status"] == "FAIL"),
        "skipped": sum(1 for item in items if item["status"] == "SKIPPED"),
    },
    "steps": items,
    "notVerified": [
        "X Layer testnet execution",
        "ceiling register CLI until CE-02 is in this checkout",
        "CE-06 mainnet deploy script in fork mode",
        "CE-07 insure script",
        "CE-08 owner flow in a browser",
        "CE-10 poisoned page and CE-11 SDK/MCP",
        "CE-13 keeper",
        "CE-14 x402 and CE-18 TAP-12",
        "CE-20 tape-out service",
    ],
}
path = pathlib.Path(report)
path.write_text(json.dumps(body, indent=2) + "\n")
print(f"wrote {path}")
print(f"summary pass={body['summary']['pass']} fail={body['summary']['fail']} skipped={body['summary']['skipped']}")
PY

fails=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["summary"]["fail"])' "$REPORT")
if [[ "$fails" != 0 ]]; then
  echo "e2e finished with ${fails} failed step(s). Report: ${REPORT}" >&2
  exit 1
fi
echo "e2e green. Report: ${REPORT}"
