# Implementation Plan — `pi-outreach`

## Goal
Build a self-contained, shareable pi extension (npm package, TypeScript) that takes a search query, discovers businesses via Google Places API, enriches from their websites, personalizes an email template via DeepSeek, and creates Outlook drafts via Microsoft Graph (device-code auth) — never sending, with dry-run `.eml`/`.md` output when Graph is unconfigured.

## Verified pi Extension Conventions (from installed examples on this machine)
Evidence inspected: `C:/Users/micha/.pi/agent/extensions/visual-ui-examiner.ts`, `C:/Users/micha/.pi/agent/npm/node_modules/pi-caveman/package.json`, `C:/Users/micha/.pi/agent/npm/node_modules/pi-subagents/package.json` + `index.ts`.

- Extension entry = TS file with `export default function (pi: ExtensionAPI)` (`ExtensionAPI` imported as type from `@earendil-works/pi-coding-agent`).
- Registration surface: `pi.registerTool({ name, label, description, promptSnippet?, promptGuidelines?, parameters: Type.Object(...), async execute(toolCallId, params, signal, onUpdate, ctx) })` and `pi.registerCommand("name", { description, handler: async (args, ctx) => ... })`. Commands typically call `pi.sendUserMessage(...)` to steer the agent into invoking the tool; `ctx.ui.notify(...)` for user-facing messages.
- Tool params schema via `typebox` (`import { Type } from "typebox"`).
- Shareable packaging: npm package with manifest field `"pi": { "extensions": ["./index.ts"] }`, keywords `pi-package`/`pi-extension`, `peerDependencies` on `@earendil-works/pi-coding-agent` and `typebox` (marked optional in `peerDependenciesMeta`), raw `.ts` files shipped via `files` (pi loads TS directly — no emit needed for runtime). Multi-file layout works (`pi-subagents` ships `index.ts` re-exporting `./src/extension/index.ts`).
- Test convention: `node --experimental-strip-types --test test/unit/*.test.ts` (used by `pi-subagents`). Choose node:test over vitest — zero extra dependency, matches ecosystem.
- Install for recipients: `pi install npm:pi-outreach` (or `git:github.com/...`) — matches `packages` array in `~/.pi/agent/settings.json`.

## Architecture Decisions (fixed up front so tasks are unambiguous)
1. **Places API version**: use Places API (New) v1 — `POST https://places.googleapis.com/v1/places:searchText` with `X-Goog-Api-Key` + `X-Goog-FieldMask: nextPageToken,places.id,places.displayName,places.formattedAddress,places.websiteUri,places.types,places.rating,places.userRatingCount` (**`nextPageToken` MUST be in the field mask** — Places API (New) only returns masked fields, pagination is dead without it; live API can return fewer than `pageSize` results with a token). Reviews summary via `GET https://places.googleapis.com/v1/places/{placeId}` with field mask incl. `reviews` only for kept businesses (saves quota). Legacy Text Search is deprecated for new API keys — do not use it.
2. **Web search supplement**: pluggable provider interface `SearchProvider { search(q): Promise<SearchResult[]> }` with `brave` (`https://api.search.brave.com/res/v1/web/search`, header `X-Subscription-Token`), `tavily` (`POST https://api.tavily.com/search`, key in body), and `none` implementations. Used only to find a website URL when Places returns no `websiteUri`. Fully bundled; no dependency on pi-web-search.
3. **Graph auth**: raw HTTP device-code flow (no MSAL dependency). `POST https://login.microsoftonline.com/{tenant}/oauth2/v2.0/devicecode` with `client_id`, `scope=Mail.ReadWrite offline_access` → show `user_code` + `verification_uri` via `onUpdate`/`ctx.ui.notify` → poll `/oauth2/v2.0/token` (`grant_type=urn:ietf:params:oauth:grant-type:device_code`) honoring `interval` and `authorization_pending`/`slow_down`. Cache tokens (access + refresh, expiry) at `~/.pi/agent/extensions/pi-outreach/tokens.json` (mode 0600); refresh silently when expired. Draft creation = `POST https://graph.microsoft.com/v1.0/me/messages` (lands in Drafts). **Never call `/sendMail` or `/messages/{id}/send` — this endpoint must not exist anywhere in the codebase (grep-testable).**
4. **DeepSeek**: OpenAI-compatible `POST https://api.deepseek.com/chat/completions`, model `deepseek-chat` (configurable), temperature ~0.7, JSON body with system prompt (rewrite rules: keep sender voice, no fabricated claims, keep placeholders resolved, output subject + body as JSON). On any failure after retries → fallback: raw template with simple `{{placeholder}}` substitution, flagged `personalized: false` in report.
5. **Runtime deps**: zero runtime npm dependencies. Global `fetch` (Node ≥ 18), hand-rolled HTML-to-text (strip `script`/`style`/`noscript`, tags → whitespace, entity decode for common entities, collapse whitespace, cap 8 KB text). Keeps the package trivially shareable.
6. **Dependency injection**: every client factory accepts `{ fetchFn?: typeof fetch, now?: () => number, sleep?: (ms) => Promise<void> }` so unit tests mock at the seam without network or fake timers hacks.
7. **Dry-run triggers** (any one): `dryRun: true` tool param; `OUTREACH_DRY_RUN=1`; `MS_CLIENT_ID` missing; device-code auth fails/declined/timed out (auth failure downgrades to dry-run with a warning rather than aborting the run).

