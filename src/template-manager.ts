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
 * No arg — prints current template + system prompt.
 * "template" — opens email template in multi-line editor for editing.
 * "prompt"  — opens DeepSeek system prompt in multi-line editor for editing.
 */
export async function templateManagerHandler(args: string, ctx: ExtensionCommandContext): Promise<void> {
  const sub = args?.trim().toLowerCase() ?? "";

  if (sub === "template") {
    const current = readTemplateFile();
    const defaultBody = safeRead(BUNDLED_TEMPLATE_PATH);
    const prefill = current ?? defaultBody ?? "";
    const result = await ctx.ui.editor("Edit outreach email template", prefill);
    if (result === undefined) {
      ctx.ui.notify("Template editing cancelled — no changes saved.", "warning");
      return;
    }
    // Validate that it has a Subject: line
    if (!/^subject:/im.test(result.trim())) {
      ctx.ui.notify(
        "Template missing Subject: line — first line must start with 'Subject:'. Changes not saved.",
        "error",
      );
      return;
    }
    writeTemplateFile(result);
    ctx.ui.notify("Email template saved — will be used on next /outreach run.", "info");
    return;
  }

  if (sub === "prompt") {
    const current = readSystemPromptFile();
    const prefill = current ?? DEFAULT_SYSTEM_PROMPT;
    const result = await ctx.ui.editor("Edit DeepSeek system prompt", prefill);
    if (result === undefined) {
      ctx.ui.notify("System prompt editing cancelled — no changes saved.", "warning");
      return;
    }
    writeSystemPromptFile(result.trim());
    ctx.ui.notify("System prompt saved — will be used on next /outreach run.", "info");
    return;
  }

  // No subcommand: print current state
  const lines: string[] = [];
  lines.push("**Outreach template**");
  if (hasTemplateFile()) {
    const tmpl = readTemplateFile();
    lines.push("```");
    lines.push(tmpl ?? "(missing)");
    lines.push("```");
    lines.push(`Source: saved (pi-outreach config)`);
  } else {
    const bundled = safeRead(BUNDLED_TEMPLATE_PATH) ?? "(bundled default not available)";
    lines.push(`Source: bundled default (edit with \`/outreach-template template\`)`);
    lines.push("```");
    lines.push(bundled);
    lines.push("```");
  }
  lines.push("");
  lines.push("**DeepSeek system prompt**");
  if (hasSystemPromptFile()) {
    lines.push("```");
    lines.push(readSystemPromptFile() ?? "(missing)");
    lines.push("```");
    lines.push(`Source: saved (pi-outreach config)`);
  } else {
    lines.push(`Source: built-in default (edit with \`/outreach-template prompt\`)`);
    lines.push("```");
    lines.push(DEFAULT_SYSTEM_PROMPT);
    lines.push("```");
  }

  const output = lines.join("\n");
  // In TUI mode show a notification + status widget; in RPC mode notify only
  ctx.ui.notify("Template + system prompt displayed above.", "info");
  // Use setWidget to show the text
  ctx.ui.setWidget("outreach-template", output.split("\n"), { placement: "aboveEditor" });
}

/** Read a file, return undefined on any error. */
function safeRead(path: string): string | undefined {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return undefined;
  }
}
