import { test } from "node:test";
import assert from "node:assert/strict";
import { createSearchClient } from "../../src/clients/search.ts";
import { RateLimiter } from "../../src/util/rate-limiter.ts";
import { createMockFetch, noSleep } from "../helpers/mock-fetch.ts";
import { loadConfig } from "../../src/config.ts";

const fastDeps = (fetchFn: typeof fetch, onWarn?: (m: string) => void) => ({
  fetchFn,
  sleep: noSleep,
  limiter: new RateLimiter(0, 1, { sleep: noSleep }),
  onWarn,
});

test("provider none never fetches and returns undefined", async () => {
  const mock = createMockFetch([]);
  const client = createSearchClient(loadConfig({ GOOGLE_PLACES_API_KEY: "k" }), fastDeps(mock.fetchFn));
  assert.equal(await client.findWebsite("Alpha Plumbing", "Brisbane"), undefined);
  assert.equal(mock.calls.length, 0);
});

test("brave returns first organic URL not on the blocklist", async () => {
  const mock = createMockFetch([
    {
      match: "api.search.brave.com",
      json: {
        web: {
          results: [
            { url: "https://www.facebook.com/alphaplumbing" },
            { url: "https://www.yelp.com/biz/alpha" },
            { url: "https://alphaplumbing.example/" },
          ],
        },
      },
    },
  ]);
  const config = loadConfig({
    GOOGLE_PLACES_API_KEY: "k",
    OUTREACH_SEARCH_PROVIDER: "brave",
    BRAVE_API_KEY: "brave-key",
  });
  const client = createSearchClient(config, fastDeps(mock.fetchFn));
  const url = await client.findWebsite("Alpha Plumbing", "Brisbane QLD");
  assert.equal(url, "https://alphaplumbing.example/");
  const call = mock.calls[0];
  assert.equal(call.headers["x-subscription-token"], "brave-key");
  assert.ok(call.url.includes(encodeURIComponent("Alpha Plumbing Brisbane QLD")));
});

test("blocklist covers socials, directories, and google.com", async () => {
  const mock = createMockFetch([
    {
      match: "api.search.brave.com",
      json: {
        web: {
          results: [
            { url: "https://instagram.com/x" },
            { url: "https://www.linkedin.com/company/x" },
            { url: "https://www.yellowpages.com.au/x" },
            { url: "https://maps.google.com/share/x" },
          ],
        },
      },
    },
  ]);
  const config = loadConfig({
    GOOGLE_PLACES_API_KEY: "k",
    OUTREACH_SEARCH_PROVIDER: "brave",
    BRAVE_API_KEY: "brave-key",
  });
  const client = createSearchClient(config, fastDeps(mock.fetchFn));
  assert.equal(await client.findWebsite("Alpha", "Brisbane"), undefined);
});

test("tavily posts the query with legacy body auth and returns first allowed URL", async () => {
  const mock = createMockFetch([
    {
      match: "api.tavily.com/search",
      json: { results: [{ url: "https://beta.example/" }] },
    },
  ]);
  const config = loadConfig({
    GOOGLE_PLACES_API_KEY: "k",
    OUTREACH_SEARCH_PROVIDER: "tavily",
    TAVILY_API_KEY: "tavily-key",
  });
  const client = createSearchClient(config, fastDeps(mock.fetchFn));
  assert.equal(await client.findWebsite("Beta Cafe", "Brisbane"), "https://beta.example/");
  const body = JSON.parse(mock.calls[0].body ?? "{}");
  assert.equal(body.api_key, "tavily-key");
  assert.equal(body.query, "Beta Cafe Brisbane");
});

test("provider failure warns and returns undefined (never fails the business)", async () => {
  const mock = createMockFetch([{ match: "api.search.brave.com", status: 500, text: "boom" }]);
  const warnings: string[] = [];
  const config = loadConfig({
    GOOGLE_PLACES_API_KEY: "k",
    OUTREACH_SEARCH_PROVIDER: "brave",
    BRAVE_API_KEY: "brave-key",
  });
  const client = createSearchClient(config, fastDeps(mock.fetchFn, (m) => warnings.push(m)));
  assert.equal(await client.findWebsite("Alpha", "Brisbane"), undefined);
  assert.equal(warnings.length, 1);
  assert.ok(/lookup failed/.test(warnings[0]));
});