## Tasks

1. **M1 — Scaffold package** *(commit: `chore: scaffold pi-outreach package`)*
   - Files: `package.json`, `tsconfig.json`, `index.ts`, `.gitignore`, `README.md` (stub), `templates/outreach-template.md`
   - Changes:
     - `package.json`: `name: "pi-outreach"`, `type: "module"`, `keywords: ["pi-package","pi-extension","outreach"]`, `"pi": { "extensions": ["./index.ts"] }`, `files: ["index.ts","src/**/*.ts","templates/**","README.md"]`, `peerDependencies`: `@earendil-works/pi-coding-agent: "*"`, `typebox: "*"` (both optional via `peerDependenciesMeta`), `devDependencies`: `typescript`, `@earendil-works/pi-coding-agent`, `typebox`, `@types/node`. Scripts: `"build": "tsc -p tsconfig.json"`, `"test": "node --experimental-strip-types --test test/unit/*.test.ts"`, `"check": "npm run build && npm run test"`.
     - `tsconfig.json`: `strict: true`, `noEmit: true` (build = typecheck; pi loads raw TS), `module: "nodenext"`, `moduleResolution: "nodenext"`, `target: "es2022"`, `allowImportingTsExtensions: true`, `lib: ["es2022"]`, `types: ["node"]`.
     - `index.ts`: `export { default } from "./src/extension.ts";` (extension.ts stub exporting empty default fn for now).
     - `templates/outreach-template.md`: default template with front-matter-style `Subject:` first line and `{{businessName}}`, `{{senderName}}`, `{{offerSummary}}` placeholders + guidance comment.
     - `.gitignore`: `node_modules/`, `outreach-drafts/`, `*.tsbuildinfo`, `.pi-subagents/`.
   - Acceptance: `npm install && npm run build` passes; `git log` shows M1 commit.

2. **M2 — Types, config, HTTP utils** *(commit: `feat: config, types, http retry/rate-limit utils`)*
   - Files: `src/types.ts`, `src/config.ts`, `src/util/http.ts`, `src/util/rate-limiter.ts`, `src/util/errors.ts`, `src/util/redact.ts`
   - Changes:
     - `src/types.ts`: `Business` (placeId, name, address, websiteUri?, types[], rating?, userRatingCount?, reviewSnippets[]), `Enrichment` (siteText, fetchedUrl, ok), `PersonalizedEmail` (subject, bodyText, bodyHtml?, personalized: boolean), `StageName = "discovery" | "enrichment" | "personalization" | "draft"`, `BusinessOutcome` (business, stageFailures: {stage, message}[], draftLocation?: "outlook" | filePath, skipped: boolean), `PipelineReport` (query, counts per stage, outcomes[], dryRun, durationMs).
     - `src/config.ts`: `loadConfig(env = process.env)` returning typed config; validation rules: `GOOGLE_PLACES_API_KEY` required (throw `ConfigError` with actionable message naming the env var), `DEEPSEEK_API_KEY` optional (warn → template fallback mode), `OUTREACH_SEARCH_PROVIDER` ∈ `brave|tavily|none` (default `none`; if `brave`/`tavily` chosen but `BRAVE_API_KEY`/`TAVILY_API_KEY` missing → downgrade to `none` with warning), `MS_CLIENT_ID` optional, `MS_TENANT_ID` default `"consumers"`, `OUTREACH_DRY_RUN`, `OUTREACH_OUTPUT_DIR` default `./outreach-drafts`, `OUTREACH_TEMPLATE` optional path, `OUTREACH_MAX_RESULTS_CAP` default 20, `DEEPSEEK_MODEL` default `deepseek-chat`, `DEEPSEEK_BASE_URL` default `https://api.deepseek.com`.
     - `src/util/http.ts`: `httpJson(opts)` wrapper — per-request timeout via `AbortSignal.timeout` (default 15 s), retry ≤ 2 with exponential backoff + jitter (base 500 ms) on 429/5xx/network errors, honor `Retry-After` header, no retry on 4xx (except 429), threads through external `AbortSignal` (tool `signal`) so Esc cancels.
     - `src/util/rate-limiter.ts`: minimal token-bucket/serial-queue `RateLimiter(minIntervalMs, concurrency)`; instances: Places 150 ms/1, search provider 1100 ms/1 (Brave free = 1 rps), DeepSeek serial, scraper concurrency 3, Graph serial.
     - `src/util/errors.ts`: `ConfigError`, `StageError` (carries `stage: StageName` + cause).
     - `src/util/redact.ts`: `redact(text, secrets[])` masks any configured key values before logging/report output.
   - Acceptance: unit tests (M8) cover config validation matrix and retry/backoff behavior; `npm run build` passes.

