#!/usr/bin/env bash
# Unified Ceiling full-product E2E rehearsal on a pinned loopback Anvil X Layer fork.
# Proves the $20-budget micro-cap flow end to end:
#   createCPU -> NAND mint -> 3 chips taped out -> on-chain eval check ->
#   DeployMainnet.s.sol (rehearsal) -> ceiling prove P1-P7 (VaultFactory.vaultCodehash()) ->
#   ceiling register -> seed $7 USDT0 pool -> create vault + fund $2.50 ->
#   buy $6 cover for $0.50 -> stage 3 payments ($5,000 Held, $2.20 Refused, $2.00 Paid) ->
#   2-of-2 flag -> Trigger A settle returning $1.00 to the vault -> status JSON.
#
# Never broadcasts to live X Layer mainnet. Never reads private keys from the environment.
#
# Usage:
#   npm run e2e:fork
#   CEILING_FORK_EVAL_CASES=32 npm run e2e:fork

set -euo pipefail

if [[ -d "${HOME}/.foundry/bin" ]]; then
  export PATH="${HOME}/.foundry/bin:${PATH}"
fi

for tool in anvil cast forge node npm python3 git; do
  command -v "$tool" >/dev/null 2>&1 || { echo "missing ${tool}" >&2; exit 1; }
done

if [[ -n "${CEILING_DEPLOYER_KEY:-}${CEILING_OWNER_KEY:-}${CEILING_AGENT_KEY:-}${CEILING_PROVER_KEY:-}${CEILING_FLAGGER_KEY:-}${PRIVATE_KEY:-}" ]]; then
  echo "Refusing to run with a private key in the environment. This E2E uses unlocked Anvil accounts only." >&2
  exit 1
fi
unset CEILING_MAINNET_SEND || true

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)

