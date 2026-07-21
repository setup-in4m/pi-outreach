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

/** Default email template — bundled in code so it works regardless of pi's compilation layout. */
export const DEFAULT_TEMPLATE = [
  "Subject: {{businessName}} × AI",
  "",
  "Hi {{businessName}} team,",
  "",
  "With AI changing how every industry works, most businesses I speak to are",
  "fielding questions from their team but aren't sure where to start — what's",
  "useful, what's hype, what's worth the money.",
  "",
  "I run IN4M. We build tailored AI training: we learn your tools and",
  "workflows first, then teach your team what actually matters. Leadership",
  "through to devs, half-day to multi-week, in-person or online.",
  "",
  "{{offerSummary}}",
  "",
  "Open to a short call to see if there's a fit?",
  "",
  "{{senderName}}",
  "IN4M · in4m.au",
].join("\n");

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
