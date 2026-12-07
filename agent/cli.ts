import { Ceiling, loadConfig, toJson } from "./client.js";
import { loadPending, pendingDirectory, removePending } from "./pending.js";

function scrub(message: string): string {
  const key = process.env.CEILING_AGENT_KEY;
  if (typeof key === "string" && key.length > 8) return message.split(key).join("[redacted]");
  return message;
}

/** Human channel: `ceiling approve <pending-id>`. The model has no tool that calls this. */
async function approve(id: string): Promise<void> {
  const configPath = process.env.CEILING_CONFIG;
  if (!configPath) throw new Error("Set CEILING_CONFIG to a deployment file");
  const pending = loadPending(pendingDirectory(configPath), id);
  const config = loadConfig(configPath);
  if (getAddressSafe(config.vault) !== getAddressSafe(pending.vault) || config.chainId !== pending.chainId) {
    throw new Error("Pending action does not match this deployment");
  }
  const ceiling = await Ceiling.connect(config);
  try {
    const preview = await ceiling.vault.pay(pending.payee, pending.amountCents, pending.memo);
    if (preview.dryRunHash !== pending.dryRunHash) {
      throw new Error("Pending payment no longer matches the vault. Request a new payment.");
    }
    const paid = await ceiling.vault.pay(pending.payee, pending.amountCents, pending.memo, { send: true });
    removePending(pendingDirectory(configPath), id);
    console.log(JSON.stringify(toJson({
      approved: true,
      pendingId: id,
      outcome: paid.outcome,
      payId: paid.payId,
      transactionHash: paid.transactionHash,
    })));
  } finally {
    ceiling.close();
  }
}

function getAddressSafe(value: string): string {
  return value.toLowerCase();
}

const [command, id, extra] = process.argv.slice(2);
if (command !== "approve" || !id || extra !== undefined) {
  console.error("Usage: ceiling approve <pending-id>");
  process.exit(1);
}

approve(id).catch(error => {
  console.error(scrub(error instanceof Error ? error.message : "Approve failed"));
  process.exit(1);
});
