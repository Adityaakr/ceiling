import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { PlaceholderError, loadDeployment, renderSubmission, submissionFromFile } from "./fill-submission.js";

const require = createRequire(import.meta.url);
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const placeholder = /0x(?:\.\.\.|…)/u;
const forkFile = join(root, "deployments/xlayer-fork.example.json");
const mainnetFile = join(root, "deployments/xlayer-mainnet.example.json");

function runCli(input: string, out: string) {
  const tsx = require.resolve("tsx/cli");
  return spawnSync(process.execPath, [tsx, join(root, "scripts/fill-submission.ts"), input, "--out", out], {
    cwd: root,
    encoding: "utf8",
  });
}

test("the mainnet example still contains placeholders and is refused", async () => {
  const directory = await mkdtemp(join(tmpdir(), "ceiling-submission-"));
  const out = join(directory, "SUBMISSION.md");
  await assert.rejects(submissionFromFile(mainnetFile), (error: unknown) => {
    assert.ok(error instanceof PlaceholderError);
    assert.match(error.message, /placeholder/);
    assert.ok(error.paths.includes("processor"));
    return true;
  });
  const cli = runCli(mainnetFile, out);
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /placeholder/);
  await assert.rejects(stat(out));
  await rm(directory, { recursive: true });
});

test("the fork fixture fills a submission with no placeholder left", async () => {
  const markdown = await submissionFromFile(forkFile);
  assert.equal(placeholder.test(markdown), false);
  assert.match(markdown, /discretionary cover, not a regulated insurance contract/);
  assert.match(markdown, /fork-demonstrated/);
  assert.match(markdown, /\$5,000 staged attack attempt is \*\*Held\*\*/);
  assert.match(markdown, /\$1\.50 attempt is \*\*Refused\*\*/);
  assert.match(markdown, /\$1\.25 attempt is \*\*Paid\*\*/);
  assert.match(markdown, /P1-P7/);
  assert.match(markdown, /window\.ceilingRecheck/);
  assert.match(markdown, /720b462/);
  assert.match(markdown, /OUTREACH_CERTS\.md/);
  assert.match(markdown, /not a finished mainnet payout/);

  const mainnetDoc = await submissionFromFile(join(root, "deployments/xlayer-mainnet.json"));
  assert.equal(placeholder.test(mainnetDoc), false);
  assert.equal(mainnetDoc, await readFile(join(root, "docs/SUBMISSION.md"), "utf8"));
  const { gates } = JSON.parse(await readFile(join(root, "deployments/xlayer-mainnet-cert.json"), "utf8")) as { gates: number };
  const counts = [...mainnetDoc.matchAll(/(\d+)[- ]NAND/g)].map(match => Number(match[1]));
  assert.deepEqual([...new Set(counts)], [gates], "the submission prints the certified chip's NAND count only");
  assert.doesNotMatch(markdown, /\d[- ]NAND/, "a fixture names no certified chip");

  const directory = await mkdtemp(join(tmpdir(), "ceiling-submission-"));
  const out = join(directory, "SUBMISSION.md");
  const cli = runCli(forkFile, out);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(await readFile(out, "utf8"), markdown);
  await rm(directory, { recursive: true });
});

test("a recorded mainnet deployment renders mainnet wording with zero placeholders", () => {
  const recorded = loadDeployment({
    network: "xlayer-mainnet",
    chainId: 196,
    fork: false,
    status: "recorded",
    note: "Recorded mainnet test fixture.",
    token: "0x779Ded0c9e1022225f8E0630b35a9b54bE713736",
    processor: "0x1111111111111111111111111111111111111111",
    circuits: { pricing: 1, claims: 2, policyFrom: 3 },
    factory: "0x2222222222222222222222222222222222222222",
    registry: "0x3333333333333333333333333333333333333333",
    cover: "0x4444444444444444444444444444444444444444",
    pool: "0x5555555555555555555555555555555555555555",
    claims: "0x6666666666666666666666666666666666666666",
    flags: "0x7777777777777777777777777777777777777777",
    vaultCodehash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    access: {
      repo: "https://github.com/Adityaakr/ceiling",
      deweb: "https://3-2-495.tapekit.org/",
      tapeName: "ceiling.tape",
      demoVideo: "https://youtu.be/example1234",
    },
  });
  const markdown = renderSubmission(recorded, "deployments/xlayer-mainnet.json");
  assert.equal(placeholder.test(markdown), false);
  assert.match(markdown, /Recorded mainnet values from this file\./);
  assert.match(markdown, /https:\/\/3-2-495\.tapekit\.org\//);
  assert.match(markdown, /ceiling\.tape/);
  assert.match(markdown, /https:\/\/youtu\.be\/example1234/);
});

test("a status left as placeholder is refused after the ellipsis addresses are gone", () => {
  const raw: unknown = JSON.parse(JSON.stringify({
    network: "xlayer-mainnet",
    chainId: 196,
    fork: false,
    status: "placeholder",
    note: "Addresses filled, status not updated.",
    token: "0x779Ded0c9e1022225f8E0630b35a9b54bE713736",
    processor: "0x1111111111111111111111111111111111111111",
    circuits: { pricing: 1, claims: 2, policyFrom: 3 },
    factory: "0x2222222222222222222222222222222222222222",
    registry: "0x3333333333333333333333333333333333333333",
    cover: "0x4444444444444444444444444444444444444444",
    pool: "0x5555555555555555555555555555555555555555",
    claims: "0x6666666666666666666666666666666666666666",
    flags: "0x7777777777777777777777777777777777777777",
    vaultCodehash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    access: { repo: "https://github.com/Adityaakr/ceiling", deweb: null, tapeName: null, demoVideo: null },
  }));
  assert.throws(() => loadDeployment(raw), PlaceholderError);
});

test("an ellipsis hidden in a note is refused", () => {
  const raw: unknown = {
    note: "See 0x… for the processor",
  };
  assert.throws(() => loadDeployment(raw), PlaceholderError);
});
