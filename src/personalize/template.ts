import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { OutreachConfig } from "../config.ts";
import { ConfigError } from "../util/errors.ts";
import { readTemplateFile } from "../template-store.ts";

/**
 * Template loading + `{{placeholder}}` rendering.
 *
 * Resolution order: explicit tool param path → OUTREACH_TEMPLATE env →
 * persisted ~/.pi/.../template.md (from /outreach-template) →
 * ./outreach-template.md in CWD → bundled templates/outreach-template.md.
 */

export interface Template {
  subject: string;
  body: string;
  /** Where the template was loaded from (for reports/debugging). */
  source: string;
}

export interface RenderedTemplate {
  subject: string;
  body: string;
  /** Placeholder names left unresolved (kept visible in the output). */
  unresolved: string[];
}

const BUNDLED_TEMPLATE_PATH = fileURLToPath(
  new URL("../../templates/outreach-template.md", import.meta.url),
);

export function parseTemplate(raw: string, source: string): Template {
  const stripped = raw.replace(/<!--[\s\S]*?-->/g, "");
  const lines = stripped.split(/\r?\n/);
  const subjectIndex = lines.findIndex((line) => /^subject:/i.test(line.trim()));
  if (subjectIndex === -1) {
    throw new ConfigError(
      `Template at "${source}" has no "Subject:" line. The first non-comment line of the template must start with "Subject:".`,
    );
  }
  const subject = lines[subjectIndex].trim().replace(/^subject:\s*/i, "");
  const body = lines
    .slice(subjectIndex + 1)
    .join("\n")
    .replace(/^\n+/, "")
    .replace(/\s+$/, "");
  return { subject, body, source };
}

function readTemplate(path: string): Template {
  return parseTemplate(readFileSync(path, "utf8"), path);
}

export function loadTemplate(
  config: OutreachConfig,
  explicitPath?: string,
  cwd: string = process.cwd(),
): Template {
  if (explicitPath) {
    const abs = resolve(cwd, explicitPath);
    if (!existsSync(abs)) {
      throw new ConfigError(`Template not found at "${explicitPath}" (template_path tool parameter).`);
    }
    return readTemplate(abs);
  }
  if (config.templatePath) {
    const abs = resolve(cwd, config.templatePath);
    if (!existsSync(abs)) {
      throw new ConfigError(`Template not found at "${config.templatePath}" (OUTREACH_TEMPLATE env var).`);
    }
    return readTemplate(abs);
  }
  // Check persisted template from /outreach-template template
  const persisted = readTemplateFile();
  if (persisted) {
    return parseTemplate(persisted, "saved (pi-outreach config)");
  }
  const local = resolve(cwd, "outreach-template.md");
  if (existsSync(local)) {
    return readTemplate(local);
  }
  return readTemplate(BUNDLED_TEMPLATE_PATH);
}

export function renderTemplate(template: Template, vars: Record<string, string>): RenderedTemplate {
  const unresolved = new Set<string>();
  const substitute = (text: string): string =>
    text.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key: string) => {
      const value = vars[key];
      if (value !== undefined) return value;
      unresolved.add(key);
      return match;
    });
  return {
    subject: substitute(template.subject),
    body: substitute(template.body),
    unresolved: [...unresolved],
  };
}
