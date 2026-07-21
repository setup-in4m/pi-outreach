import { readFileSync, writeFileSync, mkdirSync, chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { platform } from "node:os";

/** Directory holding pi-outreach persisted resources (same as config-store). */
function storeDir(): string {
  if (platform() === "win32") {
    const home = process.env.USERPROFILE ?? process.env.HOME ?? ".";
    return join(home, ".pi", "agent", "extensions", "pi-outreach");
  }
  const home = process.env.HOME ?? ".";
  return join(home, ".pi", "agent", "extensions", "pi-outreach");
}

function ensureDir(): void {
  mkdirSync(storeDir(), { recursive: true });
}

// ── Template ──────────────────────────────────────────────

const TEMPLATE_FILE = "template.md";

/** Read persisted template. Returns undefined when not yet saved. */
export function readTemplateFile(): string | undefined {
  const path = join(storeDir(), TEMPLATE_FILE);
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return undefined;
  }
}

/** Persist template. Creates store dir if needed. */
export function writeTemplateFile(content: string): void {
  ensureDir();
  const path = join(storeDir(), TEMPLATE_FILE);
  writeFileSync(path, content, { encoding: "utf-8", mode: 0o600, flag: "w" });
  try { chmodSync(path, 0o600); } catch { /* Windows no-op */ }
}

export function hasTemplateFile(): boolean {
  return existsSync(join(storeDir(), TEMPLATE_FILE));
}

// ── System prompt ─────────────────────────────────────────

const SYSTEM_PROMPT_FILE = "system-prompt.txt";

/** Read persisted system prompt. Returns undefined when not yet saved. */
export function readSystemPromptFile(): string | undefined {
  const path = join(storeDir(), SYSTEM_PROMPT_FILE);
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return undefined;
  }
}

/** Persist system prompt. Creates store dir if needed. */
export function writeSystemPromptFile(content: string): void {
  ensureDir();
  const path = join(storeDir(), SYSTEM_PROMPT_FILE);
  writeFileSync(path, content, { encoding: "utf-8", mode: 0o600, flag: "w" });
  try { chmodSync(path, 0o600); } catch { /* Windows no-op */ }
}

export function hasSystemPromptFile(): boolean {
  return existsSync(join(storeDir(), SYSTEM_PROMPT_FILE));
}

/** Default system prompt used when none is saved. */
export const DEFAULT_SYSTEM_PROMPT = [
  "You rewrite outreach email templates so they are tailored to a specific business.",
  "Rules:",
  "- Keep the sender's core offer, tone, and approximate length (within about 20%).",
  "- Use only facts provided in the business context (website text, reviews, ratings); never fabricate claims, numbers, or pricing.",
  "- Resolve template placeholders naturally; do not leave {{...}} markers in your output.",
  '- Reply with ONLY a JSON object of the shape {"subject": string, "body": string} — no prose, no markdown fences.',
].join("\n");