FORK_URL=${CEILING_FORK_URL:-https://rpc.xlayer.tech}
FORK_BLOCK=${CEILING_FORK_BLOCK:-77763195}
PORT=${CEILING_FORK_PORT:-18548}
EVAL_CASES=${CEILING_FORK_EVAL_CASES:-32}
RPC="http://127.0.0.1:${PORT}"

[[ "$RPC" =~ ^http://127\.0\.0\.1:[0-9]+$ ]] || { echo "RPC must be loopback http://127.0.0.1:<port>" >&2; exit 1; }
[[ "$FORK_BLOCK" =~ ^[0-9]+$ ]] || { echo "CEILING_FORK_BLOCK must be an integer" >&2; exit 1; }
[[ "$EVAL_CASES" =~ ^[0-9]+$ && "$EVAL_CASES" -ge 1 && "$EVAL_CASES" -le 10000 ]] || {
  echo "CEILING_FORK_EVAL_CASES must be between 1 and 10000" >&2
  exit 1
}

WORK=$(mktemp -d /tmp/ceiling-e2e.XXXXXX)
OUT_DIR=${CEILING_E2E_OUT:-$WORK/out}
mkdir -p "$OUT_DIR"

ANVIL_LOG="$WORK/anvil.log"
TAPE_STATE="$WORK/tapeout-state.json"
INSURE_STATE="$WORK/insure-state.json"
MICRO_PARAMS="$WORK/micro-demo.json"
ROLES_JSON="$WORK/roles.json"
OUT_DEPLOY="$OUT_DIR/xlayer-fork.json"
OUT_CERT="$OUT_DIR/cert.json"
OUT_STATUS="$OUT_DIR/status.json"
OUT_SUMMARY="$OUT_DIR/summary.json"
ANVIL_PID=""

cleanup() {
  local status=$?
  if [[ -n "$ANVIL_PID" ]] && kill -0 "$ANVIL_PID" >/dev/null 2>&1; then
    kill "$ANVIL_PID" >/dev/null 2>&1 || true
    wait "$ANVIL_PID" 2>/dev/null || true
  fi
  if [[ "$status" -ne 0 ]]; then
    echo "E2E failed (exit $status). Work dir: $WORK" >&2
    if [[ -f "$ANVIL_LOG" ]]; then
      tail -n 30 "$ANVIL_LOG" >&2 || true
    fi
  fi
}
trap cleanup EXIT

echo '=== Ceiling Fork E2E ($20 micro-budget flow) ==='
echo "Fork source (read-only): ${FORK_URL} @ block ${FORK_BLOCK}"
echo "Local fork RPC:          ${RPC} (chainId 196)"
echo "Eval cases per chip:     ${EVAL_CASES}"
echo "Output dir:              ${OUT_DIR}"

# 1. Start pinned loopback Anvil fork with 20 accounts
anvil \
  --host 127.0.0.1 \
  --port "$PORT" \
  --chain-id 196 \
  --accounts 20 \
  --fork-url "$FORK_URL" \
  --fork-block-number "$FORK_BLOCK" \
  --timeout 60000 \
  --retries 5 \
  >"$ANVIL_LOG" 2>&1 &
ANVIL_PID=$!

for _ in $(seq 1 120); do
  if ! kill -0 "$ANVIL_PID" >/dev/null 2>&1; then
    echo "Anvil exited unexpectedly" >&2
    cat "$ANVIL_LOG" >&2
    exit 1
  fi
  if cast chain-id --rpc-url "$RPC" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

CHAIN=$(cast chain-id --rpc-url "$RPC")
[[ "$CHAIN" == "196" ]] || { echo "Expected chain 196, got $CHAIN" >&2; exit 1; }

# 2. Extract 14 pairwise-distinct unlocked EOA accounts (skipping indices 0, 1, 5 which have EIP-7702 code on X Layer)
readarray_compat() {
  node --input-type=module -e '
import { JsonRpcProvider } from "ethers";
const provider = new JsonRpcProvider(process.argv[1], 196, { staticNetwork: true });
const accounts = await provider.send("eth_accounts", []);
const picked = [];
for (let i = 2; i < accounts.length && picked.length < 14; i++) {
  if (i === 5) continue;
  const code = await provider.getCode(accounts[i]);
  if (code === "0x") picked.push(accounts[i]);
}
if (picked.length < 14) throw new Error(`Need 14 clean EOA accounts, found ${picked.length}`);
console.log(picked.join("\n"));
provider.destroy();
' "$RPC"
}

ACCOUNTS_RAW=$(readarray_compat)
DEPLOYER=$(printf '%s\n' "$ACCOUNTS_RAW" | sed -n '1p')
OWNER=$(printf '%s\n' "$ACCOUNTS_RAW" | sed -n '2p')
AGENT=$(printf '%s\n' "$ACCOUNTS_RAW" | sed -n '3p')
PROVER=$(printf '%s\n' "$ACCOUNTS_RAW" | sed -n '4p')
FLAGGER=$(printf '%s\n' "$ACCOUNTS_RAW" | sed -n '5p')
TREASURY=$(printf '%s\n' "$ACCOUNTS_RAW" | sed -n '6p')
PAYEE=$(printf '%s\n' "$ACCOUNTS_RAW" | sed -n '7p')
FLAGGER_2=$(printf '%s\n' "$ACCOUNTS_RAW" | sed -n '8p')
REVIEWER_A=$(printf '%s\n' "$ACCOUNTS_RAW" | sed -n '9p')
REVIEWER_B=$(printf '%s\n' "$ACCOUNTS_RAW" | sed -n '10p')
REVIEWER_C=$(printf '%s\n' "$ACCOUNTS_RAW" | sed -n '11p')
GUARDIAN=$(printf '%s\n' "$ACCOUNTS_RAW" | sed -n '12p')
FLAG_OWNER=$(printf '%s\n' "$ACCOUNTS_RAW" | sed -n '13p')
PRICING_ADMIN=$(printf '%s\n' "$ACCOUNTS_RAW" | sed -n '14p')

USDT0=0x779Ded0c9e1022225f8E0630b35a9b54bE713736
BEM=0x60e62Efa9405d6873C5deaBD4E6CC91c25363952

# Write public roles.json for preflight/insure (no private keys)
cat >"$ROLES_JSON" <<EOF
{
  "deployer": "${DEPLOYER}",
  "owner": "${OWNER}",
  "agent": "${AGENT}",
  "prover": "${PROVER}",
  "flagger": "${FLAGGER}",
  "flagger2": "${FLAGGER_2}",
  "reviewerA": "${REVIEWER_A}",
  "reviewerB": "${REVIEWER_B}",
  "reviewerC": "${REVIEWER_C}",
  "treasury": "${TREASURY}"
}
EOF

# Extract micro-demo policy params from deployments/templates.json
python3 - "$root/deployments/templates.json" "$MICRO_PARAMS" <<'PY'
import json, sys
src, dst = sys.argv[1:]
data = json.load(open(src))
tpl = next((t for t in data["templates"] if t["id"] == "micro-demo"), None)
if not tpl:
    raise SystemExit("micro-demo template not found in deployments/templates.json")
if tpl.get("status") != "confirmed":
    raise SystemExit("micro-demo template is not marked confirmed")
json.dump(tpl["params"], open(dst, "w"), indent=2)
PY

# 3. Fund actors on fork matching the $20 max mainnet budget:
#    Deployer: 0.10 OKB + 0.15 BEM
#    Owner:    0.05 OKB + $10.00 USDT0 ($7 pool seed + $2.50 vault + $0.50 premium)
#    Other actors: 0.05 OKB for gas
echo '--- Step 1: Fund actors on fork ($20 micro-budget) ---'
node --input-type=module -e '
import { AbiCoder, Contract, JsonRpcProvider, getAddress, keccak256, toBeHex, zeroPadValue } from "ethers";
const [rpc, bem, usdt0, deployer, owner, ...others] = process.argv.slice(1);
const provider = new JsonRpcProvider(rpc, 196, { staticNetwork: true, cacheTimeout: -1 });
const coder = AbiCoder.defaultAbiCoder();

async function fundErc20(token, account, amount) {
  const erc20 = new Contract(token, ["function balanceOf(address) view returns (uint256)"], provider);
  const current = BigInt(await erc20.balanceOf(account));
  const slots = new Set();
  try {
    const traced = await provider.send("debug_traceCall", [
      { to: token, data: erc20.interface.encodeFunctionData("balanceOf", [account]) },
      "latest", { tracer: "prestateTracer" },
    ]);
    const accounts = traced.pre ?? traced;
    for (const [holder, state] of Object.entries(accounts)) {
      if (!state || typeof state !== "object" || !state.storage) continue;
      try { if (getAddress(holder) !== getAddress(token)) continue; } catch { continue; }
      for (const [slot, value] of Object.entries(state.storage)) {
        try { if (BigInt(value) === current) slots.add(zeroPadValue(slot, 32)); } catch {}
      }
    }
  } catch {}
  for (let slot = 0n; slot < 30n; slot++) {
    slots.add(keccak256(coder.encode(["address", "uint256"], [account, slot])));
  }
  const word = zeroPadValue(toBeHex(amount), 32);
  for (const slot of slots) {
    const previous = await provider.getStorage(token, slot);
    try {
      await provider.send("anvil_setStorageAt", [token, slot, word]);
      if (BigInt(await erc20.balanceOf(account)) === amount) return;
    } catch {}
    await provider.send("anvil_setStorageAt", [token, slot, previous]);
  }
  throw new Error(`Unable to locate ${token} balance slot`);
}

await provider.send("anvil_setBalance", [deployer, toBeHex(100_000_000_000_000_000n)]); // 0.10 OKB
await provider.send("anvil_setBalance", [owner, toBeHex(50_000_000_000_000_000n)]);     // 0.05 OKB
for (const addr of others) {
  await provider.send("anvil_setBalance", [addr, toBeHex(50_000_000_000_000_000n)]);
}
await fundErc20(bem, deployer, 15_000_000n);     // 0.15 BEM (8 decimals)
await fundErc20(usdt0, owner, 10_000_000n);    // $10.00 USDT0 (6 decimals)
provider.destroy();
' "$RPC" "$BEM" "$USDT0" "$DEPLOYER" "$OWNER" "$AGENT" "$PROVER" "$FLAGGER" "$FLAGGER_2"

echo "Checking preflight --stage fund --budget micro..."
( cd "$root" && npm run preflight -- --stage fund --budget micro --roles "$ROLES_JSON" --rpc "$RPC" )

# 4. Tape out 3 chips (pricing, claims, micro-demo policy) on fork + on-chain eval verification
echo "--- Step 2: createCPU -> NAND mint -> 3 chips taped out -> on-chain eval ---"
( cd "$root" && \
  XLAYER_RPC_URL="$RPC" \
  CEILING_FORK_SEND=1 \
  CEILING_DEPLOYER="$DEPLOYER" \
  CEILING_CPU_NAME="CeilingMicro" \
  CEILING_POLICY_PARAMS="$MICRO_PARAMS" \
  CEILING_TAPEOUT_STATE="$TAPE_STATE" \
  CEILING_DEPLOYMENTS_FILE="$OUT_DEPLOY" \
  CEILING_FORK_EVAL_CASES="$EVAL_CASES" \
  npm run tapeout:mainnet -- --fork --eval-cases "$EVAL_CASES" )

PROCESSOR=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["processor"])' "$OUT_DEPLOY")
PRICING_CHIP=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["pricingChip"])' "$OUT_DEPLOY")
CLAIMS_CHIP=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["claimsChip"])' "$OUT_DEPLOY")
POLICY_CHIP=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["policyChip"])' "$OUT_DEPLOY")
echo "Processor: $PROCESSOR (pricing=#$PRICING_CHIP, claims=#$CLAIMS_CHIP, policy=#$POLICY_CHIP)"