3. **M3 — Places client + pluggable search client** *(commit: `feat: places v1 client and pluggable search provider`)*
   - Files: `src/clients/places.ts`, `src/clients/search.ts`
   - Changes:
     - `places.ts`: `createPlacesClient(config, deps)` with `textSearch(query, maxResults): Promise<Business[]>` (POST `places:searchText`, field mask per Architecture §1 including `nextPageToken`, `pageSize` ≤ maxResults, follow `nextPageToken` only until maxResults reached) and `getReviews(placeId): Promise<string[]>` (details call, top 3 review texts trimmed to 200 chars each; failure → empty array, non-fatal). Map API errors: 403/400 → `StageError("discovery", "Places API key invalid or API not enabled")`; empty `places` array → return `[]` (not an error).
     - `search.ts`: `createSearchClient(config, deps)` → provider per config; `findWebsite(businessName, address): Promise<string | undefined>` returns first organic result URL not matching a blocklist (facebook.com, yelp.com, yellowpages, instagram, linkedin, google.com maps/share). Provider `none` → always `undefined`. Provider failure → log warn, return `undefined` (never fails the business).
   - Acceptance: unit tests with mocked `fetchFn` — result mapping, pagination stop at cap, zero-results, 403 error message, website blocklist; assert request `X-Goog-FieldMask` header includes `nextPageToken` when paginating.

4. **M4 — Scraper + HTML-to-text** *(commit: `feat: website enrichment scraper`)*
   - Files: `src/enrich/scraper.ts`, `src/enrich/html-to-text.ts`
   - Changes:
     - `html-to-text.ts`: pure function; strip `<script>/<style>/<noscript>/<svg>` blocks and comments, `<title>` and meta-description extracted separately, tags → space, decode common entities (`&amp; &lt; &gt; &quot; &#39; &nbsp;`), collapse whitespace, cap 8 000 chars.
     - `scraper.ts`: `enrich(business, deps): Promise<Enrichment>` — normalize URL (add `https://` if scheme missing), GET homepage with 10 s timeout, UA `pi-outreach/1.0 (+outreach draft assistant)`, follow ≤ 3 redirects, reject non-HTML content types, cap download at 500 KB (stream + abort). If homepage text < 300 chars, try one secondary page whose href matches `/about|services|what-we-do/i` from homepage links (max 1 extra fetch). Missing `websiteUri` and search-client lookup also empty → `Enrichment{ ok: false }`. Any fetch error → `ok: false` (pipeline decides: enrichment failure is non-fatal, personalization proceeds with Places data only).
   - Acceptance: unit tests — entity decode, script stripping, size cap, unreachable host → `ok:false`, non-HTML rejected.

