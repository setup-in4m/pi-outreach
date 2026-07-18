import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatReport, runOutreach, type PipelineDeps } from "../../src/pipeline.ts";
import { createPlacesClient } from "../../src/clients/places.ts";
import { createSearchClient } from "../../src/clients/search.ts";
import { createDeepSeekClient } from "../../src/clients/deepseek.ts";
import { createGraphClient } from "../../src/clients/graph.ts";
import { createScraper } from "../../src/enrich/scraper.ts";
import { createPersonalizer } from "../../src/personalize/personalizer.ts";
import { createDraftWriter } from "../../src/output/drafts.ts";
import { parseTemplate } from "../../src/personalize/template.ts";
import { RateLimiter } from "../../src/util/rate-limiter.ts";
import { StageError } from "../../src/util/errors.ts";
import type { OutreachConfig } from "../../src/config.ts";
import type { Business } from "../../src/types.ts";
import { createMockFetch, noSleep, type MockFetch, type MockRoute } from "../helpers/mock-fetch.ts";

const TEMPLATE = parseTemplate(
  "Subject: Hi {{businessName}}\n\nBody for {{businessName}} from {{senderName}}",
  "test-template",
);

function makeConfig(overrides: Partial<OutreachConfig> = {}): OutreachConfig {
  return {
    googlePlacesApiKey: "PLACESKEY",
    deepseekModel: "deepseek-chat",
    deepseekBaseUrl: "https://api.deepseek.com",
    searchProvider: "none",
    msTenantId: "consumers",
    dryRun: false,
    outputDir: mkdtempSync(join(tmpdir(), "pi-outreach-out-")),
    maxResultsCap: 20,
    warnings: [],
    secrets: ["PLACESKEY"],
    ...overrides,
  };
}

function buildDeps(
  config: OutreachConfig,
  mock: MockFetch,
  opts: { tokenCachePath?: string } = {},
): PipelineDeps {
  const fast = { fetchFn: mock.fetchFn, sleep: noSleep };
  const fastLimiter = () => new RateLimiter(0, 1, { sleep: noSleep });
  const graph = config.msClientId
    ? createGraphClient(config, {
        ...fast,
        tokenCachePath:
          opts.tokenCachePath ?? join(mkdtempSync(join(tmpdir(), "pi-outreach-tok-")), "tokens.json"),
        limiter: fastLimiter(),
      })
    : undefined;
  const search = createSearchClient(config, { ...fast, limiter: fastLimiter() });
  return {
    places: createPlacesClient(config, { ...fast, limiter: fastLimiter() }),
    scraper: createScraper({
      fetchFn: mock.fetchFn,
      findWebsite: config.searchProvider === "none" ? undefined : search.findWebsite,
    }),
    personalizer: createPersonalizer({
      deepseek: config.deepseekApiKey
        ? createDeepSeekClient(config, { ...fast, limiter: fastLimiter() })
        : undefined,
    }),
    graph,
    draftWriter: createDraftWriter(config, { graph }),
    template: TEMPLATE,
  };
}

function rawPlace(n: number, name: string, host?: string) {
  return {
    id: `p${n}`,
    displayName: { text: name },
    formattedAddress: `${n} Test St, Brisbane`,
    websiteUri: host ? `https://${host}/` : undefined,
    types: ["plumber"],
    rating: 4.6,
    userRatingCount: 42,
  };
}

const LONG_HTML =
  "<html><head><title>Site</title></head><body>" +
  `<p>${"Reliable local services with fast response times. ".repeat(15)}</p>` +
  "</body></html>";

const htmlRoute = (host: string): MockRoute => ({
  match: host,
  text: LONG_HTML,
  headers: { "content-type": "text/html" },
});

const reviewsRoute: MockRoute = {
  match: /\/v1\/places\/p\d+$/,
  json: { reviews: [{ text: { text: "Fantastic service" } }] },
};

const deepseekOk: MockRoute = {
  match: "api.deepseek.com",
  json: { choices: [{ message: { content: '{"subject":"Custom S","body":"Custom B"}' } }] },
};

function seedToken(path: string) {
  writeFileSync(path, JSON.stringify({ accessToken: "tok", expiresAt: Date.now() + 3_600_000 }));
}