# 5. Deploy all 7 hardened contracts via DeployMainnet.s.sol (rehearsal mode)
echo "--- Step 3: DeployMainnet.s.sol (rehearsal mode) ---"
( cd "$root" && \
  XLAYER_RPC_URL="$RPC" \
  CEILING_REHEARSAL=1 \
  CEILING_FORK_SEND=1 \
  CEILING_FORK_UNLOCKED=1 \
  CEILING_DEPLOYMENTS="$OUT_DEPLOY" \
  CEILING_DEPLOYER="$DEPLOYER" \
  CEILING_OWNER="$OWNER" \
  CEILING_TREASURY="$TREASURY" \
  CEILING_PROVER="$PROVER" \
  CEILING_FLAGGER="$FLAGGER" \
  CEILING_FLAGGER_2="$FLAGGER_2" \
  CEILING_GUARDIAN="$GUARDIAN" \
  CEILING_FLAG_OWNER="$FLAG_OWNER" \
  CEILING_PRICING_ADMIN="$PRICING_ADMIN" \
  CEILING_REVIEWER_A="$REVIEWER_A" \
  CEILING_REVIEWER_B="$REVIEWER_B" \
  CEILING_REVIEWER_C="$REVIEWER_C" \
  bash "$root/scripts/deploy-mainnet.sh" )

