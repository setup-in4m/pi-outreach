import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  readTemplateFile,
  writeTemplateFile,
  hasTemplateFile,
  readSystemPromptFile,
  writeSystemPromptFile,
  hasSystemPromptFile,
  DEFAULT_SYSTEM_PROMPT,
} from "./template-store.ts";

const BUNDLED_TEMPLATE_PATH = fileURLToPath(
  new URL("../../templates/outreach-template.md", import.meta.url),
);

/**
 * /outreach-template [template|prompt]
 *
 * No arg — interactive select menu (like /login):
 *   → "Edit email template" / "Edit DeepSeek system prompt"
 * "template" — shortcut: open template editor directly
 * "prompt"  — shortcut: open system prompt editor directly
 *
 * Editor always pre-fills with current content (saved if any, else bundled/button default).
 * Validation: template must have a "Subject:" line on save.
 */
export async function templateManagerHandler(args: string, ctx: ExtensionCommandContext): Promise<void> {
  const sub = args?.trim().toLowerCase() ?? "";

  // Shortcut paths
  if (sub === "template") {
    await editTemplate(ctx);
    return;
  }
  if (sub === "prompt") {
    await editSystemPrompt(ctx);
    return;
  }

  // Interactive select menu
  const choice = await ctx.ui.select("Outreach template — what would you like to edit?", [
    "Edit email template",
    "Edit DeepSeek system prompt",
  ]);
  if (choice === undefined) return; // cancelled

  if (choice === "Edit email template") {
    await editTemplate(ctx);
  } else if (choice === "Edit DeepSeek system prompt") {
    await editSystemPrompt(ctx);
  }
}

// ── helpers ──────────────────────────────────────────────

async function editTemplate(ctx: ExtensionCommandContext): Promise<void> {
  const current = readTemplateFile();
  const prefill = current ?? safeRead(BUNDLED_TEMPLATE_PATH) ?? "";
  const result = await ctx.ui.editor("Edit outreach email template", prefill);
  if (result === undefined) {
    ctx.ui.notify("Template editing cancelled — no changes saved.", "warning");
    return;
  }
  if (!/^subject:/im.test(result.trim())) {
    ctx.ui.notify(
      'Template missing "Subject:" line — first non-comment line must start with "Subject:". Changes not saved.',
      "error",
    );
    return;
  }
  writeTemplateFile(result);
  ctx.ui.notify(
    `Email template saved ${hasTemplateFile() ? "(custom)" : ""} — will be used on next /outreach run.`,
    "info",
  );
}

async function editSystemPrompt(ctx: ExtensionCommandContext): Promise<void> {
  const current = readSystemPromptFile();
  const prefill = current ?? DEFAULT_SYSTEM_PROMPT;
  const result = await ctx.ui.editor("Edit DeepSeek system prompt", prefill);
  if (result === undefined) {
    ctx.ui.notify("System prompt editing cancelled — no changes saved.", "warning");
    return;
  }
  writeSystemPromptFile(result.trim());
  ctx.ui.notify(
    `System prompt saved ${hasSystemPromptFile() ? "(custom)" : ""} — will be used on next /outreach run.`,
    "info",
  );
}

/** Read a file, return undefined on any error. */
function safeRead(path: string): string | undefined {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return undefined;
  }
}
