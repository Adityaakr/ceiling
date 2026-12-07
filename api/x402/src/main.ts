import {JsonRpcProvider} from "ethers";
import {EthersChain} from "./chain.js";
import {configFromEnv} from "./config.js";
import {createFacilitator} from "./facilitator.js";
import {createLogger} from "./log.js";
import {CoverService} from "./service.js";
import {startCoverServer} from "./server.js";

const config = configFromEnv();
const log = createLogger(config.secrets);
const provider = new JsonRpcProvider(config.rpcUrl, 196, {staticNetwork: true, cacheTimeout: -1});
const chain = new EthersChain(provider, config.coverDesk, config.usdt0, config.operatorKey);
const asset = await chain.asset();
const facilitator = createFacilitator(config.okx, provider, asset.address);
const displayHost = config.host === "0.0.0.0" || config.host === "::" ? "127.0.0.1" : config.host;
const resource = config.publicUrl ? `${config.publicUrl}/cover` : `http://${displayHost}:${config.port}/cover`;
const service = new CoverService({
  chain,
  facilitator,
  asset,
  resourceUrl: resource,
  maxPremiumCents: config.maxPremiumCents,
  dailySpendCents: config.dailySpendCents,
  payerLimit: config.payerLimit,
  payerWindowMs: config.payerWindowMs,
  maxTimeoutSeconds: config.maxTimeoutSeconds,
  log,
});
const server = await startCoverServer(service, config.port, config.host);
log.info("x402 cover listening", {
  host: server.host,
  port: server.port,
  url: config.publicUrl ?? server.url,
  facilitator: facilitator.kind,
  payTo: chain.operator(),
  network: "eip155:196",
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void server.close().then(() => provider.destroy());
  });
}
