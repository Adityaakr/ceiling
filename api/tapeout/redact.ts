// Secrets are removed before any text is logged, stored on a job, or returned.

export function collectSecrets(env: NodeJS.ProcessEnv): string[] {
  const named = ["CEILING_PROVER_KEY", "CEILING_OPERATOR_KEY", "CEILING_DEPLOYER_KEY",
    "CEILING_OWNER_KEY", "CEILING_AGENT_KEY"];
  return named.flatMap(name => {
    const value = env[name];
    return value && value.length >= 16 ? [value] : [];
  });
}

export function redact(text: string, secrets: readonly string[]): string {
  const forms = new Set<string>();
  for (const secret of secrets) {
    if (!secret || secret.length < 16) continue;
    const bare = secret.slice(0, 2).toLowerCase() === "0x" ? secret.slice(2) : secret;
    for (const value of [secret, bare, bare.length >= 16 ? `0x${bare}` : ""]) {
      if (value.length < 16) continue;
      forms.add(value);
      forms.add(value.toLowerCase());
      forms.add(value.toUpperCase());
    }
  }
  let out = text;
  for (const form of [...forms].sort((a, b) => b.length - a.length)) {
    if (out.includes(form)) out = out.split(form).join("[redacted]");
  }
  return out;
}

export function createLogger(secrets: readonly string[]) {
  return (event: Record<string, unknown>) => {
    console.error(redact(JSON.stringify(event), secrets));
  };
}
