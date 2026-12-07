/** X Layer TapeSend addresses recorded in CE-18. Not a second source of truth for the ABI. */
export const CHAIN_ID = 196n;
export const HUB = "0xe61A9C7213a6Aa616C246a2B569e555B417b25ee";
export const OPENER = "0x536adD8F30f03b69f6fbF29d425A816A0dC50106";
export const FACTORY = "0x1f09daefa827f02cbb40967cc91b259763760761";
/** Implementation TapeKit's client accepts for chain 196. The live proxy may differ. */
export const DOCUMENTED_HUB_IMPLEMENTATION = "0xdCC57797089eBD9f26e686379A4323f353a3F9C6";
export const IMPLEMENTATION_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
/** Verified open fee. The opener's FEE() is what a send actually pays. */
export const DOCUMENTED_OPEN_FEE_WEI = 80_000_000_000_000_000n;
export const MAINNET_LOG_WINDOW = 100;
export const SENT_TOPIC = "0xd75bb8082dd3ae8bb88682115ee1412a8e8051cc81d0e4c01dc3b06c0cf61020";

export const NOTICE_TYPES = ["new-payee", "cover-bought", "claim-settled"] as const;
export type NoticeType = (typeof NOTICE_TYPES)[number];

export const FALLBACK_LABEL = "TapeSend notices unavailable on X Layer's current hub";
