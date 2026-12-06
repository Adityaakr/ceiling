import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAddress } from "ethers";

// Free address-security lookup. No API key. X Layer is chain 196.
export function goplusUrl(address: string, chainId: number) {
  return `https://api.gopluslabs.io/api/v1/address_security/${getAddress(address).toLowerCase()}?chain_id=${chainId}`;
}

export async function writeGoplusEvidence(address: string, evidenceDir: string, chainId: number, fetchImpl: typeof fetch = fetch) {
  try {
    const response = await fetchImpl(goplusUrl(address, chainId), {
      signal: AbortSignal.timeout(10_000),
      headers: {accept: "application/json"},
    });
    if (!response.ok) return {ok: false as const, error: `HTTP ${response.status}`};
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0) return {ok: false as const, error: "empty response"};
    await mkdir(evidenceDir, {recursive: true, mode: 0o700});
    const file = join(evidenceDir, `${getAddress(address)}.goplus.json`);
    await writeFile(file, bytes, {mode: 0o600});
    return {ok: true as const, file};
  } catch (error) {
    const message = error instanceof Error ? error.message : "request failed";
    return {ok: false as const, error: message};
  }
}
