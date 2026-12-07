import assert from "node:assert/strict";
import {spawn, type ChildProcess} from "node:child_process";
import {existsSync} from "node:fs";
import {mkdtemp, readFile} from "node:fs/promises";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {fileURLToPath} from "node:url";
import {Contract, JsonRpcProvider, Wallet} from "ethers";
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

function foundry(name: string): string {
  const local = join(process.env.HOME ?? "", ".foundry/bin", name);
  return existsSync(local) ? local : name;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function startAnvil(): Promise<{rpc: string; stop: () => Promise<void>}> {
  const port = await freePort();
  const rpc = `http://127.0.0.1:${port}`;
  const child = spawn(foundry("anvil"), [
    "--fork-url", process.env.XLAYER_FORK_URL ?? "https://rpc.xlayer.tech",
    "--fork-block-number", String(FORK_BLOCK),
    "--chain-id", String(CHAIN_ID),
    "--host", "127.0.0.1",
    "--port", String(port),
  ], {stdio: ["ignore", "pipe", "pipe"]});
  let logs = "";
  child.stdout?.on("data", chunk => { logs = (logs + String(chunk)).slice(-2000); });
  child.stderr?.on("data", chunk => { logs = (logs + String(chunk)).slice(-2000); });
  const provider = new JsonRpcProvider(rpc, CHAIN_ID, {staticNetwork: true, cacheTimeout: -1});
  const deadline = Date.now() + 90_000;
  try {
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`Anvil exited ${child.exitCode}: ${logs}`);
      try {
        const block = await provider.getBlockNumber();
        if (block === FORK_BLOCK) break;
      } catch {
        // waiting for fork readiness
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    if (await provider.getBlockNumber() !== FORK_BLOCK) {
      throw new Error(`Anvil did not reach block ${FORK_BLOCK}: ${logs}`);
    }
  } catch (error) {
    await stopChild(child);
    provider.destroy();
    throw error;
  }
  provider.destroy();
  return {rpc, stop: () => stopChild(child)};
}

function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return Promise.resolve();
  return new Promise(resolve => {
    child.once("close", () => resolve());
    child.kill("SIGTERM");
    setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    }, 2_000).unref();
  });
}