5. **M5 — Template engine + DeepSeek personalizer** *(commit: `feat: template engine and deepseek personalization with fallback`)*
   - Files: `src/personalize/template.ts`, `src/personalize/personalizer.ts`, `src/clients/deepseek.ts`
   - Changes:
     - `template.ts`: `loadTemplate(config): Template` — resolution order: explicit tool param path → `OUTREACH_TEMPLATE` env → `./outreach-template.md` in CWD → bundled `templates/outreach-template.md` (resolved via `import.meta.url`). Parse first `Subject:` line as subject template, rest = body. `render(template, vars)` = `{{key}}` substitution; unresolved placeholders left visible (so raw-fallback drafts show what's missing) and flagged in the report.
     - `deepseek.ts`: `createDeepSeekClient(config, deps)` with `chat(messages, signal): Promise<string>`; retries per http util; distinguish `401` (bad key → disable personalization for remaining businesses this run, warn once) from transient errors (retry then per-business fallback).
     - `personalizer.ts`: `personalize(business, enrichment, template, deps): Promise<PersonalizedEmail>` — builds prompt: system = rewrite rules (tailor to the business using site text + reviews; keep sender's core offer, tone, length ±20 %; no fabricated facts, no pricing invention; return strict JSON `{subject, body}`), user = template + business context (name, address, types, rating, review snippets, site text ≤ 4 000 chars). Parse JSON response (tolerate code fences); malformed JSON → one repair reattempt → fallback. Fallback path = `render(template, basicVars)` with `personalized: false`. No DeepSeek key at all → skip API, straight to fallback for every business (run still succeeds).
   - Acceptance: unit tests — template resolution order, substitution, fenced-JSON parsing, fallback on API error/malformed JSON, 401 disables further calls.

6. **M6 — Graph client + draft output (Outlook and dry-run)** *(commit: `feat: graph device-code auth, outlook drafts, dry-run eml/md output`)*
   - Files: `src/clients/graph.ts`, `src/output/drafts.ts`, `src/output/eml.ts`
   - Changes:
     - `graph.ts`: `createGraphClient(config, deps)` — `ensureAuth(signal, onUserPrompt)` implementing device-code flow per Architecture §3 (`onUserPrompt(userCode, verificationUri)` callback lets pipeline surface it via `onUpdate` + `ctx.ui.notify`; overall auth wait cap 5 min); token cache read/write/refresh at `~/.pi/agent/extensions/pi-outreach/tokens.json` (0600, dir created recursively); `createDraft(email, signal)` → `POST /v1.0/me/messages` body `{subject, body: {contentType:"Text", content}, toRecipients: []}` (recipient intentionally empty unless a public email was found — see Risks), returns `webLink`/`id`. Zero send capability: no send endpoint string anywhere.
     - `eml.ts`: serialize `PersonalizedEmail` → RFC 5322-ish `.eml` (Subject/Date/X-Pi-Outreach headers + text body, CRLF, UTF-8) sufficient for double-click open in Outlook.
     - `drafts.ts`: `createDraftWriter(config, graphClient?)` — `outlook` mode delegates to graph; `dry-run` mode writes `OUTREACH_OUTPUT_DIR/<run-timestamp>/<slugified-business-name>.eml` + `.md` (md = human-readable: business facts, personalization status, subject, body). Returns draft location for report.
   - Acceptance: unit tests — device-code polling states (`authorization_pending` → success; `authorization_declined` → auth failure), token refresh on expiry, eml formatting, dry-run file naming/slugging, graph 401 mid-run → remaining businesses downgraded to dry-run.

7. **M7 — Pipeline orchestrator + extension registration** *(commit: `feat: pipeline orchestrator and pi extension surface`)*
   - Files: `src/pipeline.ts`, `src/extension.ts` (replace stub), update `index.ts` if needed
   - Changes:
     - `pipeline.ts`: `runOutreach(params, config, deps, signal, onProgress): Promise<PipelineReport>` — stages: validate input (trimmed query non-empty, ≤ 200 chars; `maxResults` clamp 1..`OUTREACH_MAX_RESULTS_CAP`, default 5) → discovery → per-business: enrich (rate-limited, concurrency 3) → personalize (serial) → draft (serial). Per-business failure at discovery-details/personalize-hard/draft stage → record `StageError`, mark skipped, continue; enrichment failure non-fatal (proceed with Places-only context). Auth for Graph happens once before draft stage, only if not dry-run; on auth failure → flip run to dry-run, note in report. `onProgress` callback emits stage messages for `onUpdate`. Final `PipelineReport` includes summary table data: `discovered / enriched / personalized (n fallback) / drafted / skipped` + per-skip reasons; all output passed through `redact`.
     - `extension.ts`: `export default function (pi: ExtensionAPI)`:
       - `pi.registerTool({ name: "outreach_draft", label: "Outreach Draft", description: ..., parameters: Type.Object({ query: Type.String({minLength:1}), max_results: Type.Optional(Type.Number({minimum:1, maximum:20, default:5})), dry_run: Type.Optional(Type.Boolean()), template_path: Type.Optional(Type.String()) }), async execute(id, params, signal, onUpdate, ctx) })` — execute: `loadConfig()` (ConfigError → tool error with fix instructions), run pipeline, stream progress via `onUpdate`, return markdown report (summary table + per-business status + draft locations + explicit "Drafts created for human review — nothing was sent."). `promptGuidelines`: never claim emails were sent; always show the report; suggest reviewing drafts in Outlook/output dir.
       - `pi.registerCommand("outreach", { description: "Draft outreach emails for businesses matching a query", handler })` — handler validates args non-empty (`ctx.ui.notify("Usage: /outreach <search query>")` otherwise) then `pi.sendUserMessage("Run outreach_draft with query=\"...\" ...")` (pattern from visual-ui-examiner).
   - Acceptance: manual smoke — extension loads via `pi -e ./index.ts` without errors; `/outreach` shows usage on empty args; unit tests for validation/clamping and skip-and-continue behavior with all clients mocked.

8. **M8 — Test suite, QA doc, README** *(commit: `test: unit suite, QA doc, README`)*
   - Files: `test/unit/config.test.ts`, `test/unit/http.test.ts`, `test/unit/places.test.ts`, `test/unit/search.test.ts`, `test/unit/html-to-text.test.ts`, `test/unit/scraper.test.ts`, `test/unit/template.test.ts`, `test/unit/personalizer.test.ts`, `test/unit/graph.test.ts`, `test/unit/eml.test.ts`, `test/unit/drafts.test.ts`, `test/unit/pipeline.test.ts`, `test/helpers/mock-fetch.ts`, `QA.md`, `README.md` (full)
   - Changes: node:test + `node:assert/strict`; `mock-fetch.ts` = scripted fetch returning queued responses per URL pattern + call recorder. Pipeline test = full happy path with every client mocked, asserting report counts and that no unexpected URLs were fetched. README: install (`pi install npm:pi-outreach` / `git:`), env var table, template customization, dry-run explanation, "never sends" guarantee, quota notes. `QA.md` = QA section below verbatim.
   - Acceptance: `npm test` green; `npm run build` green; every QA case ID maps to either an automated test or a documented manual step.

## Files to Modify
- None pre-existing — repo is empty (only `.git/`, `.pi-subagents/`). All files are new.

## New Files
- `package.json` — pi package manifest (`pi.extensions`), scripts, peer deps
- `tsconfig.json` — strict, noEmit typecheck config
- `index.ts` — re-export of `src/extension.ts` (pi entry)
- `src/extension.ts` — tool + command registration
- `src/pipeline.ts` — stage orchestrator, skip/report logic
- `src/config.ts` — env var loading/validation
- `src/types.ts` — shared domain types
- `src/clients/places.ts` — Google Places v1 Text Search + details
- `src/clients/search.ts` — pluggable Brave/Tavily/none search provider
- `src/clients/deepseek.ts` — OpenAI-compatible chat client
- `src/clients/graph.ts` — device-code auth + Outlook draft creation
- `src/enrich/scraper.ts` — website fetch/enrichment
- `src/enrich/html-to-text.ts` — dependency-free HTML→text
- `src/personalize/template.ts` — template load/resolve/render
- `src/personalize/personalizer.ts` — DeepSeek rewrite + raw-template fallback
- `src/output/drafts.ts` — outlook vs dry-run draft writer
- `src/output/eml.ts` — .eml serializer
- `src/util/http.ts`, `src/util/rate-limiter.ts`, `src/util/errors.ts`, `src/util/redact.ts` — infra utils
- `templates/outreach-template.md` — bundled default template
- `test/unit/*.test.ts` (12 files), `test/helpers/mock-fetch.ts` — test suite
- `QA.md`, `README.md`, `.gitignore`

## Config / Env Vars (single source: `src/config.ts`)
| Var | Required | Default / behavior when missing |
|---|---|---|
| `GOOGLE_PLACES_API_KEY` | yes | ConfigError; tool fails fast with setup instructions |
| `DEEPSEEK_API_KEY` | no | personalization disabled → raw template fallback, warn |
| `OUTREACH_SEARCH_PROVIDER` | no | `none`; `brave`\|`tavily` require matching key else downgrade to `none` |
| `BRAVE_API_KEY` / `TAVILY_API_KEY` | no | see above |
| `MS_CLIENT_ID` | no | dry-run mode |
| `MS_TENANT_ID` | no | `consumers` |
| `OUTREACH_DRY_RUN` | no | `0`; `1` forces dry-run |
| `OUTREACH_OUTPUT_DIR` | no | `./outreach-drafts` |
| `OUTREACH_TEMPLATE` | no | resolution chain → bundled default |
| `OUTREACH_MAX_RESULTS_CAP` | no | `20` |
| `DEEPSEEK_MODEL` / `DEEPSEEK_BASE_URL` | no | `deepseek-chat` / `https://api.deepseek.com` |

## Dependencies (task ordering)
- M1 → everything.
- M2 → M3, M4, M5, M6 (all clients use http/rate-limit/errors/config).
- M3, M4, M5, M6 independent of each other (parallelizable).
- M7 needs M2–M6.
- M8 needs M7 (pipeline test) but per-module tests can be written alongside M3–M6; commit as final milestone.
- Git cadence: one commit per milestone M1–M8, messages as listed; work stays on `main` (branch already initialized; no remote assumed).

## Risks
1. **Places API (New) enablement** — keys must have "Places API (New)" enabled, not legacy; 403 with confusing message is the top support issue. Mitigate: explicit error mapping + README note. Validate manually once with a real key (QA-13).
2. **Recipient email addresses** — Places API does not return email addresses. Drafts are created with empty `toRecipients` (user fills in during review) unless a `mailto:` link is found during scraping (nice-to-have: extract it in scraper and prefill). **Ambiguity flagged**: requirements never say where recipient addresses come from — plan defaults to empty-recipient drafts; confirm with owner if scraped `mailto:` prefill is wanted (it's included as best-effort in M4/M6, trivially removable).
3. **Device-code UX inside a tool call** — user must open a browser mid-run; 5-min cap and clear `onUpdate` messaging required; auth failure must downgrade to dry-run, not abort (tested QA-08).
4. **Graph app registration** — recipient of the extension must create an Entra app registration (public client, device-code enabled, `Mail.ReadWrite` delegated). README must document step-by-step; cannot be automated.
5. **Node version** — `--experimental-strip-types` needs Node ≥ 22.6 for tests; pi's own loader handles runtime TS. Document Node ≥ 22 for dev; runtime via pi unaffected.
6. **Scraping etiquette/legal** — only the business's own site, ≤ 2 pages, honest UA, 500 KB cap; robots.txt not honored (single-page fetch, low volume) — accepted risk, documented in README.
7. **DeepSeek JSON discipline** — model may wrap JSON in fences or add prose; parser tolerates fences + one repair retry; fallback guarantees a draft always exists.
8. **Quota burn** — Places details + Brave calls per business; rate limiter + maxResults cap 20 bound worst case; document approximate per-run quota cost in README.
9. **Secrets in output** — report/logs pass through `redact`; test asserts no key value appears in report text (QA-14 / pipeline test assertion).
10. **`pi` API surface drift** — `ExtensionAPI` typings come from peer dep version at recipient's install; keep surface minimal (`registerTool`, `registerCommand`, `sendUserMessage`, `ctx.ui.notify`) — all confirmed stable in installed examples.

---

# QA Test Document — `pi-outreach` (QA.md content)

Legend: **Auto** = covered by `npm test`; **Manual** = run against real services or interactive pi session.
Global preconditions unless stated: repo installed (`npm install`), Node ≥ 22, tests use mocked `fetchFn` (no network).

### QA-01 — Happy path, mocked APIs, Outlook mode (Auto)
- **Preconditions**: mock fetch scripted: Places returns 3 businesses (all with `websiteUri`), websites return HTML, DeepSeek returns valid JSON, Graph token cache pre-seeded valid, Graph draft POST returns 201.
- **Steps**: run `runOutreach({ query: "plumbers in Brisbane Australia", maxResults: 3 })` with full config.
- **Expected**: report: discovered 3, enriched 3, personalized 3 (0 fallback), drafted 3, skipped 0; three `POST /me/messages` calls recorded; zero calls to any URL containing `send`; report states drafts require human review.

### QA-02 — Missing GOOGLE_PLACES_API_KEY (Auto)
- **Preconditions**: env without `GOOGLE_PLACES_API_KEY`.
- **Steps**: call `loadConfig()`; call tool execute path.
- **Expected**: `ConfigError` naming `GOOGLE_PLACES_API_KEY` with setup hint; no fetch calls made; tool returns error result (not a crash).

### QA-03 — Missing DEEPSEEK_API_KEY → template fallback (Auto)
- **Preconditions**: config without DeepSeek key; Places/scraper mocks healthy; dry-run mode.
- **Steps**: run pipeline for 2 businesses.
- **Expected**: 2 drafts written; report shows `personalized 0 (2 fallback)`; draft bodies equal rendered raw template with `{{businessName}}` substituted; zero requests to DeepSeek base URL.

### QA-04 — Places zero results (Auto)
- **Preconditions**: Places mock returns `{ "places": [] }` (or empty body `{}`).
- **Steps**: run pipeline with query "asdfqwerty in Nowhere".
- **Expected**: run completes successfully; report: discovered 0, drafted 0, message "No businesses found for query"; no enrichment/personalization/draft calls; exit is clean (no thrown error).

### QA-05 — Website unreachable → business still drafted (Auto)
- **Preconditions**: 2 businesses; business A website mock → ECONNREFUSED, business B healthy; DeepSeek healthy; dry-run.
- **Steps**: run pipeline.
- **Expected**: both drafted; report marks A `enrichment: failed (site unreachable)`; A's personalization prompt context contains Places data only; run not aborted.

### QA-06 — DeepSeek failure → raw template fallback (Auto)
- **Preconditions**: DeepSeek mock returns 500 on all attempts (after 2 retries) for business A, malformed non-JSON for business B; dry-run.
- **Steps**: run pipeline with 2 businesses.
- **Expected**: both drafts exist using raw template; report `personalized 0 (2 fallback)` with per-business reason (`api error` / `invalid response`); retry count for A's request = 3 total attempts.

### QA-07 — DeepSeek 401 disables further calls (Auto)
- **Preconditions**: DeepSeek mock returns 401; 3 businesses; dry-run.
- **Steps**: run pipeline.
- **Expected**: exactly 1 DeepSeek request total (no retry on 401, no calls for businesses 2–3); all 3 fallback drafts; single warning about invalid key in report.

### QA-08 — Graph unauthenticated → dry-run fallback (Auto)
- **Preconditions**: `MS_CLIENT_ID` set; token cache empty; device-code mock returns `authorization_declined` (variant b: polling exceeds cap).
- **Steps**: run pipeline, not dry-run, 2 businesses.
- **Expected**: run completes; `.eml` + `.md` files exist in `OUTREACH_OUTPUT_DIR/<timestamp>/` for both; report flagged `dryRun: true` with reason "Graph auth failed/declined"; zero `POST /me/messages` calls.

### QA-09 — Graph not configured at all → dry-run (Auto)
- **Preconditions**: no `MS_CLIENT_ID`; other keys present.
- **Steps**: run pipeline for 1 business.
- **Expected**: no request to any `login.microsoftonline.com` or `graph.microsoft.com` URL; `.eml` and `.md` written; `.eml` opens as valid message (headers Subject/Date present, CRLF line endings — assert structurally).

### QA-10 — Input validation: empty query (Auto)
- **Preconditions**: valid full config, all mocks armed.
- **Steps**: execute tool with `query: ""` and `query: "   "`.
- **Expected**: validation error "query must not be empty" before any network call; recorder shows zero fetches.

### QA-11 — Input validation: max results cap (Auto)
- **Preconditions**: `OUTREACH_MAX_RESULTS_CAP=20`; Places mock able to page 60 results.
- **Steps**: (a) execute with `max_results: 50`; (b) with `max_results: 0`; (c) omitted.
- **Expected**: (a) clamped to 20 — report notes clamping, Places pagination stops at 20; (b) clamped to 1 (or validation error — pick one, assert it); (c) default 5 used.

### QA-12 — Never-send guarantee (Auto, static + dynamic)
- **Preconditions**: full happy-path mocks (QA-01 setup).
- **Steps**: (a) grep source tree for `sendMail` and `/send`; (b) run pipeline, inspect recorded requests.
- **Expected**: (a) zero matches in `src/`; (b) every Graph call is `POST /me/messages` or auth/token endpoint; nothing else.

### QA-13 — Live smoke: real Places key, dry-run end-to-end (Manual)
- **Preconditions**: real `GOOGLE_PLACES_API_KEY` (+optionally `DEEPSEEK_API_KEY`); `OUTREACH_DRY_RUN=1`; extension loaded: `pi -e ./index.ts`.
- **Steps**: in pi, run `/outreach plumbers in Brisbane Australia`; approve tool call; wait for report.
- **Expected**: ≥ 1 real business discovered; drafts in `./outreach-drafts/<timestamp>/`; `.md` shows business facts and tailored (or fallback) body; report table matches file count; no crash on any individual business failure.

### QA-14 — Secret redaction (Auto)
- **Preconditions**: config keys set to sentinel values (e.g. `TESTKEY_PLACES_123`); pipeline run with mocks, force one error path that embeds a URL containing the key.
- **Steps**: run pipeline; inspect full report text and progress messages.
- **Expected**: no sentinel value appears anywhere in report/progress output; masked form (`***`) shown instead.

### QA-15 — Live smoke: Outlook draft creation (Manual)
- **Preconditions**: Entra app registration (public client, device-code, `Mail.ReadWrite`); `MS_CLIENT_ID`/`MS_TENANT_ID` set; real Places key; `OUTREACH_DRY_RUN` unset.
- **Steps**: run `/outreach cafes in Brisbane Australia` with `max_results: 2`; complete device-code sign-in in browser when prompted.
- **Expected**: device code + URL shown in pi UI; after auth, 2 drafts appear in Outlook Drafts folder, unsent, recipients empty (or prefilled from scraped mailto), subject/body match report; second run reuses cached token (no new device-code prompt).

---

# Acceptance Criteria

- **AC-1**: `npm install && npm run build` (tsc, strict, noEmit) and `npm test` (node:test) both exit 0 on a clean clone with Node ≥ 22.
- **AC-2**: `package.json` contains `"pi": { "extensions": ["./index.ts"] }`, keywords include `pi-package`, peer deps on `@earendil-works/pi-coding-agent` and `typebox`; `pi -e ./index.ts` loads the extension without error and exposes tool `outreach_draft` and command `/outreach`.
- **AC-3**: Extension is self-contained: zero runtime npm dependencies; no import from or reference to `pi-web-search`.
- **AC-4**: Discovery uses only Google Places API (New) v1 endpoints; no requests to any `google.com/search` or SERP-scraping URL exist in code or recorded test traffic.
- **AC-5**: Optional search supplement is provider-pluggable (`brave`/`tavily`/`none` via `OUTREACH_SEARCH_PROVIDER` + key env vars) and its total failure never fails a business.
- **AC-6**: Missing `GOOGLE_PLACES_API_KEY` fails fast with an actionable `ConfigError` before any network call (QA-02).
- **AC-7**: Missing/failing DeepSeek yields raw-template drafts, run still succeeds, report counts fallbacks (QA-03/06/07).
- **AC-8**: Unreachable/invalid business website never aborts the run; business proceeds with Places-only context and the failure is listed in the report (QA-05).
- **AC-9**: Places zero results ends the run cleanly with an explanatory report, discovered = 0 (QA-04).
- **AC-10**: Dry-run mode (param, env, missing `MS_CLIENT_ID`, or Graph auth failure) writes one `.eml` + one `.md` per business under `OUTREACH_OUTPUT_DIR/<timestamp>/` and the report says why dry-run was active (QA-08/09).
- **AC-11**: Never-send: no Graph send endpoint appears anywhere in `src/` (grep clean) and mocked traffic contains only `POST /me/messages` + auth endpoints; tool report explicitly states drafts await human review (QA-12).
- **AC-12**: Input validation: empty/whitespace query rejected pre-network; `max_results` clamped to `[1, OUTREACH_MAX_RESULTS_CAP(=20)]` with default 5 (QA-10/11).
- **AC-13**: All external HTTP goes through the shared retry/rate-limit wrapper: ≤ 2 retries with backoff on 429/5xx/network only, `Retry-After` honored, per-provider min-interval enforced, tool-abort `signal` cancels in-flight work.
- **AC-14**: Per-business stage failures skip that stage/business per policy and the final report contains exact counts (`discovered/enriched/personalized(+fallback)/drafted/skipped`) plus per-skip reasons.
- **AC-15**: No configured secret value ever appears in report/progress output (QA-14).
- **AC-16**: Git history on `main` contains ≥ 8 milestone commits matching M1–M8 messages, in order.
- **AC-17**: `QA.md` ships in the package and every QA-xx case is either automated in `test/unit/` or marked Manual with runnable steps; `README.md` documents all env vars, Entra app setup, template customization, and the never-send guarantee.

## Review notes (applied)
- BLOCKER-1 fixed: `nextPageToken` added to Places field mask (Architecture §1, M3, QA-11 mock assertion).
- Residual (non-blocking, document in README): chmod 0600 no-op on Windows; tokens.json plaintext; Tavily legacy body auth; Place Details `reviews` bills higher SKU; robots.txt not honored (accepted risk, disclose).
