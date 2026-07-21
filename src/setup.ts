import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import {
  readConfigFile,
  writeConfigFile,
  maskSecret,
  CONFIG_FIELD_LABELS,
  type ConfigFile,
} from "./config-store.ts";

const ALL_KEYS: (keyof ConfigFile)[] = [
  "GOOGLE_PLACES_API_KEY",
  "DEEPSEEK_API_KEY",
  "BRAVE_API_KEY",
  "TAVILY_API_KEY",
  "MS_CLIENT_ID",
  "MS_TENANT_ID",
  "JINA_API_KEY",
];

/**
 * Handler for the /outreach-setup command.
 * Interactively prompts for each API key and persists to ~/.pi/agent/extensions/pi-outreach/config.json.
 *
 * - Environment variables always take precedence at runtime; this only sets the persistent fallback.
 * - Keys are displayed masked (first 4 + last 4) during editing.
 * - Press Enter on an empty input to keep the current value (or leave it unset).
 * - User is warned that input is visible on screen (no password mask; paste from clipboard for less exposure).
 */
export async function outreachSetupHandler(_args: string, ctx: ExtensionCommandContext): Promise<void> {
  const existing = readConfigFile() ?? {};
  const updated: ConfigFile = { ...existing };

  ctx.ui.notify(
    "pi-outreach setup — configure API keys interactively\n" +
      "• Enter a value to update; press Enter to keep current value (or leave unset).\n" +
      "• Environment variables always take precedence over these saved values.\n" +
      "• Keys are stored at ~/.pi/agent/extensions/pi-outreach/config.json (mode 0600).",
    "info",
  );

  for (const key of ALL_KEYS) {
    const current = existing[key];
    const label = CONFIG_FIELD_LABELS[key];
    const display = maskSecret(current);
    const placeholder = current ? `(current: ${display})` : "(not set)";

    const value = await ctx.ui.input(`${label} ${placeholder}`, undefined, {
      signal: ctx.signal,
    });

    if (value === undefined) {
      // User cancelled
      ctx.ui.notify("Setup cancelled — no changes saved.", "warning");
      return;
    }

    const trimmed = value.trim();
    if (trimmed.length > 0) {
      updated[key] = trimmed;
    } else if (current) {
      // Empty input = keep existing, no-op
    } else {
      // Leave unset
      delete updated[key];
    }
  }

  writeConfigFile(updated);

  const configured = ALL_KEYS.filter((k) => updated[k]).length;
  ctx.ui.notify(
    `Saved ${configured}/${ALL_KEYS.length} keys to ~/.pi/agent/extensions/pi-outreach/config.json.\n` +
      "Run /outreach <query> to start drafting outreach emails.",
    "info",
  );
}
