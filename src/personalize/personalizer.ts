import type { Business, Enrichment, PersonalizedEmail } from "../types.ts";
import type { ChatMessage, DeepSeekClient } from "../clients/deepseek.ts";
import { HttpError } from "../util/http.ts";
import { renderTemplate, type Template } from "./template.ts";

/**
 * DeepSeek-backed personalization with a raw-template fallback that
 * guarantees a draft always exists.
 */

export interface PersonalizerDeps {
  deepseek?: DeepSeekClient;
  /** Custom system prompt for DeepSeek. Falls back to built-in default. */
  systemPrompt?: string;
  onWarn?: (message: string) => void;
}

export interface Personalizer {
  personalize(
    business: Business,
    enrichment: Enrichment,
    template: Template,
    signal?: AbortSignal,
  ): Promise<PersonalizedEmail>;
}

const SITE_TEXT_MAX_CHARS = 4_000;

const SYSTEM_PROMPT = [
  "You rewrite outreach email templates so they are tailored to a specific business.",
  "Rules:",
  "- Keep the sender's core offer, tone, and approximate length (within about 20%).",
  "- Use only facts provided in the business context (website text, reviews, ratings); never fabricate claims, numbers, or pricing.",
  "- Resolve template placeholders naturally; do not leave {{...}} markers in your output.",
  '- Reply with ONLY a JSON object of the shape {"subject": string, "body": string} — no prose, no markdown fences.',
].join("\n");

const REPAIR_PROMPT =
  'Your previous reply was not valid JSON. Reply with ONLY a JSON object of the shape {"subject": string, "body": string} and nothing else.';

function basicVars(business: Business): Record<string, string> {
  return {
    businessName: business.name,
    businessAddress: business.address,
  };
}

export function buildMessages(
  business: Business,
  enrichment: Enrichment,
  template: Template,
  systemPrompt: string,
): ChatMessage[] {
  const context = {
    name: business.name,
    address: business.address,
    types: business.types,
    rating: business.rating,
    userRatingCount: business.userRatingCount,
    reviewSnippets: business.reviewSnippets,
    websiteTitle: enrichment.title,
    websiteDescription: enrichment.metaDescription,
    websiteText: enrichment.ok ? enrichment.siteText.slice(0, SITE_TEXT_MAX_CHARS) : "",
  };
  const user = [
    "Email template subject:",
    template.subject,
    "",
    "Email template body:",
    template.body,
    "",
    "Business context (JSON):",
    JSON.stringify(context, null, 2),
  ].join("\n");
  return [
    { role: "system", content: systemPrompt },
    { role: "user", content: user },
  ];
}

export function tryParseEmailJson(text: string): { subject: string; body: string } | undefined {
  let candidate = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(candidate);
  if (fenced) candidate = fenced[1].trim();
  if (!candidate.startsWith("{")) {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start === -1 || end === -1 || end <= start) return undefined;
    candidate = candidate.slice(start, end + 1);
  }
  try {
    const parsed = JSON.parse(candidate) as { subject?: unknown; body?: unknown };
    if (
      typeof parsed.subject === "string" &&
      parsed.subject.length > 0 &&
      typeof parsed.body === "string" &&
      parsed.body.length > 0
    ) {
      return { subject: parsed.subject, body: parsed.body };
    }
  } catch {
    // fall through
  }
  return undefined;
}

function resolveSystemPrompt(deps: PersonalizerDeps): string {
  return deps.systemPrompt ?? SYSTEM_PROMPT;
}

export function createPersonalizer(deps: PersonalizerDeps = {}): Personalizer {
  let disabled = !deps.deepseek;
  let disabledReason = deps.deepseek
    ? undefined
    : "personalization disabled (DEEPSEEK_API_KEY not set)";
  let warnedInvalidKey = false;

  async function personalize(
    business: Business,
    enrichment: Enrichment,
    template: Template,
    signal?: AbortSignal,
  ): Promise<PersonalizedEmail> {
    const fallback = (reason: string): PersonalizedEmail => {
      const rendered = renderTemplate(template, basicVars(business));
      return {
        subject: rendered.subject,
        bodyText: rendered.body,
        personalized: false,
        fallbackReason: reason,
        unresolvedPlaceholders: rendered.unresolved,
      };
    };

    if (disabled || !deps.deepseek) {
      return fallback(disabledReason ?? "personalization disabled");
    }

    const systemPrompt = resolveSystemPrompt(deps);
    const messages = buildMessages(business, enrichment, template, systemPrompt);
    try {
      const first = await deps.deepseek.chat(messages, signal);
      const parsed = tryParseEmailJson(first);
      if (parsed) {
        return { subject: parsed.subject, bodyText: parsed.body, personalized: true };
      }
      // One repair reattempt for malformed JSON, then fall back.
      const repair = await deps.deepseek.chat(
        [
          ...messages,
          { role: "assistant", content: first },
          { role: "user", content: REPAIR_PROMPT },
        ],
        signal,
      );
      const reparsed = tryParseEmailJson(repair);
      if (reparsed) {
        return { subject: reparsed.subject, bodyText: reparsed.body, personalized: true };
      }
      return fallback("invalid response (model did not return valid JSON)");
    } catch (error) {
      if (signal?.aborted) throw error; // user abort must not degrade into a fallback "success"
      if (error instanceof HttpError && error.status === 401) {
        disabled = true;
        disabledReason =
          "invalid DeepSeek API key (HTTP 401) — personalization disabled for the rest of this run";
        if (!warnedInvalidKey) {
          warnedInvalidKey = true;
          deps.onWarn?.(disabledReason);
        }
        return fallback(disabledReason);
      }
      return fallback(`api error (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  return { personalize };
}