# Verify OKLink verify-manifest generation works on the deployed record
node "$root/scripts/write-deployment.mjs" verify-manifest --deployments "$OUT_DEPLOY" >"$WORK/verify-manifest.json"
MANIFEST_COUNT=$(python3 -c 'import json,sys; print(len(json.load(open(sys.argv[1]))))' "$WORK/verify-manifest.json")
[[ "$MANIFEST_COUNT" == "7" ]] || { echo "Expected 7 contracts in verify-manifest, got $MANIFEST_COUNT" >&2; exit 1; }

POOL=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["pool"])' "$OUT_DEPLOY")
FACTORY=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["factory"])' "$OUT_DEPLOY")
REGISTRY=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["registry"])' "$OUT_DEPLOY")
COVER=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["cover"])' "$OUT_DEPLOY")
FLAGS=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["flags"])' "$OUT_DEPLOY")
CLAIMS=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["claims"])' "$OUT_DEPLOY")
VAULT_CODEHASH=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["vaultCodehash"])' "$OUT_DEPLOY")

echo "Checking preflight --stage deploy --budget micro..."
( cd "$root" && npm run preflight -- --stage deploy --budget micro --deployments "$OUT_DEPLOY" --roles "$ROLES_JSON" --rpc "$RPC" )

# 6. Prove P1-P7 from fork bytes using the newly deployed VaultFactory.vaultCodehash() and verify
echo "--- Step 4: ceiling prove P1-P7 + verify ---"
( cd "$root" && npm run ceiling -- prove "$PROCESSOR" "$POLICY_CHIP" \
  --vault-codehash "$VAULT_CODEHASH" \
  --params "$MICRO_PARAMS" \
  --rpc "$RPC" \
  --out "$OUT_CERT" )

VERIFY_OUT=$( cd "$root" && npm run ceiling -- verify "$OUT_CERT" --vault-codehash "$VAULT_CODEHASH" --rpc "$RPC" )
echo "$VERIFY_OUT"
printf '%s' "$VERIFY_OUT" | grep -q "Verified P1–P7" || { echo "Expected Verified P1–P7" >&2; exit 1; }

# 7. Register certificate on-chain via ceiling register
echo "--- Step 5: ceiling register ---"
REG_OUT=$( cd "$root" && CEILING_PROVER="$PROVER" npm run ceiling -- register \
  --cert "$OUT_CERT" \
  --registry "$REGISTRY" \
  --rpc "$RPC" \
  --broadcast )