test("QA-01/QA-12: happy path in Outlook mode — 3 drafts, no delivery-capable calls", async () => {
  const tokenCachePath = join(mkdtempSync(join(tmpdir(), "pi-outreach-tok-")), "tokens.json");
  seedToken(tokenCachePath);
  const mock = createMockFetch([
    {
      match: "places:searchText",
      json: {
        places: [
          rawPlace(1, "Alpha Plumbing", "alpha.example"),
          rawPlace(2, "Beta Plumbing", "beta.example"),
          rawPlace(3, "Gamma Plumbing", "gamma.example"),
        ],
      },
    },
    reviewsRoute,
    htmlRoute("alpha.example"),
    htmlRoute("beta.example"),
    htmlRoute("gamma.example"),
    deepseekOk,
    { match: "graph.microsoft.com/v1.0/me/messages", status: 201, json: { id: "m", webLink: "https://outlook.example/d" } },
  ]);
  const config = makeConfig({ msClientId: "client-1", deepseekApiKey: "DSKEY", secrets: ["PLACESKEY", "DSKEY"] });
  const deps = buildDeps(config, mock, { tokenCachePath });

  const report = await runOutreach(
    { query: "plumbers in Brisbane Australia", maxResults: 3 },
    config,
    deps,
  );

  assert.deepEqual(report.counts, {
    discovered: 3,
    enriched: 3,
    personalized: 3,
    fallback: 0,
    drafted: 3,
    skipped: 0,
  });
  assert.equal(report.dryRun, false);
  assert.equal(mock.callsTo("me/messages").length, 3);
  // QA-12 dynamic: no recorded request URL contains a delivery-capable endpoint
  assert.ok(mock.calls.every((call) => !call.url.toLowerCase().includes("send")));
  const text = formatReport(report);
  assert.ok(text.includes("human review"));
  assert.ok(text.includes("nothing was sent"));
});

test("QA-12 static: no delivery-capable Graph endpoint strings anywhere in src/", () => {
  const bannedEndpointName = ["send", "Mail"].join(""); // built at runtime so the literal never appears here
  const bannedSlashSuffix = ["/", "send"].join("");
  const srcDir = fileURLToPath(new URL("../../src/", import.meta.url));
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(srcDir);
  assert.ok(files.length >= 15);
  for (const file of files) {
    const content = readFileSync(file, "utf8").toLowerCase();
    assert.ok(!content.includes(bannedEndpointName.toLowerCase()), `${file} contains banned endpoint`);
    assert.ok(!content.includes(bannedSlashSuffix.toLowerCase()), `${file} contains banned endpoint`);
  }
});

test("QA-03: no DeepSeek key → template fallback drafts, zero DeepSeek calls", async () => {
  const mock = createMockFetch([
    {
      match: "places:searchText",
      json: { places: [rawPlace(1, "Alpha", "alpha.example"), rawPlace(2, "Beta", "beta.example")] },
    },
    reviewsRoute,
    htmlRoute("alpha.example"),
    htmlRoute("beta.example"),
  ]);
  const config = makeConfig(); // no deepseek key, no MS client → dry-run
  const deps = buildDeps(config, mock);

  const report = await runOutreach({ query: "plumbers", maxResults: 2 }, config, deps);

  assert.equal(report.counts.personalized, 0);
  assert.equal(report.counts.fallback, 2);
  assert.equal(report.counts.drafted, 2);
  assert.equal(mock.callsTo("api.deepseek.com").length, 0);
  const alphaEml = readFileSync(report.outcomes[0].draftLocation!, "utf8");
  assert.ok(alphaEml.includes("Subject: Hi Alpha"));
  assert.ok(alphaEml.includes("Body for Alpha from {{senderName}}"));
});

test("QA-04: zero Places results ends cleanly with an explanatory report", async () => {
  const mock = createMockFetch([{ match: "places:searchText", json: {} }]);
  const config = makeConfig();
  const deps = buildDeps(config, mock);

  const report = await runOutreach({ query: "asdfqwerty in Nowhere", maxResults: 5 }, config, deps);

  assert.equal(report.counts.discovered, 0);
  assert.equal(report.counts.drafted, 0);
  assert.ok(report.notes.some((n) => n.includes("No businesses found")));
  assert.equal(mock.calls.length, 1);
  assert.ok(formatReport(report).includes("No businesses found"));
});

