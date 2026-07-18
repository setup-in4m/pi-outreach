# pi-outreach

A [pi](https://github.com/badlogic/pi-mono) extension that drafts personalized
outreach emails for businesses matching a search query:

1. **Discovery** — Google Places API (New) text search (`places:searchText`).
2. **Enrichment** — fetches each business's own website (≤ 2 pages, 500 KB cap)
   and converts it to text.
3. **Personalization** — rewrites your email template per business via DeepSeek
   (`deepseek-chat`), with a raw-template fallback when DeepSeek is
   unavailable.
4. **Drafts** — creates **Outlook draft emails** via Microsoft Graph
   (device-code sign-in), or writes local `.eml` + `.md` files in dry-run mode.

## The never-send guarantee

**This extension cannot dispatch email.** The only Graph endpoint it calls to
produce output is `POST /me/messages`, which creates a message in your Drafts
folder. No delivery-capable Graph endpoint exists anywhere in the source tree —
this is enforced by an automated test (see `QA.md`, QA-12) that scans `src/`
and the recorded mock traffic. Every draft waits for a human to review, add a
recipient, and decide what to do with it.

## Install

```bash
pi install npm:pi-outreach
# or from git:
pi install git:github.com/you/pi-outreach
```

Requires Node ≥ 18 at runtime (global `fetch`). Zero runtime npm dependencies.

## Usage

```
/outreach plumbers in Brisbane Australia
```

or let the agent call the `outreach_draft` tool directly:

- `query` (required) — business search query
- `max_results` (optional, default 5, clamped to `[1, OUTREACH_MAX_RESULTS_CAP]`)
- `dry_run` (optional) — force local `.eml`/`.md` output
- `template_path` (optional) — custom template file

## Environment variables

| Var | Required | Default / behavior when missing |
|---|---|---|
| `GOOGLE_PLACES_API_KEY` | yes | fails fast with setup instructions |
| `DEEPSEEK_API_KEY` | no | personalization disabled → raw template fallback, warn |
| `OUTREACH_SEARCH_PROVIDER` | no | `none`; `brave`\|`tavily` require matching key else downgrade to `none` |
| `BRAVE_API_KEY` / `TAVILY_API_KEY` | no | see above |
| `MS_CLIENT_ID` | no | dry-run mode (local `.eml`/`.md` files) |
| `MS_TENANT_ID` | no | `consumers` |
| `OUTREACH_DRY_RUN` | no | `0`; `1` forces dry-run |
| `OUTREACH_OUTPUT_DIR` | no | `./outreach-drafts` |
| `OUTREACH_TEMPLATE` | no | resolution chain → bundled default |
| `OUTREACH_MAX_RESULTS_CAP` | no | `20` |
| `DEEPSEEK_MODEL` / `DEEPSEEK_BASE_URL` | no | `deepseek-chat` / `https://api.deepseek.com` |

### Google Places API (New)

Your API key must have **"Places API (New)"** enabled — legacy Places API keys
return an unhelpful 403. Enable it at
<https://console.cloud.google.com/apis/library/places.googleapis.com>.

### Microsoft Entra app registration (for Outlook drafts)

Drafts in Outlook require a (free) Entra app registration. One-time setup:

1. Go to <https://entra.microsoft.com> → Identity → Applications → App
   registrations → **New registration**.
2. Name it (e.g. `pi-outreach`), supported account types: *Personal Microsoft
   accounts* (or your org, then set `MS_TENANT_ID` accordingly).
3. No redirect URI needed. After creation, under **Authentication**, enable
   **Allow public client flows** (this enables device-code sign-in).
4. Under **API permissions**, add delegated Microsoft Graph permission
   `Mail.ReadWrite` (no admin consent needed for personal accounts).
5. Copy the *Application (client) ID* → export as `MS_CLIENT_ID`.

On the first run you'll be shown a URL + code to sign in; tokens are cached at
`~/.pi/agent/extensions/pi-outreach/tokens.json` so subsequent runs are silent.

## Template customization

Resolution order: `template_path` tool param → `OUTREACH_TEMPLATE` env →
`./outreach-template.md` in your working directory → bundled default.

Format: first line `Subject: ...`, rest is the body. Placeholders use
`{{name}}` syntax (`{{businessName}}`, `{{senderName}}`, `{{offerSummary}}`,
…). Unresolved placeholders stay visible in fallback drafts so you can spot
them during review. HTML comments (`<!-- … -->`) are stripped.

## Dry-run mode

Any of the following puts the run in dry-run mode (local files instead of
Outlook drafts): `dry_run: true` tool param, `OUTREACH_DRY_RUN=1`, missing
`MS_CLIENT_ID`, or a failed/declined/timed-out Graph sign-in (the run
continues with a warning instead of aborting). Output lands in
`OUTREACH_OUTPUT_DIR/<run-timestamp>/<business-slug>.eml` (+ a human-readable
`.md` with business facts and personalization status).

## Quota notes

Per run with `max_results = N`: 1–3 Places text-search requests, N Place
Details requests (reviews field — **bills at a higher "Enterprise + Atmosphere"
SKU than basic search**), ≤ 2 website fetches per business, N DeepSeek chat
calls, ≤ N search-provider calls (only for businesses without a Places
website; Brave free tier is rate-limited to 1 req/s and the extension respects
that). Default cap is 20 businesses per run.

## Security / privacy notes

- Reports and progress output pass through a redactor so configured API key
  values never appear in them.
- `tokens.json` is written with mode `0600`, but **chmod is a no-op on
  Windows** and the file stores tokens in **plaintext** — protect your user
  profile directory accordingly.
- The Tavily provider uses legacy body auth (`api_key` in the request body).
- Scraping fetches at most 2 pages of the business's own site with an honest
  User-Agent (`pi-outreach/1.0 (+outreach draft assistant)`) and a 500 KB cap;
  **robots.txt is not honored** (single-page, low-volume fetches) — an
  accepted, disclosed risk.

## Development

```bash
npm install
npm run build   # tsc --noEmit typecheck (pi loads raw TS at runtime)
npm test        # node:test unit suite (Node ≥ 22 for --experimental-strip-types)
npm run check   # both
```

`QA.md` maps every QA case to an automated test or a documented manual step.
