import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../../src/config.ts";
import { ConfigError } from "../../src/util/errors.ts";

const BASE = { GOOGLE_PLACES_API_KEY: "places-key" };

test("QA-02: missing GOOGLE_PLACES_API_KEY throws ConfigError naming the var", () => {
  assert.throws(
    () => loadConfig({}),
    (error: unknown) =>
      error instanceof ConfigError && /GOOGLE_PLACES_API_KEY|outreach-setup/.test(error.message),
  );
  assert.throws(() => loadConfig({ GOOGLE_PLACES_API_KEY: "   " }), ConfigError);
});

test("defaults are applied", () => {
  const config = loadConfig(BASE);
  assert.equal(config.googlePlacesApiKey, "places-key");
  assert.equal(config.deepseekModel, "deepseek-chat");
  assert.equal(config.deepseekBaseUrl, "https://api.deepseek.com");
  assert.equal(config.searchProvider, "none");
  assert.equal(config.msTenantId, "consumers");
  assert.equal(config.msClientId, undefined);
  assert.equal(config.dryRun, false);
  assert.equal(config.outputDir, "./outreach-drafts");
  assert.equal(config.maxResultsCap, 20);
});

test("missing DEEPSEEK_API_KEY produces a fallback-mode warning", () => {
  const config = loadConfig(BASE);
  assert.equal(config.deepseekApiKey, undefined);
  assert.ok(config.warnings.some((w) => /DEEPSEEK_API_KEY/.test(w)));
});

test("brave provider without BRAVE_API_KEY downgrades to none with warning", () => {
  const config = loadConfig({ ...BASE, OUTREACH_SEARCH_PROVIDER: "brave" });
  assert.equal(config.searchProvider, "none");
  assert.ok(config.warnings.some((w) => /BRAVE_API_KEY/.test(w)));
});

test("tavily provider without TAVILY_API_KEY downgrades to none with warning", () => {
  const config = loadConfig({ ...BASE, OUTREACH_SEARCH_PROVIDER: "tavily" });
  assert.equal(config.searchProvider, "none");
  assert.ok(config.warnings.some((w) => /TAVILY_API_KEY/.test(w)));
});

test("brave provider with key is kept", () => {
  const config = loadConfig({
    ...BASE,
    OUTREACH_SEARCH_PROVIDER: "brave",
    BRAVE_API_KEY: "brave-key",
  });
  assert.equal(config.searchProvider, "brave");
  assert.equal(config.braveApiKey, "brave-key");
});

test("invalid OUTREACH_SEARCH_PROVIDER throws ConfigError", () => {
  assert.throws(
    () => loadConfig({ ...BASE, OUTREACH_SEARCH_PROVIDER: "bing" }),
    (error: unknown) => error instanceof ConfigError && /OUTREACH_SEARCH_PROVIDER/.test(error.message),
  );
});

test("OUTREACH_DRY_RUN=1 forces dry-run", () => {
  assert.equal(loadConfig({ ...BASE, OUTREACH_DRY_RUN: "1" }).dryRun, true);
  assert.equal(loadConfig({ ...BASE, OUTREACH_DRY_RUN: "0" }).dryRun, false);
});

test("OUTREACH_MAX_RESULTS_CAP parses; invalid values warn and default to 20", () => {
  assert.equal(loadConfig({ ...BASE, OUTREACH_MAX_RESULTS_CAP: "7" }).maxResultsCap, 7);
  const invalid = loadConfig({ ...BASE, OUTREACH_MAX_RESULTS_CAP: "zero" });
  assert.equal(invalid.maxResultsCap, 20);
  assert.ok(invalid.warnings.some((w) => /OUTREACH_MAX_RESULTS_CAP/.test(w)));
});

test("secrets collects every configured key value", () => {
  const config = loadConfig({
    ...BASE,
    DEEPSEEK_API_KEY: "ds-key",
    OUTREACH_SEARCH_PROVIDER: "brave",
    BRAVE_API_KEY: "brave-key",
    TAVILY_API_KEY: "tavily-key",
  });
  assert.deepEqual(config.secrets.sort(), ["brave-key", "ds-key", "places-key", "tavily-key"]);
});

test("MS_CLIENT_ID and MS_TENANT_ID pass through", () => {
  const config = loadConfig({ ...BASE, MS_CLIENT_ID: "client-1", MS_TENANT_ID: "org-tenant" });
  assert.equal(config.msClientId, "client-1");
  assert.equal(config.msTenantId, "org-tenant");
});

test("file-fallback: keys resolved from file when env is missing", () => {
  const config = loadConfig({}, {
    GOOGLE_PLACES_API_KEY: "file-places-key",
    DEEPSEEK_API_KEY: "file-ds-key",
    MS_CLIENT_ID: "file-client",
  });
  assert.equal(config.googlePlacesApiKey, "file-places-key");
  assert.equal(config.deepseekApiKey, "file-ds-key");
  assert.equal(config.msClientId, "file-client");
  assert.equal(config.msTenantId, "consumers"); // not set in file, uses default
});

test("file-fallback: env wins over file", () => {
  const config = loadConfig(
    { GOOGLE_PLACES_API_KEY: "env-key", DEEPSEEK_API_KEY: "env-ds" },
    { GOOGLE_PLACES_API_KEY: "file-key", DEEPSEEK_API_KEY: "file-ds" },
  );
  assert.equal(config.googlePlacesApiKey, "env-key");
  assert.equal(config.deepseekApiKey, "env-ds");
});

test("file-fallback: msClientId and msTenantId from file", () => {
  const config = loadConfig(
    { GOOGLE_PLACES_API_KEY: "pk" },
    { MS_CLIENT_ID: "file-client", MS_TENANT_ID: "file-tenant" },
  );
  assert.equal(config.msClientId, "file-client");
  assert.equal(config.msTenantId, "file-tenant");
});

test("file-fallback: empty file config is ignored (no crash, uses env/defaults)", () => {
  const config = loadConfig({ GOOGLE_PLACES_API_KEY: "env-pk" }, {});
  assert.equal(config.googlePlacesApiKey, "env-pk");
  assert.equal(config.msTenantId, "consumers");
});
