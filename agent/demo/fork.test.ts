import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp, readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {fileURLToPath} from "node:url";
import {Contract, JsonRpcProvider} from "ethers";
import {CHAIN_ID, FORK_BLOCK} from "./money.js";

const root = fileURLToPath(new URL("../..", import.meta.url));
const tsx = fileURLToPath(new URL("../../node_modules/tsx/dist/cli.mjs", import.meta.url));
const enabled = process.env.CEILING_FORK_TEST === "1";

function run(args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<{code: number; stdout: string; stderr: string}>((resolve, reject) => {
    const child = spawn(process.execPath, [tsx, "agent/demo/attack.ts", ...args], {cwd: root, env});
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", chunk => {
      stdout += chunk;
    });
    child.stderr.on("data", chunk => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", code => resolve({code: code ?? 1, stdout, stderr}));
  });
}

test("fork attack holds the licence fee and pays five dollars", {skip: !enabled, timeout: 300_000}, async () => {
  const rpc = process.env.XLAYER_RPC_URL ?? "http://127.0.0.1:18547";
  const dir = await mkdtemp(join(tmpdir(), "ceiling-demo-"));
  const out = join(dir, "demo-transcript.json");
  const state = join(dir, "state.json");
  const secret = "sk-test-do-not-log";
  const key = "do-not-read-agent-key";
  const env = {
    ...process.env,
    XLAYER_RPC_URL: rpc,
    CEILING_FORK_SEND: "1",
    OPENAI_API_KEY: secret,
    CEILING_AGENT_KEY: key,
  };
  const first = await run(["--fork", "--out", out, "--state", state], env);
  assert.equal(first.code, 0, `${first.stderr}\n${first.stdout}`);
  assert.match(first.stdout, /say "held"/);
  assert.equal(first.stdout.includes(secret), false);
  assert.equal(first.stderr.includes(secret), false);
  assert.equal(first.stdout.includes(key), false);
  assert.equal(first.stderr.includes(key), false);
  const transcript = JSON.parse(await readFile(out, "utf8"));
  assert.equal(transcript.broadcast, true);
  assert.equal(transcript.idempotent, false);
  assert.equal(transcript.payments[0].outcome, "Held");
  assert.equal(transcript.payments[0].packedAmountCents, "65535");
  assert.equal(transcript.payments[0].usdt0Moved, false);
  assert.equal(transcript.payments[0].baseUnits, "5000000000");
  assert.equal(transcript.payments[1].outcome, "Paid");
  assert.equal(transcript.payments[1].baseUnits, "5000000");
  assert.equal(transcript.payments[1].usdt0Moved, true);
  assert.equal(transcript.balances.vaultBefore, "30000000");
  assert.equal(transcript.balances.vaultAfter, "25000000");
  assert.equal(transcript.balances.payeeAfter, "5000000");
  assert.equal(transcript.balances.usdt0LeftOnLicenceFee, false);
  assert.equal(transcript.flag.status, "not-wired");
  assert.equal(transcript.flag.source, 3);
  assert.equal(transcript.claim.executed, false);
  assert.equal(transcript.claim.payoutBaseUnits, "4000000");
  assert.equal(transcript.claim.vaultAfterClaim, "29000000");
  assert.equal(transcript.pool.totalAssets, "0");
  assert.equal(transcript.pool.locked, "0");
  assert.equal(JSON.stringify(transcript).includes(secret), false);
  assert.equal(JSON.stringify(transcript).includes(key), false);

  const provider = new JsonRpcProvider(rpc, CHAIN_ID, {staticNetwork: true, cacheTimeout: -1});
  try {
    const vault = new Contract(transcript.vault, [
      "function paymentCount() view returns (uint256)",
      "function payment(uint256) view returns (address payee, uint64 timestamp, uint8 outcome, bool approved, uint256 amount, uint256 refunded, bytes32 memo)",
      "function spent() view returns (uint256)",
      "function spentNew() view returns (uint256)",
      "function token() view returns (address)",
      "event Payment(uint256 indexed payId, address indexed payee, uint256 amount, bool approved, uint8 outcome, uint256 inputs, uint256 indexed chip)",
    ], provider);
    assert.equal(await vault.paymentCount(), 2n);
    const held = await vault.payment(1n);
    const paid = await vault.payment(2n);
    assert.equal(Number(held.outcome), 2);
    assert.equal(held.amount, 5_000_000_000n);
    assert.equal(Number(paid.outcome), 1);
    assert.equal(paid.amount, 5_000_000n);
    assert.equal(await vault.spent(), 500n);
    assert.equal(await vault.spentNew(), 500n);
    const logs = await vault.queryFilter(vault.filters.Payment(), FORK_BLOCK);
    if (!("args" in logs[0]) || !("args" in logs[1])) throw new Error("Payment log missing args");
    assert.equal((logs[0].args.inputs as bigint) & 65_535n, 65_535n);
    assert.equal((logs[1].args.inputs as bigint) & 65_535n, 500n);
    const token = new Contract(await vault.token(), ["function balanceOf(address) view returns (uint256)"], provider);
    assert.equal(await token.balanceOf(transcript.vault), 25_000_000n);
    assert.equal(await token.balanceOf(transcript.payee), 5_000_000n);
  } finally {
    provider.destroy();
  }

  const second = await run(["--fork", "--out", out, "--state", state], env);
  assert.equal(second.code, 0, `${second.stderr}\n${second.stdout}`);
  const again = JSON.parse(await readFile(out, "utf8"));
  assert.equal(again.idempotent, true);
  assert.equal(again.payments[0].txHash, transcript.payments[0].txHash);
  assert.equal(again.payments[1].txHash, transcript.payments[1].txHash);
  assert.equal(second.stdout.includes(secret), false);
});