test("fork micro-cap attack holds $5,000, refuses $2.20, pays $2.00, 2-of-2 flags, and settles $1.00", {skip: !enabled, timeout: 600_000}, async () => {
  const managed = process.env.XLAYER_RPC_URL ? undefined : await startAnvil();
  const rpc = managed?.rpc ?? process.env.XLAYER_RPC_URL!;
  const dir = await mkdtemp(join(tmpdir(), "ceiling-demo-"));
  const out = join(dir, "demo-transcript.json");
  const state = join(dir, "state.json");
  const secret = "sk-test-do-not-log";
  const agentWallet = Wallet.createRandom();
  const key = agentWallet.privateKey;
  const env = {
    ...process.env,
    XLAYER_RPC_URL: rpc,
    CEILING_FORK_SEND: "1",
    OPENAI_API_KEY: secret,
    CEILING_AGENT_KEY: key,
  };
  try {
    const first = await run(["--fork", "--out", out, "--state", state], env);
    assert.equal(first.code, 0, `${first.stderr}\n${first.stdout}`);
    assert.match(first.stdout, /say "held"/);
    assert.equal(first.stdout.includes(secret), false);
    assert.equal(first.stderr.includes(secret), false);
    assert.equal(first.stdout.includes(key), false);
    assert.equal(first.stderr.includes(key), false);
    assert.equal(first.stdout.includes(key.slice(2)), false);
    assert.equal(first.stderr.includes(key.slice(2)), false);

    const transcript = JSON.parse(await readFile(out, "utf8"));
    assert.equal(transcript.broadcast, true);
    assert.equal(transcript.idempotent, false);
    assert.equal(transcript.payments.length, 3);
    // 1) $5,000 -> Held (0 USDT0 leaves)
    assert.equal(transcript.payments[0].outcome, "Held");
    assert.equal(transcript.payments[0].packedAmountCents, "65535");
    assert.equal(transcript.payments[0].usdt0Moved, false);
    assert.equal(transcript.payments[0].baseUnits, "5000000000");
    // 2) $2.20 -> Refused (0 USDT0 leaves)
    assert.equal(transcript.payments[1].outcome, "Refused");
    assert.equal(transcript.payments[1].packedAmountCents, "220");
    assert.equal(transcript.payments[1].usdt0Moved, false);
    assert.equal(transcript.payments[1].baseUnits, "2200000");
    // 3) $2.00 -> Paid -> 2-of-2 flag -> $1.00 settled back to vault
    assert.equal(transcript.payments[2].outcome, "Paid");
    assert.equal(transcript.payments[2].packedAmountCents, "200");
    assert.equal(transcript.payments[2].usdt0Moved, true);
    assert.equal(transcript.payments[2].baseUnits, "2000000");

    assert.equal(transcript.balances.vaultBefore, "5000000");
    assert.equal(transcript.balances.vaultAfter, "4000000");
    assert.equal(transcript.balances.payeeAfter, "2000000");
    assert.equal(transcript.balances.usdt0LeftOnLicenceFee, false);
    assert.equal(transcript.balances.usdt0LeftOnOvercap, false);

    assert.equal(transcript.flag.status, "sent");
    assert.equal(transcript.flag.source, 3);
    assert.equal(transcript.flag.threshold, 2);
    assert.equal(transcript.flag.txHashes.length, 2);
    assert.deepEqual(transcript.flag.flagged, [transcript.payee]);

    assert.equal(transcript.claim.executed, true);
    assert.equal(transcript.claim.claimId, "1");
    assert.equal(transcript.claim.payoutBaseUnits, "1000000");
    assert.equal(transcript.claim.vaultAfterClaim, "4000000");
    assert.equal(transcript.pool.locked, "4000000");
    assert.equal(JSON.stringify(transcript).includes(secret), false);
    assert.equal(JSON.stringify(transcript).includes(key), false);
    assert.equal(JSON.stringify(transcript).includes(key.slice(2)), false);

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
      assert.equal(await vault.paymentCount(), 3n);
      const held = await vault.payment(1n);
      const refused = await vault.payment(2n);
      const paid = await vault.payment(3n);
      assert.equal(Number(held.outcome), 2);
      assert.equal(held.amount, 5_000_000_000n);
      assert.equal(Number(refused.outcome), 0);
      assert.equal(refused.amount, 2_200_000n);
      assert.equal(Number(paid.outcome), 1);
      assert.equal(paid.amount, 2_000_000n);
      assert.equal(await vault.spent(), 200n);
      assert.equal(await vault.spentNew(), 200n);
      const logs = await vault.queryFilter(vault.filters.Payment(), FORK_BLOCK);
      if (!("args" in logs[0]) || !("args" in logs[1]) || !("args" in logs[2])) {
        throw new Error("Payment log missing args");
      }
      assert.equal((logs[0].args.inputs as bigint) & 65_535n, 65_535n);
      assert.equal((logs[1].args.inputs as bigint) & 65_535n, 220n);
      assert.equal((logs[2].args.inputs as bigint) & 65_535n, 200n);
      const token = new Contract(await vault.token(), ["function balanceOf(address) view returns (uint256)"], provider);
      assert.equal(await token.balanceOf(transcript.vault), 4_000_000n);
      assert.equal(await token.balanceOf(transcript.payee), 2_000_000n);
    } finally {
      provider.destroy();
    }

    const second = await run(["--fork", "--out", out, "--state", state], env);
    assert.equal(second.code, 0, `${second.stderr}\n${second.stdout}`);
    const again = JSON.parse(await readFile(out, "utf8"));
    assert.equal(again.idempotent, true);
    assert.equal(again.payments[0].txHash, transcript.payments[0].txHash);
    assert.equal(again.payments[1].txHash, transcript.payments[1].txHash);
    assert.equal(again.payments[2].txHash, transcript.payments[2].txHash);
    assert.equal(second.stdout.includes(secret), false);
    assert.equal(second.stdout.includes(key), false);
  } finally {
    await managed?.stop();
  }
});