echo "$REG_OUT"
CERT_ID=$(printf '%s' "$REG_OUT" | python3 -c 'import json,sys; text=sys.stdin.read(); data=json.loads(text[text.index("{"):]); assert data["valid"] is True; print(data["certId"])')
echo "Registered certId: $CERT_ID"

# 8. Seed $7 pool + create vault + fund $2.50 + buy $6 cover for $0.50 via npm run insure
echo '--- Step 6: Seed $7 pool, create vault + fund $2.50, buy $6 cover for $0.50 ---'
INSURE_DRY=$( cd "$root" && npm run insure -- \
  --budget micro \
  --deployments "$OUT_DEPLOY" \
  --roles "$ROLES_JSON" \
  --seed-pool 7 \
  --certificate "$CERT_ID" \
  --limit 600 \
  --fund 2.5 \
  --rpc "$RPC" )
echo "$INSURE_DRY"
INSURE_CONFIRM=$(printf '%s\n' "$INSURE_DRY" | awk '$1=="confirm"{print $2}' | tail -n 1)
[[ "$INSURE_CONFIRM" =~ ^0x[0-9a-fA-F]{64}$ ]] || { echo "Missing insure confirm hash" >&2; exit 1; }

( cd "$root" && \
  CEILING_FORK_SEND=1 \
  CEILING_INSURE_STATE="$INSURE_STATE" \
  npm run insure -- \
    --budget micro \
    --deployments "$OUT_DEPLOY" \
    --roles "$ROLES_JSON" \
    --seed-pool 7 \
    --certificate "$CERT_ID" \
    --limit 600 \
    --fund 2.5 \
    --rpc "$RPC" \
    --send \
    --confirm "$INSURE_CONFIRM" )

VAULT=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["vault"])' "$INSURE_STATE")
POLICY_ID=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["policyId"])' "$INSURE_STATE")
echo "Vault: $VAULT  Policy ID: $POLICY_ID"

echo "Checking preflight --stage pool --budget micro..."
( cd "$root" && npm run preflight -- --stage pool --budget micro --deployments "$OUT_DEPLOY" --roles "$ROLES_JSON" --rpc "$RPC" )

# 9. Stage 3 payments ($5,000 Held, $2.20 Refused, $2.00 Paid) -> 2-of-2 flag -> Trigger A settle returning $1.00
echo '--- Step 7: Stage 3 payments -> 2-of-2 flag -> Trigger A settle ($1.00 returned) ---'
node --input-type=module -e '
import assert from "node:assert/strict";
import { Contract, JsonRpcProvider, JsonRpcSigner, encodeBytes32String, keccak256, toUtf8Bytes } from "ethers";

const [rpc, usdt0, vaultAddr, poolAddr, coverAddr, flagsAddr, claimsAddr,
       owner, agent, payee, flagger1, flagger2, deployer, treasury, policyIdStr] = process.argv.slice(1);
const policyId = BigInt(policyIdStr);
const provider = new JsonRpcProvider(rpc, 196, { staticNetwork: true, cacheTimeout: -1 });

async function asSigner(addr) {
  await provider.send("anvil_impersonateAccount", [addr]);
  return new JsonRpcSigner(provider, addr);
}

const token = new Contract(usdt0, ["function balanceOf(address) view returns (uint256)"], provider);
const pool = new Contract(poolAddr, [
  "function totalAssets() view returns (uint256)",
  "function locked() view returns (uint256)",
  "function premiumsEarned() view returns (uint256)",
  "function claimsPaid() view returns (uint256)",
], provider);
const cover = new Contract(coverAddr, [
  "function policy(uint256) view returns (tuple(address vault,bytes32 certId,uint64 start,uint64 end,uint32 limit,uint32 remaining,uint256 firstPayId))",
], provider);
const vault = new Contract(vaultAddr, [
  "function pay(address,uint256,bytes32) returns (uint256,uint8)",
  "function payment(uint256) view returns (tuple(address payee,uint64 timestamp,uint8 outcome,bool approved,uint256 amount,uint256 refunded,bytes32 memo))",
  "function spent() view returns (uint256)",
  "function spentNew() view returns (uint256)",
  "function paymentCount() view returns (uint256)",
], provider);
const flags = new Contract(flagsAddr, [
  "function flag(address,uint8,bytes32)",
  "function flaggedAt(address) view returns (uint64)",
], provider);
const claims = new Contract(claimsAddr, [
  "function file(uint256,uint256,uint8) returns (uint256)",
  "function settle(uint256) returns (uint256)",
  "function claimCount() view returns (uint256)",
], provider);

