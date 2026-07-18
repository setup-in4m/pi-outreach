import type { OutreachConfig } from "./config.ts";
import type {
  Business,
  BusinessOutcome,
  Enrichment,
  PersonalizedEmail,
  PipelineReport,
} from "./types.ts";
import type { PlacesClient } from "./clients/places.ts";
import type { GraphClient } from "./clients/graph.ts";
import type { Scraper } from "./enrich/scraper.ts";
import type { Personalizer } from "./personalize/personalizer.ts";
import { loadTemplate, type Template } from "./personalize/template.ts";
import type { DraftMode, DraftWriter } from "./output/drafts.ts";
import { HttpError } from "./util/http.ts";
import { RateLimiter } from "./util/rate-limiter.ts";
import { redactDeep } from "./util/redact.ts";

/** Stage orchestrator: discovery → enrichment → personalization → draft. */

export interface OutreachParams {
  query: string;
  maxResults?: number;
  dryRun?: boolean;
  templatePath?: string;
}

export interface PipelineDeps {
  places: PlacesClient;
  scraper: Scraper;
  personalizer: Personalizer;
  graph?: GraphClient;
  draftWriter: DraftWriter;
  /** Pre-parsed template override (tests); default resolves via loadTemplate. */
  template?: Template;
  /** Called with the device code + verification URI during Graph sign-in. */
  onAuthPrompt?: (userCode: string, verificationUri: string) => void;
  /** Enrichment concurrency limiter; default concurrency 3. */
  enrichLimiter?: RateLimiter;
  now?: () => number;
}

export const MAX_QUERY_CHARS = 200;
export const DEFAULT_MAX_RESULTS = 5;

const REVIEW_NOTICE = "Drafts created for human review — nothing was sent.";

interface WorkItem {
  business: Business;
  outcome: BusinessOutcome;
  enrichment?: Enrichment;
  email?: PersonalizedEmail;
}

export async function runOutreach(
  params: OutreachParams,
  config: OutreachConfig,
  deps: PipelineDeps,
  signal?: AbortSignal,
  onProgress?: (message: string) => void,
): Promise<PipelineReport> {
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const notes: string[] = [...config.warnings];
  const say = (message: string) => onProgress?.(message);

  // --- input validation (before any network call) ---
  const query = (params.query ?? "").trim();
  if (!query) throw new Error("query must not be empty");
  if (query.length > MAX_QUERY_CHARS) {
    throw new Error(`query too long (${query.length} chars, max ${MAX_QUERY_CHARS})`);
  }

  let requested = params.maxResults ?? DEFAULT_MAX_RESULTS;
  if (!Number.isFinite(requested)) requested = DEFAULT_MAX_RESULTS;
  requested = Math.floor(requested);
  const maxResults = Math.min(Math.max(requested, 1), config.maxResultsCap);
  if (maxResults !== requested) {
    notes.push(`max_results clamped to ${maxResults} (requested ${requested}, cap ${config.maxResultsCap})`);
  }

  // --- dry-run triggers ---
  let dryRun = false;
  let dryRunReason: string | undefined;
  const flipToDryRun = (reason: string) => {
    dryRun = true;
    dryRunReason = reason;
    notes.push(`dry-run active: ${reason}`);
  };
  if (params.dryRun) flipToDryRun("dry-run requested via tool parameter");
  else if (config.dryRun) flipToDryRun("OUTREACH_DRY_RUN=1");
  else if (!config.msClientId) flipToDryRun("MS_CLIENT_ID not configured — writing local drafts");

  const template = deps.template ?? loadTemplate(config, params.templatePath);

  const finish = (outcomes: BusinessOutcome[]): PipelineReport => {
    const counts = {
      discovered: outcomes.length,
      enriched: outcomes.filter((o) => !o.stageFailures.some((f) => f.stage === "enrichment")).length,
      personalized: outcomes.filter((o) => !o.skipped && o.personalized).length,
      fallback: outcomes.filter((o) => !o.skipped && !o.personalized).length,
      drafted: outcomes.filter((o) => o.draftLocation !== undefined).length,
      skipped: outcomes.filter((o) => o.skipped).length,
    };
    const report: PipelineReport = {
      query,
      counts,
      outcomes,
      dryRun,
      dryRunReason,
      notes,
      durationMs: now() - startedAt,
    };
    // Nothing secret may leak into report or progress output.
    return redactDeep(report, config.secrets);
  };

  // --- discovery ---
  signal?.throwIfAborted();
  say(`Searching Google Places for "${query}" (up to ${maxResults} results)…`);
  const businesses = await deps.places.textSearch(query, maxResults, signal);
  if (businesses.length === 0) {
    notes.push(`No businesses found for query "${query}".`);
    say("No businesses found.");
    return finish([]);
  }
  say(`Discovered ${businesses.length} business(es).`);

  const items: WorkItem[] = businesses.map((business) => ({
    business,
    outcome: {
      business,
      stageFailures: [],
      personalized: false,
      skipped: false,
    },
  }));

  // Review snippets (details call) — non-fatal, only for kept businesses.
  for (const item of items) {
    if (item.business.placeId) {
      item.business.reviewSnippets = await deps.places.getReviews(item.business.placeId, signal);
    }
  }

  // --- enrichment (concurrency 3, non-fatal) ---
  signal?.throwIfAborted();
  say("Enriching businesses from their websites…");
  const enrichLimiter = deps.enrichLimiter ?? new RateLimiter(0, 3);
  await Promise.all(
    items.map((item) =>
      enrichLimiter.schedule(async () => {
        item.enrichment = await deps.scraper.enrich(item.business, signal);
        if (!item.enrichment.ok) {
          item.outcome.stageFailures.push({
            stage: "enrichment",
            message: `${item.enrichment.failureReason ?? "enrichment failed"} — proceeding with Places data only`,
          });
        }
      }),
    ),
  );

  // --- personalization (serial) ---
  signal?.throwIfAborted();
  say("Personalizing emails…");
  for (const item of items) {
    signal?.throwIfAborted();
    try {
      item.email = await deps.personalizer.personalize(
        item.business,
        item.enrichment ?? { ok: false, siteText: "" },
        template,
        signal,
      );
      item.outcome.personalized = item.email.personalized;
      item.outcome.fallbackReason = item.email.fallbackReason;
      if (!item.email.personalized && item.email.fallbackReason) {
        item.outcome.stageFailures.push({
          stage: "personalization",
          message: `fallback to raw template: ${item.email.fallbackReason}`,
        });
      }
    } catch (error) {
      if (signal?.aborted) throw error; // user abort must fail the run, not skip the item
      item.outcome.stageFailures.push({
        stage: "personalization",
        message: error instanceof Error ? error.message : String(error),
      });
      item.outcome.skipped = true;
      item.outcome.skipReason = "personalization failed";
    }
  }

  // --- Graph auth (once, only when not dry-run) ---
  signal?.throwIfAborted();
  if (!dryRun) {
    if (!deps.graph) {
      flipToDryRun("Graph client unavailable — writing local drafts");
    } else {
      say("Authenticating with Microsoft Graph (device code)…");
      const auth = await deps.graph.ensureAuth(signal, (userCode, verificationUri) => {
        const prompt = `To create Outlook drafts, open ${verificationUri} and enter code ${userCode}`;
        say(prompt);
        deps.onAuthPrompt?.(userCode, verificationUri);
      });
      if (!auth.ok) {
        flipToDryRun(`Graph auth failed/declined (${auth.reason ?? "unknown"}) — writing local drafts`);
      }
    }
  }

  // --- draft (serial) ---
  signal?.throwIfAborted();
  say(dryRun ? "Writing local draft files…" : "Creating Outlook drafts…");
  for (const item of items) {
    signal?.throwIfAborted();
    if (item.outcome.skipped || !item.email) continue;
    const mode: DraftMode = dryRun ? "dry-run" : "outlook";
    try {
      const record = await deps.draftWriter.write(item.business, item.email, item.enrichment, mode, signal);
      item.outcome.draftLocation = record.location;
    } catch (error) {
      if (signal?.aborted) throw error; // user abort must fail the run, not skip the item
      if (!dryRun && error instanceof HttpError && error.status === 401) {
        flipToDryRun("Graph returned 401 mid-run — remaining drafts written locally");
        try {
          const record = await deps.draftWriter.write(item.business, item.email, item.enrichment, "dry-run", signal);
          item.outcome.draftLocation = record.location;
          continue;
        } catch (retryError) {
          if (signal?.aborted) throw retryError;
          item.outcome.stageFailures.push({
            stage: "draft",
            message: retryError instanceof Error ? retryError.message : String(retryError),
          });
          item.outcome.skipped = true;
          item.outcome.skipReason = "draft creation failed";
          continue;
        }
      }
      item.outcome.stageFailures.push({
        stage: "draft",
        message: error instanceof Error ? error.message : String(error),
      });
      item.outcome.skipped = true;
      item.outcome.skipReason = "draft creation failed";
    }
  }

  say("Done.");
  return finish(items.map((item) => item.outcome));
}

