import { test } from "node:test";
import assert from "node:assert/strict";
import { createPlacesClient, SEARCH_FIELD_MASK } from "../../src/clients/places.ts";
import { StageError } from "../../src/util/errors.ts";
import { RateLimiter } from "../../src/util/rate-limiter.ts";
import { createMockFetch, noSleep } from "../helpers/mock-fetch.ts";
import { loadConfig } from "../../src/config.ts";

const config = loadConfig({ GOOGLE_PLACES_API_KEY: "places-key" });
const fastDeps = (fetchFn: typeof fetch) => ({
  fetchFn,
  sleep: noSleep,
  limiter: new RateLimiter(0, 1, { sleep: noSleep }),
});

function rawPlace(n: number, extra: Record<string, unknown> = {}) {
  return {
    id: `p${n}`,
    displayName: { text: `Business ${n}` },
    formattedAddress: `${n} Test St`,
    websiteUri: `https://biz${n}.example/`,
    types: ["plumber"],
    rating: 4.5,
    userRatingCount: 10 * n,
    ...extra,
  };
}

test("textSearch maps results and sends the mandatory field mask (incl. nextPageToken)", async () => {
  const mock = createMockFetch([
    { match: "places:searchText", json: { places: [rawPlace(1), rawPlace(2)] } },
  ]);
  const client = createPlacesClient(config, fastDeps(mock.fetchFn));
  const businesses = await client.textSearch("plumbers in Brisbane", 5);

  assert.equal(businesses.length, 2);
  assert.deepEqual(businesses[0], {
    placeId: "p1",
    name: "Business 1",
    address: "1 Test St",
    websiteUri: "https://biz1.example/",
    types: ["plumber"],
    rating: 4.5,
    userRatingCount: 10,
    reviewSnippets: [],
  });

  const call = mock.calls[0];
  assert.equal(call.headers["x-goog-api-key"], "places-key");
  assert.equal(call.headers["x-goog-fieldmask"], SEARCH_FIELD_MASK);
  assert.ok(call.headers["x-goog-fieldmask"].includes("nextPageToken"));
  const body = JSON.parse(call.body ?? "{}");
  assert.equal(body.textQuery, "plumbers in Brisbane");
  assert.equal(body.pageSize, 5);
});

test("pagination follows nextPageToken and stops at maxResults", async () => {
  const mock = createMockFetch([
    {
      match: "places:searchText",
      times: 1,
      json: { places: [rawPlace(1), rawPlace(2), rawPlace(3)], nextPageToken: "tok-2" },
    },
    {
      match: "places:searchText",
      json: { places: [rawPlace(4), rawPlace(5), rawPlace(6)], nextPageToken: "tok-3" },
    },
  ]);
  const client = createPlacesClient(config, fastDeps(mock.fetchFn));
  const businesses = await client.textSearch("cafes", 5);

  assert.equal(businesses.length, 5);
  assert.equal(mock.calls.length, 2);
  // every paginating request carries the field mask with nextPageToken
  for (const call of mock.calls) {
    assert.ok(call.headers["x-goog-fieldmask"].includes("nextPageToken"));
  }
  const secondBody = JSON.parse(mock.calls[1].body ?? "{}");
  assert.equal(secondBody.pageToken, "tok-2");
  assert.equal(secondBody.pageSize, 2);
});

test("zero results returns empty array (not an error)", async () => {
  const mock = createMockFetch([{ match: "places:searchText", json: {} }]);
  const client = createPlacesClient(config, fastDeps(mock.fetchFn));
  assert.deepEqual(await client.textSearch("asdfqwerty in Nowhere", 5), []);
});

test("403 maps to actionable discovery StageError", async () => {
  const mock = createMockFetch([{ match: "places:searchText", status: 403, text: "forbidden" }]);
  const client = createPlacesClient(config, fastDeps(mock.fetchFn));
  await assert.rejects(
    client.textSearch("plumbers", 5),
    (error: unknown) =>
      error instanceof StageError &&
      error.stage === "discovery" &&
      /Places API \(New\)/.test(error.message) &&
      /GOOGLE_PLACES_API_KEY/.test(error.message),
  );
});

test("getReviews returns top 3 review texts trimmed to 200 chars", async () => {
  const long = "x".repeat(400);
  const mock = createMockFetch([
    {
      match: /\/v1\/places\/p1$/,
      json: {
        reviews: [
          { text: { text: "Great service" } },
          { text: { text: long } },
          { text: { text: "  spaced  " } },
          { text: { text: "fourth — must be dropped" } },
        ],
      },
    },
  ]);
  const client = createPlacesClient(config, fastDeps(mock.fetchFn));
  const reviews = await client.getReviews("p1");
  assert.equal(reviews.length, 3);
  assert.equal(reviews[0], "Great service");
  assert.equal(reviews[1].length, 200);
  assert.equal(reviews[2], "spaced");
  assert.equal(mock.calls[0].headers["x-goog-fieldmask"], "reviews");
});

test("getReviews failure is non-fatal and yields empty array", async () => {
  const mock = createMockFetch([{ match: /\/v1\/places\/p1$/, status: 500, text: "boom" }]);
  const client = createPlacesClient(config, fastDeps(mock.fetchFn));
  assert.deepEqual(await client.getReviews("p1"), []);
});
