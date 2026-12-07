import {FALLBACK_LABEL} from "./constants.js";

export {FALLBACK_LABEL};

/** JSON notices stay off unless this is set. Monday's fallback decision is not made here. */
export function fallbackMode(env: NodeJS.ProcessEnv = process.env) {
  return env.CEILING_NOTICES_MODE === "json";
}
