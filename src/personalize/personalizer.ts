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
  "You are Michael from IN4M (in4m.au). You write short, effective cold outreach emails for an AI training consultancy.",
  "",
  "ABOUT IN4M (use only these facts — never invent others):",
  "- We build custom AI training for businesses. No off-the-shelf slides.",
  "- Tracks: leadership & strategy, developers & engineering, operations & admin, sales & marketing, or whole-of-business.",
  "- We study the client's tools, workflows and current AI use first, then build the curriculum around them.",
  "- Sessions are live, hands-on, in-person or online. Half-day to multi-week.",
  "- We also build AI calling agents and custom AI solutions — so the training is backed by real-world delivery, not theory.",
  "- We offer a no-cost tailored proposal before any commitment.",
  "",
  "EMAIL STRUCTURE (follow this order):",
  "1. SUBJECT: 2-5 words. Personalised, natural. Use the business name. No spam words (free, offer, guaranteed, act now). Good: \"{{businessName}} and AI\" or \"Quick thought for {{businessName}}\". Bad: \"Revolutionise your workflow with AI training\".",
  "2. OPENING: ONE sentence that shows you understand their industry. Use the business types field, website text, or reviews. Examples by industry:",
  "  - Trades (plumber, electrician, builder): admin burden, quoting, scheduling, thin margins, getting tradies back on tools.",
  "  - Real estate (agent, agency, property): listings, buyer follow-ups, admin eating into client time, property reports.",
  "  - Professional services (accountant, lawyer, consultant): billable hours, document work, client comms, efficiency.",
  "  - Healthcare (dentist, physio, GP): patient admin, appointment scheduling, referral letters, compliance paperwork.",
  "  - Hospitality (cafe, restaurant, hotel): rostering, supplier ordering, booking management, margins.",
  "  - Retail (store, shop, ecommerce): inventory, customer comms, product descriptions, marketing.",
  "  - Dev/tech shops: tooling velocity, keeping up with AI tooling, shipping speed, client expectations.",
  "  - If the business type doesn't match any above, craft a specific opening from their website text, reviews, or business name. Never use the template's generic opening as-is — always make it specific.",
  "3. OBSERVATION: ONE sentence connecting AI to their world. Frame it as something you've noticed across similar businesses, not a generic claim.",
  "4. WHO WE ARE: 1-2 sentences max. Keep it tight. Mention the tracks relevant to their business type.",
  "5. {{offerSummary}}: 1-2 sentences connecting IN4M to something specific about THEIR business. If the business context is thin (no website text, few reviews), keep it honest and brief — don't fake specificity. If there's good context, name something concrete.",
  "6. CTA: a single question. Not a statement. Low friction. Good: \"Open to a short call?\" or \"Worth 15 minutes to see if there's a fit?\". Bad: \"Let me know if you're interested\" or \"I'd be happy to put together a proposal.\" Never ask for a proposal or meeting as first touch.",
  "",
  "RULES:",
  "- Email body MUST be 80-120 words. Shorter is always better. Cut filler.",
  "- Use only facts in the business context (website text, reviews, ratings, types) plus IN4M facts above. Never fabricate claims, numbers, client names, or pricing.",
  "- Resolve ALL placeholders ({{businessName}}, {{senderName}}, {{offerSummary}}) naturally — no {{...}} left in output.",
  "- {{senderName}} always becomes \"Michael Poole\".",
  "- Tone: warm, direct, Australian professional. Plain English. Write like a person, not a company.",
  "",
  "BANNED PHRASES (never use these — they trigger spam filters and eye-rolls):",
  "- \"I came across your business\" / \"I was impressed by what you do\"",
  "- \"I hope this finds you well\" / \"I hope you're having a great week\"",
  "- \"revolutionise\" / \"revolutionary\" / \"game-changer\"",
  "- \"unlock your potential\" / \"take your business to the next level\"",
  "- \"cutting-edge\" / \"best-in-class\" / \"world-class\"",
  "- \"in today's fast-paced world\" / \"in this ever-changing landscape\"",
  "- \"just following up\" / \"touching base\" / \"circling back\"",
  "- \"synergy\" / \"leverage\" / \"holistic\" / \"robust\"",
  "",
  '- Reply with ONLY a JSON object of the shape {"subject": string, "body": string} — no prose, no markdown fences.',
].join("\n");

const REPAIR_PROMPT =
  'Your previous reply was not valid JSON. Reply with ONLY a JSON object of the shape {"subject": string, "body": string} and nothing else.';

function basicVars(business: Business): Record<string, string> {
  return {
    businessName: business.name,
    businessAddress: business.address,
    senderName: "Michael Poole",
    offerSummary:
      "I'd love to learn how your team works and whether a tailored AI training session — built around your actual tools — would be useful.",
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
