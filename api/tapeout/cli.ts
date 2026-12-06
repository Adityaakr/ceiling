import {readFile} from "node:fs/promises";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {parseArgs} from "node:util";
import {collectSecrets, redact} from "./redact.js";
import {openTapeout} from "./server.js";
import type {TapeoutRequest} from "./service.js";

async function main() {
  const {values} = parseArgs({
    options: {
      send: {type: "boolean", default: false},
      confirm: {type: "string"},
      request: {type: "string"},
    },
  });
  if (!values.request) {
    console.error("Usage: tsx api/tapeout/cli.ts --request FILE [--send] [--confirm DRY_RUN_HASH]\n" +
      "A mainnet send also needs CEILING_MAINNET_SEND=1. Fork sends need CEILING_FORK_SEND=1.");
    process.exitCode = 1;
    return;
  }
  const parsed = JSON.parse(await readFile(values.request, "utf8")) as TapeoutRequest;
  const request: TapeoutRequest = {
    ...parsed,
    send: values.send || parsed.send === true,
    confirm: values.confirm ?? parsed.confirm,
  };
  const opened = await openTapeout();
  try {
    const result = await opened.service.handle(request);
    process.stdout.write(JSON.stringify(result.body, null, 2) + "\n");
    if (result.httpStatus >= 400 && result.httpStatus !== 402) process.exitCode = 1;
  } finally {
    opened.connected.close();
  }
}

const isMain = process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  main().catch(error => {
    console.error(redact(error instanceof Error ? error.message : String(error), collectSecrets(process.env)));
    process.exitCode = 1;
  });
}
