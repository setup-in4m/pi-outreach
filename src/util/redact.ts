/** Mask configured secret values in text before it reaches logs or reports. */
export function redact(text: string, secrets: readonly (string | undefined)[]): string {
  let out = text;
  for (const secret of secrets) {
    if (!secret || secret.length === 0) continue;
    out = out.split(secret).join("***");
  }
  return out;
}

/** Recursively redact every string inside a JSON-ish value. Returns a copy. */
export function redactDeep<T>(value: T, secrets: readonly (string | undefined)[]): T {
  if (typeof value === "string") {
    return redact(value, secrets) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDeep(item, secrets)) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = redactDeep(item, secrets);
    }
    return out as unknown as T;
  }
  return value;
}
