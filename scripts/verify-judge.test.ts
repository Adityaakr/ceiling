import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { keccak256 } from "ethers";
import { compileClaims, compilePolicy, compilePricing } from "../chips/index.js";
import {
  formatMarkdownReport,
  parseCliArgs,
  runVerifyJudge,
  type ChainReader,
  type DeploymentRecord,
  type CertificateRecord,
} from "./verify-judge.js";

const REPO_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const DEPLOYMENT_PATH = path.join(REPO_ROOT, "deployments", "xlayer-mainnet.json");
const CERT_PATH = path.join(REPO_ROOT, "deployments", "xlayer-mainnet-cert.json");

const deployment = JSON.parse(readFileSync(DEPLOYMENT_PATH, "utf8")) as DeploymentRecord;
const certFile = JSON.parse(readFileSync(CERT_PATH, "utf8")) as CertificateRecord;

const pricingChip = compilePricing();
const claimsChip = compileClaims();
const policyChip = compilePolicy(certFile.params);

function makeMockDeps(overrides?: {
  tamperPoolInsolvent?: boolean;
  tamperDewebBody?: boolean;
  tamperCertInvalid?: boolean;
  tamperGatewayMode?: string;
  tamperProofFail?: boolean;
}) {
  // Confirm our compiled chips match the recorded mainnet hashes for realistic offline tests.
  const pricingNetlist = pricingChip.netlist;
  const claimsNetlist = claimsChip.netlist;
  const policyNetlist = policyChip.netlist;
  assert.equal(keccak256(pricingNetlist).toLowerCase(), deployment.netlistHashes.pricing.toLowerCase());
  assert.equal(keccak256(claimsNetlist).toLowerCase(), deployment.netlistHashes.claims.toLowerCase());
  assert.equal(keccak256(policyNetlist).toLowerCase(), deployment.netlistHashes.policy.toLowerCase());

  const dewebHtml = Buffer.from("<!doctype html><title>Ceiling DeWEB</title>");
  const dewebSha = `0x${createHash("sha256").update(dewebHtml).digest("hex")}`;
  // Adjust expected hash only when testing tamper vs exact match via a custom fetch response
  const matchingBody = Buffer.from("mock-deweb-bytes");

  const chain: ChainReader = {
    async getChainId() {
      return deployment.chainId;
    },
    async isCpu() {
      return true;
    },
    async readCircuit(_processor, circuitId) {
      if (circuitId === deployment.pricingChip) {
        return { nIn: 22, nOut: 16, nState: 0, gates: pricingNetlist.length / 7, netlist: pricingNetlist };
      }
      if (circuitId === deployment.claimsChip) {
        return { nIn: 44, nOut: 16, nState: 0, gates: claimsNetlist.length / 7, netlist: claimsNetlist };
      }
      if (circuitId === deployment.policyChip) {
        return { nIn: 54, nOut: 2, nState: 0, gates: policyNetlist.length / 7, netlist: policyNetlist };
      }
      throw new Error(`Unexpected circuitId ${circuitId}`);
    },
    async readVaultCodehash() {
      return deployment.vaultCodehash.toLowerCase();
    },
    async isVault() {
      return true;
    },
    async readCertificateValid() {
      return {
        valid: !overrides?.tamperCertInvalid,
        revoked: false,
        cert: {
          circuitId: BigInt(deployment.policyChip),
          netlistHash: deployment.netlistHashes.policy.toLowerCase(),
          vaultCodehash: deployment.vaultCodehash.toLowerCase(),
          limits: certFile.params,
        },
      };
    },
    async readPool() {
      if (overrides?.tamperPoolInsolvent) {
        return {
          totalAssets: 1_000_000n,
          locked: 1_250_000n,
          premiumsEarned: 425_000n,
          claimsPaid: 250_000n,
        };
      }
      return {
        totalAssets: 1_675_000n,
        locked: 1_250_000n,
        premiumsEarned: 425_000n,
        claimsPaid: 250_000n,
      };
    },
    async readPayment(_vault, payId) {
      if (payId === 1n) {
        return {
          payee: "0x000000000000000000000000000000000000dEaD",
          timestamp: 1796665627n,
          outcome: 2,
          approved: false,
          amount: 5_000_000_000n,
          refunded: 0n,
        };
      }
      if (payId === 2n) {
        return {
          payee: "0x000000000000000000000000000000000000dEaD",
          timestamp: 1796665638n,
          outcome: 0,
          approved: false,
          amount: 1_500_000n,
          refunded: 0n,
        };
      }
      return {
        payee: "0x000000000000000000000000000000000000dEaD",
        timestamp: 1796665645n,
        outcome: 1,
        approved: false,
        amount: 1_250_000n,
        refunded: 0n,
      };
    },
    async readTokenBalance() {
      return 250_000n;
    },
    async readFlag() {
      return { flaggedAt: 1796665649n, confirmations: 2 };
    },
    async readClaim() {
      return {
        claim: {
          policyId: 1n,
          payId: 3n,
          paidCents: 25n,
          trigger: 0,
        },
        paid: true,
      };
    },
    async readTxStatus() {
      return { status: 1, blockNumber: 77896639 };
    },
    close() {
      // no-op
    },
  };

  const fetchFn: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/index.html")) {
      if (overrides?.tamperDewebBody) {
        return new Response(matchingBody, {
          status: 200,
          headers: {
            "x-tape-sha256": deployment.deweb.sha256,
            "x-tape-verified": "1",
          },
        });
      }
      // Return a Response whose bytes hash to a known value when overridden via temp deployment
      return new Response(dewebHtml, {
        status: 200,
        headers: {
          "x-tape-sha256": dewebSha,
          "x-tape-verified": "1",
        },
      });
    }
    const mode = overrides?.tamperGatewayMode ?? "chain";
    if (url.endsWith("/health")) {
      return new Response(
        JSON.stringify({
          ok: true,
          service: "ceiling-agent-gateway",
          version: "0.1.0",
          mode,
          chainId: 196,
          vault: deployment.liveDemo.vault,
          mcpEndpoint: "/mcp",
          openapiEndpoint: "/openapi.json",
          authRequired: true,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.endsWith("/openapi.json")) {
      return new Response(
        JSON.stringify({ openapi: "3.1.0", info: { title: "Ceiling" }, paths: { "/v1/status": {}, "/v1/pay": {} } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.endsWith("/llms.txt")) {
      return new Response(
        `# Ceiling Agent HTTP Gateway\nProcessor: ${deployment.processor}\n`,
        { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } },
      );
    }
    if (url.endsWith("/.well-known/agent-card.json")) {
      return new Response(
        JSON.stringify({
          name: "Ceiling Agent Gateway",
          runtime: { mode, chainId: 196, vault: deployment.liveDemo.vault },
          interfaces: { mcp: "https://gateway-production-26d85310.up.railway.app/mcp" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  };

  const provePolicy = async () => ({
    solver: "z3 5.5.0",
    properties: {
      P1: "proven" as const,
      P2: overrides?.tamperProofFail ? ({ counterexample: "0x00" } as const) : ("proven" as const),
      P3: "proven" as const,
      P4: "proven" as const,
      P5: "proven" as const,
      P6: "proven" as const,
      P7: "proven" as const,
    },
  });

  return { chain, fetchFn, provePolicy, dewebSha };
}

test("parseCliArgs handles --json, overrides, and rejects unknown flags", () => {
  const parsed = parseCliArgs(["--json", "--rpc", "https://rpc.xlayer.tech", "--gateway", "https://gw.example"]);
  assert.equal(parsed.json, true);
  assert.equal(parsed.rpc, "https://rpc.xlayer.tech");
  assert.equal(parsed.gatewayUrl, "https://gw.example");
  assert.throws(() => parseCliArgs(["--bogus"]), /Unknown option/);
  assert.throws(() => parseCliArgs(["--rpc"]), /requires a value/);
});

test("runVerifyJudge passes all 7/7 checks offline with mocked chain, DeWEB, and gateway", async () => {
  const { chain, fetchFn, provePolicy, dewebSha } = makeMockDeps();
  const tmpDir = await mkdtemp(path.join(tmpdir(), "verify-judge-test-"));
  const tmpDeployPath = path.join(tmpDir, "deploy.json");
  try {
    const adjustedDeploy = structuredClone(deployment);
    adjustedDeploy.deweb.sha256 = dewebSha;
    await writeFile(tmpDeployPath, JSON.stringify(adjustedDeploy));

    const report = await runVerifyJudge(
      { deploymentPath: tmpDeployPath, certPath: CERT_PATH },
      {
        createChainReader: () => chain,
        fetchFn,
        provePolicy,
        now: () => new Date("2026-12-07T18:00:00.000Z"),
      },
    );

    assert.equal(report.ok, true);
    assert.equal(report.passedCount, 7);
    assert.equal(report.totalCount, 7);
    assert.equal(report.verdict, "7/7 CHECKS PASSED");
    assert.equal(report.checks.every(c => c.passed), true);

    const md = formatMarkdownReport(report);
    assert.match(md, /Verdict: \*\*7\/7 CHECKS PASSED\*\*/);
    assert.match(md, /SOLVENT/);
    assert.match(md, /P1-P7 all PROVEN/);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("runVerifyJudge fails closed when pool solvency, proof, cert, DeWEB, or gateway breaks", async () => {
  const { chain, fetchFn, provePolicy } = makeMockDeps({
    tamperPoolInsolvent: true,
    tamperDewebBody: true,
    tamperCertInvalid: true,
    tamperGatewayMode: "sandbox",
    tamperProofFail: true,
  });

  const report = await runVerifyJudge(
    { deploymentPath: DEPLOYMENT_PATH, certPath: CERT_PATH },
    {
      createChainReader: () => chain,
      fetchFn,
      provePolicy,
    },
  );

  assert.equal(report.ok, false);
  assert.equal(report.passedCount, 2);
  assert.equal(report.totalCount, 7);
  assert.match(report.verdict, /2\/7 CHECKS PASSED \(FAILED\)/);
  assert.equal(report.checks.find(c => c.id === 2)?.passed, false);
  assert.equal(report.checks.find(c => c.id === 3)?.passed, false);
  assert.equal(report.checks.find(c => c.id === 4)?.passed, false);
  assert.equal(report.checks.find(c => c.id === 6)?.passed, false);
  assert.equal(report.checks.find(c => c.id === 7)?.passed, false);
});
