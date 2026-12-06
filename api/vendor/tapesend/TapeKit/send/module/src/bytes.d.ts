export function ascii(text: string): Uint8Array;
export function concat(...parts: Uint8Array[]): Uint8Array;
export function addressBytes(address: string): Uint8Array;
export function hexToBytes(hex: string, expectedLength?: number): Uint8Array;
export function equalBytes(left: Uint8Array, right: Uint8Array): boolean;
export function bytesToHex(bytes: Uint8Array): string;
