export function createRpc(options: {
  urls: string[];
  quorum?: number;
  strictQuorum?: number;
  shuffle?: boolean;
  timeoutMs?: number;
  headGraceMs?: number;
  fetchImpl?: typeof fetch;
}): {
  urls: string[];
  pinBlock(): Promise<string>;
};
