# QA Test Document — `pi-outreach`

Legend: **Auto** = covered by `npm test`; **Manual** = run against real services or interactive pi session.
Global preconditions unless stated: repo installed (`npm install`), Node ≥ 22, tests use mocked `fetchFn` (no network).

### QA-01 — Happy path, mocked APIs, Outlook mode (Auto)
- **Preconditions**: mock fetch scripted: Places returns 3 businesses (all with `websiteUri`), websites return HTML, DeepSeek returns valid JSON, Graph token cache pre-seeded valid, Graph draft POST returns 201.
- **Steps**: run `runOutreach({ query: "plumbers in Brisbane Australia", maxResults: 3 })` with full config.
- **Expected**: report: discovered 3, enriched 3, personalized 3 (0 fallback), drafted 3, skipped 0; three `POST /me/messages` calls recorded; zero calls to any URL containing the word "send"; report states drafts require human review.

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
- **Expected**: (a) clamped to 20 — report notes clamping, Places pagination stops at 20; (b) clamped to 1 (asserted); (c) default 5 used.

### QA-12 — Never-send guarantee (Auto, static + dynamic)
- **Preconditions**: full happy-path mocks (QA-01 setup).
- **Steps**: (a) scan the source tree for the two delivery-capable Graph endpoint substrings — the send-mail endpoint name (the words "send" and "Mail" concatenated) and a slash immediately followed by "send" (the test builds both strings at runtime so they never appear literally in the codebase); (b) run pipeline, inspect recorded requests.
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