test("QA-05: unreachable website → enrichment failure recorded, business still drafted", async () => {
  const mock = createMockFetch([
    {
      match: "places:searchText",
      json: { places: [rawPlace(1, "Alpha", "alpha.example"), rawPlace(2, "Beta", "beta.example")] },
    },
    reviewsRoute,
    { match: "alpha.example", error: new TypeError("fetch failed") },
    htmlRoute("beta.example"),
    deepseekOk,
  ]);
  const config = makeConfig({ deepseekApiKey: "DSKEY", secrets: ["PLACESKEY", "DSKEY"] });
  const deps = buildDeps(config, mock);

  const report = await runOutreach({ query: "plumbers", maxResults: 2 }, config, deps);

  assert.equal(report.counts.drafted, 2);
  assert.equal(report.counts.enriched, 1);
  assert.equal(report.counts.skipped, 0);
  const alpha = report.outcomes.find((o) => o.business.name === "Alpha")!;
  assert.ok(alpha.stageFailures.some((f) => f.stage === "enrichment" && /site unreachable/.test(f.message)));
  // Alpha's personalization prompt used Places-only context (no website text)
  const alphaCall = mock.callsTo("api.deepseek.com")[0];
  const payload = JSON.parse(alphaCall.body ?? "{}");
  assert.ok(payload.messages[1].content.includes('"websiteText": ""'));
});

test("QA-08: Graph auth declined → run downgrades to dry-run with local files", async () => {
  const tokenCachePath = join(mkdtempSync(join(tmpdir(), "pi-outreach-tok-")), "tokens.json");
  const mock = createMockFetch([
    {
      match: "places:searchText",
      json: { places: [rawPlace(1, "Alpha", "alpha.example"), rawPlace(2, "Beta", "beta.example")] },
    },
    reviewsRoute,
    htmlRoute("alpha.example"),
    htmlRoute("beta.example"),
    {
      match: "oauth2/v2.0/devicecode",
      json: { device_code: "d", user_code: "U", verification_uri: "https://m/d", interval: 0, expires_in: 900 },
    },
    { match: "oauth2/v2.0/token", status: 400, json: { error: "authorization_declined" } },
  ]);
  const config = makeConfig({ msClientId: "client-1" });
  const deps = buildDeps(config, mock, { tokenCachePath });

  const report = await runOutreach({ query: "plumbers", maxResults: 2 }, config, deps);

  assert.equal(report.dryRun, true);
  assert.ok(report.dryRunReason?.includes("Graph auth failed/declined"));
  assert.equal(mock.callsTo("me/messages").length, 0);
  const runDir = deps.draftWriter.getOutputDir()!;
  const files = readdirSync(runDir).sort();
  assert.deepEqual(files, ["alpha.eml", "alpha.md", "beta.eml", "beta.md"]);
});

test("QA-09: no MS_CLIENT_ID → dry-run with valid .eml, zero Graph/login traffic", async () => {
  const mock = createMockFetch([
    { match: "places:searchText", json: { places: [rawPlace(1, "Alpha", "alpha.example")] } },
    reviewsRoute,
    htmlRoute("alpha.example"),
  ]);
  const config = makeConfig();
  const deps = buildDeps(config, mock);

  const report = await runOutreach({ query: "plumbers", maxResults: 1 }, config, deps);

  assert.equal(report.dryRun, true);
  assert.ok(report.dryRunReason?.includes("MS_CLIENT_ID"));
  assert.equal(mock.callsTo("login.microsoftonline.com").length, 0);
  assert.equal(mock.callsTo("graph.microsoft.com").length, 0);

  const eml = readFileSync(report.outcomes[0].draftLocation!, "utf8");
  assert.ok(/^Subject: /.test(eml));
  assert.ok(/\r\nDate: .+ GMT\r\n/.test(eml));
  assert.ok(!eml.replace(/\r\n/g, "").includes("\n")); // strict CRLF
  const mdPath = report.outcomes[0].draftLocation!.replace(/\.eml$/, ".md");
  assert.ok(readFileSync(mdPath, "utf8").includes("Alpha"));
});

test("QA-10: empty/whitespace query rejected before any network call", async () => {
  const mock = createMockFetch([]);
  const config = makeConfig();
  const deps = buildDeps(config, mock);

  await assert.rejects(runOutreach({ query: "" }, config, deps), /query must not be empty/);
  await assert.rejects(runOutreach({ query: "   " }, config, deps), /query must not be empty/);
  assert.equal(mock.calls.length, 0);
});

