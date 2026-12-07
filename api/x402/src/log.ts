export interface Logger {
  info(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
  redact(value: string): string;
}

const dropped = new Set(["key", "secret", "privatekey", "passphrase", "authorization", "signature", "operatorkey"]);

export function createLogger(secrets: readonly string[], sink: (line: string) => void = line => console.log(line)): Logger {
  const needles = secrets.flatMap(secret => {
    if (secret.length < 8) return [];
    const bare = secret.replace(/^0x/i, "");
    return bare === secret ? [secret] : [secret, bare];
  }).filter(secret => secret.length >= 8);

  function redact(value: string): string {
    let out = value;
    for (const secret of needles) out = out.split(secret).join("[redacted]");
    return out;
  }

  function write(level: string, message: string, fields?: Record<string, unknown>) {
    const safe: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(fields ?? {})) {
      if (dropped.has(key.toLowerCase())) continue;
      safe[key] = typeof value === "string" ? redact(value) : value;
    }
    sink(redact(JSON.stringify({t: new Date().toISOString(), level, message: redact(message), ...safe})));
  }

  return {
    info: (message, fields) => write("info", message, fields),
    error: (message, fields) => write("error", message, fields),
    redact,
  };
}
