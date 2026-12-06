// Payment rail for a tape-out. `usdt0` is a confirmed transfer whose transaction
// hash is the idempotency key. `exact` is the x402 exact scheme. The live
// exact settler is a fork-only mock until api/x402 is on main.

export interface Settlement {
  key: string;
  payer: string;
  txHash: string;
  amount: bigint;
  scheme: "exact" | "usdt0";
}

export interface X402Accept {
  scheme: "exact";
  network: "eip155:196";
  maxAmountRequired: string;
  resource: string;
  description: string;
  mimeType: "application/json";
  payTo: string;
  maxTimeoutSeconds: number;
  asset: string;
  extra: {name: "USDT0"; version: "1"};
}

export function exactAccept(payTo: string, asset: string, amount: bigint): X402Accept {
  return {
    scheme: "exact",
    network: "eip155:196",
    maxAmountRequired: amount.toString(),
    resource: "/tapeout",
    description: "Flat USDT0 fee for one Ceiling policy tape-out",
    mimeType: "application/json",
    payTo,
    maxTimeoutSeconds: 300,
    asset,
    extra: {name: "USDT0", version: "1"},
  };
}
