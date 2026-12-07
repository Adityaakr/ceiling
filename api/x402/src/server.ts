import {createServer, type IncomingMessage, type ServerResponse} from "node:http";
import type {CoverService, ServiceResult} from "./service.js";
import {HttpError} from "./types.js";

export async function startCoverServer(service: CoverService, port: number, host = "127.0.0.1") {
  const server = createServer((req, res) => {
    void handle(service, req, res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Cover service failed to bind");
  const displayHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const url = `http://${displayHost}:${address.port}`;
  return {
    url,
    host,
    port: address.port,
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}

async function handle(service: CoverService, req: IncomingMessage, res: ServerResponse) {
  try {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    let result: ServiceResult;
    if (req.method === "GET" && url.pathname === "/health") result = await service.health();
    else if (req.method === "GET" && url.pathname === "/quote") {
      result = await service.quote({
        vault: url.searchParams.get("vault") ?? undefined,
        certId: url.searchParams.get("certId") ?? undefined,
        limit: url.searchParams.get("limit") ?? undefined,
      });
    } else if (req.method === "POST" && url.pathname === "/cover") {
      const body = await readJson(req);
      const header = headerValue(req.headers["x-payment"]) ?? headerValue(req.headers["payment-signature"]);
      result = await service.cover(body, header);
    } else {
      result = {status: 404, body: {error: "Not found", code: "not_found"}};
    }
    send(res, result);
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 400;
    const message = error instanceof HttpError ? error.message : "Expected JSON";
    const code = error instanceof HttpError ? error.code : "bad_request";
    send(res, {status, body: {error: message, code}});
  }
}

function send(res: ServerResponse, result: ServiceResult) {
  const body = JSON.stringify(result.body);
  res.writeHead(result.status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    ...result.headers,
  });
  res.end(body);
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 65_536) {
        reject(new HttpError(413, "Request body is too large", "too_large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) {
        reject(new HttpError(400, "Expected a JSON object", "bad_request"));
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new HttpError(400, "Expected JSON", "bad_request"));
      }
    });
    req.on("error", () => reject(new HttpError(400, "Expected JSON", "bad_request")));
  });
}