/** Render a PipelineReport as the markdown the tool returns to the agent/user. */
export function formatReport(report: PipelineReport): string {
  const lines: string[] = [`## Outreach report — "${report.query}"`, ""];

  if (report.counts.discovered === 0) {
    lines.push(`No businesses found for query "${report.query}".`, "");
  } else {
    lines.push(
      "| Discovered | Enriched | Personalized | Fallback | Drafted | Skipped |",
      "|---:|---:|---:|---:|---:|---:|",
      `| ${report.counts.discovered} | ${report.counts.enriched} | ${report.counts.personalized} | ${report.counts.fallback} | ${report.counts.drafted} | ${report.counts.skipped} |`,
      "",
    );
  }

  lines.push(`Mode: ${report.dryRun ? `dry-run${report.dryRunReason ? ` (${report.dryRunReason})` : ""}` : "Outlook drafts"}`);
  lines.push(`Duration: ${Math.round(report.durationMs)} ms`, "");

  if (report.notes.length > 0) {
    lines.push("### Notes");
    for (const note of report.notes) lines.push(`- ${note}`);
    lines.push("");
  }

  if (report.outcomes.length > 0) {
    lines.push("### Businesses");
    for (const outcome of report.outcomes) {
      const b = outcome.business;
      lines.push(`- **${b.name}** — ${b.address || "(no address)"}`);
      if (outcome.draftLocation) lines.push(`  - draft: ${outcome.draftLocation}`);
      lines.push(
        `  - personalized: ${outcome.personalized ? "yes" : `no${outcome.fallbackReason ? ` (${outcome.fallbackReason})` : ""}`}`,
      );
      if (outcome.skipped) lines.push(`  - **skipped**: ${outcome.skipReason ?? "unknown reason"}`);
      for (const failure of outcome.stageFailures) {
        lines.push(`  - ${failure.stage}: ${failure.message}`);
      }
    }
    lines.push("");
  }

  lines.push(`**${REVIEW_NOTICE}**`);
  return lines.join("\n");
}
