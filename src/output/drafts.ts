import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { OutreachConfig } from "../config.ts";
import type { Business, Enrichment, PersonalizedEmail } from "../types.ts";
import type { GraphClient } from "../clients/graph.ts";
import { toEml } from "./eml.ts";

/**
 * Draft output: "outlook" mode delegates to the Graph client; "dry-run" mode
 * writes OUTREACH_OUTPUT_DIR/<run-timestamp>/<slug>.eml + .md for human review.
 */

export type DraftMode = "outlook" | "dry-run";

export interface DraftRecord {
  mode: DraftMode;
  /** Outlook web link (or outlook:<id>) in outlook mode; .eml file path in dry-run mode. */
  location: string;
}

export interface DraftWriterDeps {
  graph?: GraphClient;
  now?: () => number;
}

export interface DraftWriter {
  write(
    business: Business,
    email: PersonalizedEmail,
    enrichment: Enrichment | undefined,
    mode: DraftMode,
    signal?: AbortSignal,
  ): Promise<DraftRecord>;
  /** Dry-run output directory once created (undefined before the first dry-run draft). */
  getOutputDir(): string | undefined;
}

export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "business";
}

function formatRunStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function toMarkdown(business: Business, email: PersonalizedEmail, enrichment?: Enrichment): string {
  const lines: string[] = [
    `# Draft — ${business.name}`,
    "",
    "## Business facts",
    `- Address: ${business.address || "(unknown)"}`,
    `- Website: ${business.websiteUri ?? enrichment?.fetchedUrl ?? "(none found)"}`,
    `- Types: ${business.types.join(", ") || "(none)"}`,
    `- Rating: ${business.rating !== undefined ? `${business.rating} (${business.userRatingCount ?? 0} reviews)` : "(none)"}`,
    `- Contact email (scraped): ${enrichment?.contactEmail ?? "(none — fill in during review)"}`,
    "",
    "## Personalization",
    `- Personalized: ${email.personalized ? "yes" : `no — ${email.fallbackReason ?? "fallback"}`}`,
  ];
  if (email.unresolvedPlaceholders && email.unresolvedPlaceholders.length > 0) {
    lines.push(`- Unresolved placeholders: ${email.unresolvedPlaceholders.join(", ")}`);
  }
  lines.push("", "## Subject", email.subject, "", "## Body", "", email.bodyText, "");
  return lines.join("\n");
}

export function createDraftWriter(config: OutreachConfig, deps: DraftWriterDeps = {}): DraftWriter {
  const now = deps.now ?? Date.now;
  const runStamp = formatRunStamp(new Date(now()));
  const usedSlugs = new Map<string, number>();
  let outputDir: string | undefined;

  function uniqueSlug(name: string): string {
    const base = slugify(name);
    const count = (usedSlugs.get(base) ?? 0) + 1;
    usedSlugs.set(base, count);
    return count === 1 ? base : `${base}-${count}`;
  }

  async function write(
    business: Business,
    email: PersonalizedEmail,
    enrichment: Enrichment | undefined,
    mode: DraftMode,
    signal?: AbortSignal,
  ): Promise<DraftRecord> {
    if (mode === "outlook") {
      if (!deps.graph) throw new Error("Graph client unavailable for outlook draft mode");
      const created = await deps.graph.createDraft(email, enrichment?.contactEmail, signal);
      return { mode, location: created.webLink ?? `outlook:${created.id ?? "draft"}` };
    }

    if (!outputDir) {
      outputDir = resolve(config.outputDir, runStamp);
      mkdirSync(outputDir, { recursive: true });
    }
    const slug = uniqueSlug(business.name);
    const emlPath = join(outputDir, `${slug}.eml`);
    writeFileSync(emlPath, toEml(email, business, { date: new Date(now()), to: enrichment?.contactEmail }), "utf8");
    writeFileSync(join(outputDir, `${slug}.md`), toMarkdown(business, email, enrichment), "utf8");
    return { mode: "dry-run", location: emlPath };
  }

  return { write, getOutputDir: () => outputDir };
}