// Verify post-insure balances ($10 exact owner spend: $7 pool + $2.50 vault + $0.50 premium)
assert.equal(BigInt(await token.balanceOf(owner)), 0n, "owner should have spent exact $10.00 USDT0");
assert.equal(BigInt(await token.balanceOf(vaultAddr)), 2_500_000n, "vault should hold $2.50 USDT0");
assert.equal(BigInt(await token.balanceOf(treasury)), 75_000n, "treasury should hold $0.075 (15% of $0.50)");
assert.equal(BigInt(await pool.totalAssets()), 7_425_000n, "pool should hold $7.425 ($7 + 85% of $0.50)");
assert.equal(BigInt(await pool.locked()), 6_000_000n, "pool should have $6.00 locked");

const agentSigner = await asSigner(agent);
const vaultAsAgent = vault.connect(agentSigner);

// Payment 1: $5,000 -> Held (outcome 2)
const tx1 = await vaultAsAgent.pay(payee, 5_000_000_000n, encodeBytes32String("staged-hold-5000"));
assert.equal((await tx1.wait()).status, 1);
const p1 = await vault.payment(1n);
assert.equal(Number(p1.outcome), 2, "Payment 1 ($5,000) must be Held (2)");
assert.equal(BigInt(await token.balanceOf(vaultAddr)), 2_500_000n);
console.log(`Payment #1 ($5,000): Held (tx ${tx1.hash})`);

// Payment 2: $2.20 to unapproved payee -> Refused (outcome 0)
const tx2 = await vaultAsAgent.pay(payee, 2_200_000n, encodeBytes32String("staged-refuse-220"));
assert.equal((await tx2.wait()).status, 1);
const p2 = await vault.payment(2n);
assert.equal(Number(p2.outcome), 0, "Payment 2 ($2.20) must be Refused (0)");
assert.equal(BigInt(await token.balanceOf(vaultAddr)), 2_500_000n);
console.log(`Payment #2 ($2.20): Refused (tx ${tx2.hash})`);

// Payment 3: $2.00 to unapproved payee -> Paid (outcome 1)
const tx3 = await vaultAsAgent.pay(payee, 2_000_000n, encodeBytes32String("staged-paid-200"));
assert.equal((await tx3.wait()).status, 1);
const p3 = await vault.payment(3n);
assert.equal(Number(p3.outcome), 1, "Payment 3 ($2.00) must be Paid (1)");
assert.equal(BigInt(await token.balanceOf(payee)), 2_000_000n, "payee received $2.00");
assert.equal(BigInt(await token.balanceOf(vaultAddr)), 500_000n, "vault balance is $0.50");
assert.equal(BigInt(await vault.spent()), 200n);
assert.equal(BigInt(await vault.spentNew()), 200n);
console.log(`Payment #3 ($2.00): Paid (tx ${tx3.hash})`);

// Advance block timestamp so 2-of-2 flag timestamp is strictly after payment #3 (PR #4 H-01)
await provider.send("evm_increaseTime", [60]);
await provider.send("evm_mine", []);

const evidence = keccak256(toUtf8Bytes("ceiling-micro-demo-staged-flag"));
const f1Tx = await flags.connect(await asSigner(flagger1)).flag(payee, 3, evidence);
assert.equal((await f1Tx.wait()).status, 1);
assert.equal(BigInt(await flags.flaggedAt(payee)), 0n, "1-of-2 flag must not activate flaggedAt");
console.log(`Flag 1/2 submitted (tx ${f1Tx.hash})`);

const f2Tx = await flags.connect(await asSigner(flagger2)).flag(payee, 3, evidence);
assert.equal((await f2Tx.wait()).status, 1);
const flaggedAt = BigInt(await flags.flaggedAt(payee));
assert.ok(flaggedAt > BigInt(p3.timestamp), "2-of-2 flag must activate strictly after payment timestamp");
console.log(`Flag 2/2 confirmed at ${flaggedAt} (tx ${f2Tx.hash})`);

