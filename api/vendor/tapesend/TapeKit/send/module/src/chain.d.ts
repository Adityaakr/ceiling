export function endpointId(chainId: number, container: string): string;

export interface TapeSendMessage {
  to: string;
  index: number;
  from: string;
  blockNumber: number;
  digest: string;
  chainId?: number;
  direction?: string;
}

export interface TapeSendChain {
  outbox(container: string, opts?: {before?: string | number | bigint; limit?: number; block?: string}): Promise<{
    count: number;
    items: TapeSendMessage[];
    block: string;
  }>;
  fetchMessage(message: TapeSendMessage): Promise<{payload: Uint8Array; ref: string; txHint: string | null}>;
  hubStatus(block: string): Promise<{
    sealed: boolean;
    owner: string;
    implementation: string;
    expectedImplementation: boolean;
    inEffect: boolean;
  }>;
  decodeSentLog(log: {
    address?: string;
    topics?: string[];
    data?: string;
    transactionHash?: string;
    logIndex?: string | number;
  }): {to: string; from: string; ref: string; inboxIndex: bigint; outboxIndex: bigint; payload: Uint8Array} | null;
}

export function createTapeSendChain(options?: {
  hub?: string;
  rpc?: unknown;
  rpcUrls?: string[];
  quorum?: number;
  network?: object;
  fetchImpl?: typeof fetch;
}): TapeSendChain;

export const HUB_MAINNET: string;
export const HUB_TOPIC: {readonly Sent: string};
