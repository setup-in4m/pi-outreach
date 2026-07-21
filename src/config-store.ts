import { readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { platform } from "node:os";
import { ConfigError } from "./util/errors.ts";

/** Keys persisted by /outreach-setup. Every field is optional — empty means "not configured via setup". */
export interface ConfigFile {
  GOOGLE_PLACES_API_KEY?: string;
  DEEPSEEK_API_KEY?: string;
  BRAVE_API_KEY?: string;
  TAVILY_API_KEY?: string;
  MS_CLIENT_ID?: string;
  MS_TENANT_ID?: string;
  JINA_API_KEY?: string;
}

/** Human-readable labels for each config field. */
export const CONFIG_FIELD_LABELS: Record<keyof ConfigFile, string> = {
  GOOGLE_PLACES_API_KEY: "Google Places API key (required)",
  DEEPSEEK_API_KEY: "DeepSeek API key (for email personalization)",
  BRAVE_API_KEY: "Brave Search API key (optional web-search provider)",
  TAVILY_API_KEY: "Tavily Search API key (optional web-search provider)",
  MS_CLIENT_ID: "Microsoft Entra app client ID (for Outlook drafts)",
  MS_TENANT_ID: "Microsoft tenant ID (default: consumers)",
  JINA_API_KEY: "Jina Reader API key (for JS-rendered page scraping)",
};

function configDir(): string {
  // Match the convention already used by graph.ts for tokens.json:
  // ~/.pi/agent/extensions/pi-outreach/
  if (platform() === "win32") {
    const home = process.env.USERPROFILE ?? process.env.HOME ?? ".";
    return join(home, ".pi", "agent", "extensions", "pi-outreach");
  }
  const home = process.env.HOME ?? ".";
  return join(home, ".pi", "agent", "extensions", "pi-outreach");
}

function configPath(): string {
  return join(configDir(), "config.json");
}

/** Read persisted config. Returns undefined if file doesn't exist or is corrupt. */
export function readConfigFile(): ConfigFile | undefined {
  try {
    const raw = readFileSync(configPath(), "utf-8");
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return undefined;
    }
    const obj = parsed as Record<string, unknown>;
    const out: ConfigFile = {};
    const keys: (keyof ConfigFile)[] = [
      "GOOGLE_PLACES_API_KEY",
      "DEEPSEEK_API_KEY",
      "BRAVE_API_KEY",
      "TAVILY_API_KEY",
      "MS_CLIENT_ID",
      "MS_TENANT_ID",
      "JINA_API_KEY",
    ];
    for (const key of keys) {
      const value = obj[key];
      if (typeof value === "string" && value.trim().length > 0) {
        out[key] = value.trim();
      }
    }
    return out;
  } catch {
    return undefined;
  }
}

/** Persist config to disk. Creates parent directories. */
export function writeConfigFile(config: ConfigFile): void {
  mkdirSync(configDir(), { recursive: true });
  // Sort keys for stable, readable output
  const ordered: Partial<Record<keyof ConfigFile, string>> = {};
  for (const key of [
    "GOOGLE_PLACES_API_KEY",
    "DEEPSEEK_API_KEY",
    "BRAVE_API_KEY",
    "TAVILY_API_KEY",
    "MS_CLIENT_ID",
    "MS_TENANT_ID",
    "JINA_API_KEY",
  ] as const) {
    if (config[key]) ordered[key] = config[key];
  }
  writeFileSync(configPath(), JSON.stringify(ordered, null, 2) + "\n", {
    encoding: "utf-8",
    mode: 0o600,
    flag: "w",
  });
  // chmodSync is a no-op on Windows (documented caveat), but belt-and-suspenders
  try {
    chmodSync(configPath(), 0o600);
  } catch {
    // Windows; ignore
  }
}

/** Mask a secret value for display: show first 4 + last 4 chars, hide middle. */
export function maskSecret(value: string | undefined): string {
  if (!value) return "(not set)";
  if (value.length <= 8) return "********";
  return value.slice(0, 4) + "****" + value.slice(-4);
}