test("QA-11: max_results clamped to [1, cap] with default 5", async () => {
  const captured: number[] = [];
  const stubPlaces = {
    textSearch: async (_q: string, maxResults: number) => {
      captured.push(maxResults);
      return [] as Business[];
    },
    getReviews: async () => [] as string[],
  };
  const config = makeConfig();
  const mock = createMockFetch([]);
  const deps: PipelineDeps = { ...buildDeps(config, mock), places: stubPlaces };

  const over = await runOutreach({ query: "q", maxResults: 50 }, config, deps);
  assert.ok(over.notes.some((n) => n.includes("clamped to 20")));
  const under = await runOutreach({ query: "q", maxResults: 0 }, config, deps);
  assert.ok(under.notes.some((n) => n.includes("clamped to 1")));
  await runOutreach({ query: "q" }, config, deps);
  assert.deepEqual(captured, [20, 1, 5]);
});

test("QA-14: configured secrets never appear in report or progress output", async () => {
  const sentinelPlaces = "TESTKEY_PLACES_123";
  const sentinelDeepSeek = "TESTKEY_DS_123";
  const mock = createMockFetch([
    { match: "places:searchText", json: { places: [rawPlace(1, "Alpha", "alpha.example")] } },
    reviewsRoute,
    htmlRoute("alpha.example"),
    // error body echoes the key — must be masked everywhere downstream
    { match: "api.deepseek.com", status: 500, text: `{"error":"invalid key ${sentinelDeepSeek}"}` },
  ]);
  const config = makeConfig({
    googlePlacesApiKey: sentinelPlaces,
    deepseekApiKey: sentinelDeepSeek,
    secrets: [sentinelPlaces, sentinelDeepSeek],
  });
  const deps = buildDeps(config, mock);

  const progress: string[] = [];
  const report = await runOutreach({ query: "plumbers", maxResults: 1 }, config, deps, undefined, (m) =>
    progress.push(m),
  );

  const everything = JSON.stringify(report) + formatReport(report) + progress.join("\n");
  assert.ok(!everything.includes(sentinelPlaces));
  assert.ok(!everything.includes(sentinelDeepSeek));
  // the redacted fallback reason still surfaces, masked
  const alpha = report.outcomes[0];
  assert.ok(alpha.fallbackReason?.includes("***"));
});

test("Places 403 → runOutreach rejects with a discovery StageError, no downstream traffic", async () => {
  const mock = createMockFetch([{ match: "places:searchText", status: 403, text: "forbidden" }]);
  const config = makeConfig({ deepseekApiKey: "DSKEY", secrets: ["PLACESKEY", "DSKEY"] });
  const deps = buildDeps(config, mock);

  await assert.rejects(
    runOutreach({ query: "plumbers", maxResults: 3 }, config, deps),
    (error: unknown) =>
      error instanceof StageError &&
      error.stage === "discovery" &&
      /HTTP 403/.test(error.message) &&
      /GOOGLE_PLACES_API_KEY/.test(error.message),
  );
  // Only the discovery call happened — no reviews, website, DeepSeek, or Graph fetches.
  assert.equal(mock.calls.length, 1);
  assert.ok(mock.calls.every((call) => call.url.includes("places:searchText")));
});

test("Graph 401 mid-run downgrades remaining drafts to dry-run", async () => {
  const tokenCachePath = join(mkdtempSync(join(tmpdir(), "pi-outreach-tok-")), "tokens.json");
  seedToken(tokenCachePath);
  const mock = createMockFetch([
    {
      match: "places:searchText",
      json: { places: [rawPlace(1, "Alpha", "alpha.example"), rawPlace(2, "Beta", "beta.example")] },
    },
    reviewsRoute,
    htmlRoute("alpha.example"),
    htmlRoute("beta.example"),
    { match: "me/messages", status: 401, text: "unauthorized" },
  ]);
  const config = makeConfig({ msClientId: "client-1" });
  const deps = buildDeps(config, mock, { tokenCachePath });

  const report = await runOutreach({ query: "plumbers", maxResults: 2 }, config, deps);

  assert.equal(mock.callsTo("me/messages").length, 1);
  assert.equal(report.dryRun, true);
  assert.ok(report.dryRunReason?.includes("401"));
  assert.equal(report.counts.drafted, 2);
  for (const outcome of report.outcomes) {
    assert.ok(outcome.draftLocation?.endsWith(".eml"));
  }
});