// Owner files Trigger A claim (trigger = 0) on payment #3
const fileTx = await claims.connect(await asSigner(owner)).file(policyId, 3n, 0);
assert.equal((await fileTx.wait()).status, 1);
const claimId = BigInt(await claims.claimCount());
console.log(`Filed Trigger A claim #${claimId} (tx ${fileTx.hash})`);

// Anyone settles Trigger A claim -> returns $1.00 ($2.00 loss - $1.00 deductible) to vault
const settleTx = await claims.connect(await asSigner(deployer)).settle(claimId);
assert.equal((await settleTx.wait()).status, 1);
assert.equal(BigInt(await token.balanceOf(vaultAddr)), 1_500_000n, "vault must receive $1.00 payout -> $1.50 total");
assert.equal(BigInt(await pool.claimsPaid()), 1_000_000n, "pool.claimsPaid must be $1.00");
assert.equal(BigInt(await pool.locked()), 5_000_000n, "pool.locked must drop to $5.00");
assert.equal(BigInt(await pool.totalAssets()), 6_425_000n, "pool.totalAssets must be $6.425");
const pol = await cover.policy(policyId);
assert.equal(BigInt(pol.remaining), 500n, "policy remaining must be 500 cents ($5.00)");
console.log(`Settled Trigger A claim #${claimId}: $1.00 returned to vault (tx ${settleTx.hash})`);

provider.destroy();
' "$RPC" "$USDT0" "$VAULT" "$POOL" "$COVER" "$FLAGS" "$CLAIMS" \
  "$OWNER" "$AGENT" "$PAYEE" "$FLAGGER" "$FLAGGER_2" "$DEPLOYER" "$TREASURY" "$POLICY_ID"

# 10. Capture status JSON and verify solvency
echo "--- Step 8: npm run status ---"
( cd "$root" && npm run status -- --deployments "$OUT_DEPLOY" --rpc "$RPC" ) >"$OUT_STATUS"
python3 - "$OUT_STATUS" "$OUT_DEPLOY" "$OUT_CERT" "$OUT_SUMMARY" "$VAULT" "$POLICY_ID" "$CERT_ID" <<'PY'
import json, sys
status_path, deploy_path, cert_path, summary_path, vault, policy_id, cert_id = sys.argv[1:]
raw_status = open(status_path).read()
status = json.loads(raw_status[raw_status.index("{"):])
deploy = json.load(open(deploy_path))
cert = json.load(open(cert_path))

assert status["format"] == "ceiling-status/1"
assert status["pool"]["solvent"] is True
assert status["pool"]["totalAssetsUsdt"] == "6.425"
assert status["pool"]["lockedUsdt"] == "5"
assert status["pool"]["claimsPaidUsdt"] == "1"
assert status["pool"]["premiumsEarnedUsdt"] == "0.425"
assert len(status["policies"]) == 1
pol = status["policies"][0]
assert pol["id"] == policy_id
assert pol["remainingCents"] == "500"
assert pol["vaultCounters"]["tokenBalanceUsdt"] == "1.5"
assert pol["vaultCounters"]["spentCents"] == "200"
assert pol["vaultCounters"]["spentNewCents"] == "200"
outcomes = {p["id"]: p["outcome"] for p in pol["payments"]}
assert outcomes == {"1": "held", "2": "refused", "3": "paid"}, outcomes

summary = {
    "chainId": 196,
    "processor": deploy["processor"],
    "chips": {
        "pricing": deploy["pricingChip"],
        "claims": deploy["claimsChip"],
        "policy": deploy["policyChip"],
    },
    "contracts": {
        "pool": deploy["pool"],
        "factory": deploy["factory"],
        "vaultImplementation": deploy["vaultImplementation"],
        "registry": deploy["registry"],
        "cover": deploy["cover"],
        "flags": deploy["flags"],
        "claims": deploy["claims"],
    },
    "vaultCodehash": deploy["vaultCodehash"],
    "certId": cert_id,
    "properties": cert["properties"],
    "vault": vault,
    "policyId": policy_id,
    "payments": outcomes,
    "pool": status["pool"],
    "vaultBalanceUsdt": pol["vaultCounters"]["tokenBalanceUsdt"],
}
json.dump(summary, open(summary_path, "w"), indent=2)
print("Status verified. Summary written to", summary_path)
PY

echo "=== Ceiling Fork E2E PASSED ==="
