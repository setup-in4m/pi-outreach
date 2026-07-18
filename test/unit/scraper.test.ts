import { test } from "node:test";
import assert from "node:assert/strict";
import { createScraper, extractMailto, findSecondaryLink } from "../../src/enrich/scraper.ts";
import type { Business } from "../../src/types.ts";
import { createMockFetch } from "../helpers/mock-fetch.ts";

function business(overrides: Partial<Business> = {}): Business {
  return {
    placeId: "p1",
    name: "Alpha Plumbing",
    address: "1 Test St, Brisbane",
    types: ["plumber"],
    reviewSnippets: [],
    ...overrides,
  };
}

const LONG_HTML =
  '<html><head><title>Alpha Plumbing</title></head><body>' +
  `<p>${"Quality plumbing and gas fitting across Brisbane. ".repeat(20)}</p>` +
  '<a href="mailto:hello@alpha.example">Email us</a></body></html>';

test("happy path: fetches homepage, extracts text + mailto contact", async () => {
  const mock = createMockFetch([
    { match: "alpha.example", text: LONG_HTML, headers: { "content-type": "text/html" } },
  ]);
  const scraper = createScraper({ fetchFn: mock.fetchFn });
  const result = await scraper.enrich(business({ websiteUri: "https://alpha.example/" }));

  assert.equal(result.ok, true);
  assert.equal(result.fetchedUrl, "https://alpha.example/");
  assert.ok(result.siteText.includes("Quality plumbing"));
  assert.equal(result.title, "Alpha Plumbing");
  assert.equal(result.contactEmail, "hello@alpha.example");
  assert.ok(result.siteText.length <= 8000);
  assert.equal(mock.calls[0].headers["user-agent"], "pi-outreach/1.0 (+outreach draft assistant)");
});

test("adds https:// when the scheme is missing", async () => {
  const mock = createMockFetch([
    { match: "https://alpha.example", text: LONG_HTML, headers: { "content-type": "text/html" } },
  ]);
  const scraper = createScraper({ fetchFn: mock.fetchFn });
  const result = await scraper.enrich(business({ websiteUri: "alpha.example" }));
  assert.equal(result.ok, true);
  assert.ok(mock.calls[0].url.startsWith("https://"));
});

test("unreachable host yields ok:false (non-fatal)", async () => {
  const mock = createMockFetch([{ match: "alpha.example", error: new TypeError("fetch failed") }]);
  const scraper = createScraper({ fetchFn: mock.fetchFn });
  const result = await scraper.enrich(business({ websiteUri: "https://alpha.example/" }));
  assert.equal(result.ok, false);
  assert.ok(result.failureReason?.includes("site unreachable"));
});

test("hanging site fetch hits the scraper timeout and yields ok:false (non-fatal)", async () => {
  const mock = createMockFetch([{ match: "alpha.example", hang: true }]);
  const scraper = createScraper({ fetchFn: mock.fetchFn, timeoutMs: 20 });
  const result = await scraper.enrich(business({ websiteUri: "https://alpha.example/" }));
  assert.equal(result.ok, false);
  assert.ok(result.failureReason?.includes("timed out after 20 ms"));
});

test("non-HTML content type is rejected", async () => {
  const mock = createMockFetch([
    { match: "alpha.example", text: "%PDF-1.4", headers: { "content-type": "application/pdf" } },
  ]);
  const scraper = createScraper({ fetchFn: mock.fetchFn });
  const result = await scraper.enrich(business({ websiteUri: "https://alpha.example/" }));
  assert.equal(result.ok, false);
  assert.ok(result.failureReason?.includes("content type"));
});

test("follows redirects up to 3 hops", async () => {
  const mock = createMockFetch([
    { match: "redir.example/start", status: 301, headers: { location: "/home" }, times: 1 },
    { match: "redir.example/home", text: LONG_HTML, headers: { "content-type": "text/html" } },
  ]);
  const scraper = createScraper({ fetchFn: mock.fetchFn });
  const result = await scraper.enrich(business({ websiteUri: "https://redir.example/start" }));
  assert.equal(result.ok, true);
  assert.equal(result.fetchedUrl, "https://redir.example/home");
  assert.equal(mock.calls.length, 2);
});

test("too many redirects yields ok:false", async () => {
  const mock = createMockFetch([
    { match: "loop.example", status: 301, headers: { location: "https://loop.example/next" } },
  ]);
  const scraper = createScraper({ fetchFn: mock.fetchFn });
  const result = await scraper.enrich(business({ websiteUri: "https://loop.example/" }));
  assert.equal(result.ok, false);
  assert.ok(result.failureReason?.includes("too many redirects"));
});

test("thin homepage triggers exactly one secondary about/services fetch", async () => {
  const thin =
    '<html><body>Short intro. <a href="/about-us">About us</a></body></html>';
  const aboutHtml = `<html><body>${"We have served Brisbane since 1999. ".repeat(15)}</body></html>`;
  const mock = createMockFetch([
    { match: "thin.example/about-us", text: aboutHtml, headers: { "content-type": "text/html" } },
    { match: "thin.example", text: thin, headers: { "content-type": "text/html" } },
  ]);
  const scraper = createScraper({ fetchFn: mock.fetchFn });
  const result = await scraper.enrich(business({ websiteUri: "https://thin.example/" }));
  assert.equal(result.ok, true);
  assert.equal(mock.calls.length, 2);
  assert.ok(result.siteText.includes("Short intro"));
  assert.ok(result.siteText.includes("served Brisbane"));
});

test("no website and no search provider yields ok:false without fetches", async () => {
  const mock = createMockFetch([]);
  const scraper = createScraper({ fetchFn: mock.fetchFn });
  const result = await scraper.enrich(business());
  assert.equal(result.ok, false);
  assert.equal(result.failureReason, "no website found");
  assert.equal(mock.calls.length, 0);
});

test("uses findWebsite lookup when Places has no websiteUri", async () => {
  const mock = createMockFetch([
    { match: "found.example", text: LONG_HTML, headers: { "content-type": "text/html" } },
  ]);
  const scraper = createScraper({
    fetchFn: mock.fetchFn,
    findWebsite: async () => "https://found.example/",
  });
  const result = await scraper.enrich(business());
  assert.equal(result.ok, true);
  assert.equal(result.fetchedUrl, "https://found.example/");
});

test("findSecondaryLink skips mailto/tel and resolves relative hrefs", () => {
  const page =
    '<a href="mailto:x@y.z">mail</a><a href="tel:123">tel</a>' +
    '<a href="/services/plumbing">Services</a>';
  assert.equal(
    findSecondaryLink(page, "https://a.example/"),
    "https://a.example/services/plumbing",
  );
  assert.equal(findSecondaryLink('<a href="/contact">c</a>', "https://a.example/"), undefined);
});

test("extractMailto finds the first address", () => {
  assert.equal(extractMailto('<a href="mailto:info@biz.example?subject=hi">x</a>'), "info@biz.example");
  assert.equal(extractMailto("<p>no links</p>"), undefined);
});
