import {createServer, type Server} from "node:http";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {fileJournal} from "./journal.js";
import {loadConfig, type TapeoutConfig} from "./config.js";
import {connectChain} from "./chain.js";
import {createLogger, redact} from "./redact.js";
import {createTapeoutService, TapeoutError, type TapeoutRequest} from "./service.js";

export async function openTapeout(env: NodeJS.ProcessEnv = process.env) {
  const config = loadConfig(env);
  const connected = await connectChain(config);
  const service = createTapeoutService({
    chainId: connected.chainId,
    localFork: connected.localFork,
    forkSend: config.forkSend,
    mainnetSend: config.mainnetSend,
    operator: connected.operator,
    prover: connected.prover,
    processor: config.processor,
    registry: config.registry,
    vaultCodehash: config.vaultCodehash,
    usdt: config.usdt,
    fee: config.fee,
    maxGates: config.maxGates,
    ownerDailyLimit: config.ownerDailyLimit,
    dailySpendCapWei: config.dailySpendCapWei,
    testHooks: config.testHooks,
    now: () => new Date(),
    log: createLogger(config.secrets),
    redact: text => redact(text, config.secrets),
    journal: fileJournal(config.journalPath),
    chain: connected.chain,
  });
  return {config, connected, service};
}

export function createTapeoutServer(service: ReturnType<typeof createTapeoutService>, secrets: readonly string[]) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname.startsWith("/tapeout/")) {
        const id = decodeURIComponent(url.pathname.slice("/tapeout/".length));
        const result = await service.get(id);
        sendJson(res, result.httpStatus, result.body, secrets);
        return;
      }
      if (req.method === "POST" && url.pathname === "/tapeout") {
        const request = await readJson(req);
        const result = await service.handle(request);
        sendJson(res, result.httpStatus, result.body, secrets);
        return;
      }
      sendJson(res, 404, {error: "Not found"}, secrets);
    } catch (error) {
      const status = error instanceof TapeoutError ? error.status : 500;
      const message = redact(error instanceof Error ? error.message : "Tape-out failed", secrets);
      sendJson(res, status, {error: message}, secrets);
    }
  });
  server.requestTimeout = 0;
  return server;
}

export function listen(server: Server, port: number, host: string) {
  return new Promise<void>((resolve, reject) => {
    const fail = (error: Error) => reject(error);
    server.once("error", fail);
    server.listen(port, host, () => {
      server.off("error", fail);
      resolve();
    });
  });
}

async function readJson(req: import("node:http").IncomingMessage): Promise<TapeoutRequest> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 128 * 1024) throw new TapeoutError("Request body is too large", 400);
    chunks.push(buffer);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new TapeoutError("Expected a JSON object", 400);
    }
    return parsed as TapeoutRequest;
  } catch (error) {
    if (error instanceof TapeoutError) throw error;
    throw new TapeoutError("Request body is not JSON", 400);
  }
}

function sendJson(res: import("node:http").ServerResponse, status: number,
  body: unknown, secrets: readonly string[]) {
  const json = redact(JSON.stringify(body), secrets);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(json),
  });
  res.end(json);
}

export async function main(env: NodeJS.ProcessEnv = process.env) {
  const opened = await openTapeout(env);
  const server = createTapeoutServer(opened.service, opened.config.secrets);
  await listen(server, opened.config.port, opened.config.host);
  createLogger(opened.config.secrets)({
    event: "listening", host: opened.config.host, port: opened.config.port,
  });
  return {server, close: () => { server.close(); opened.connected.close(); }};
}

const isMain = process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  main().catch(error => {
    console.error(redact(error instanceof Error ? error.message : String(error), collectFromArgv()));
    process.exitCode = 1;
  });
}

function collectFromArgv() {
  return loadSecretsQuietly(process.env);
}

function loadSecretsQuietly(env: NodeJS.ProcessEnv) {
  try {
    return loadConfig(env).secrets;
  } catch {
    return [];
  }
}

export type {TapeoutConfig};
