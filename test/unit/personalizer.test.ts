import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildMessages,
  createPersonalizer,
  tryParseEmailJson,
} from "../../src/personalize/personalizer.ts";
import { createDeepSeekClient, type ChatMessage } from "../../src/clients/deepseek.ts";
import { parseTemplate } from "../../src/personalize/template.ts";
import { HttpError } from "../../src/util/http.ts";
import { RateLimiter } from "../../src/util/rate-limiter.ts";
import type { Business, Enrichment } from "../../src/types.ts";
import { createMockFetch, noSleep } from "../helpers/mock-fetch.ts";
import { loadConfig } from "../../src/config.ts";

const template = parseTemplate("Subject: Hi {{businessName}}\n\nBody for {{businessName}}", "test");

function business(name = "Alpha Plumbing"): Business {
  return {
    placeId: "p1",
    name,
    address: "1 Test St",
    types: ["plumber"],
    reviewSnippets: ["Great work"],
  };
}

const enrichment: Enrichment = { ok: true, siteText: "We fix pipes.", fetchedUrl: "https://a.example" };

function fakeClient(responses: Array<string | Error>) {
  let index = 0;
  const calls: ChatMessage[][] = [];
  return {
    calls,
    chat: async (messages: ChatMessage[]) => {
      calls.push(messages);
      const next = responses[Math.min(index, responses.length - 1)];
      index++;
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

test("tryParseEmailJson handles plain, fenced, and prose-wrapped JSON", () => {
  assert.deepEqual(tryParseEmailJson('{"subject":"s","body":"b"}'), { subject: "s", body: "b" });
  assert.deepEqual(tryParseEmailJson('```json\n{"subject":"s","body":"b"}\n```'), {
    subject: "s",
    body: "b",
  });
  assert.deepEqual(tryParseEmailJson('Sure! {"subject":"s","body":"b"} hope that helps'), {
    subject: "s",
    body: "b",
  });
  assert.equal(tryParseEmailJson("not json at all"), undefined);
  assert.equal(tryParseEmailJson('{"subject":"","body":"b"}'), undefined);
});

test("valid JSON response produces a personalized email", async () => {
  const client = fakeClient(['{"subject":"Custom S","body":"Custom B"}']);
  const personalizer = createPersonalizer({ deepseek: client });
  const email = await personalizer.personalize(business(), enrichment, template);
  assert.equal(email.personalized, true);
  assert.equal(email.subject, "Custom S");
  assert.equal(email.bodyText, "Custom B");
  assert.equal(client.calls.length, 1);
});

test("malformed JSON triggers one repair reattempt, then succeeds", async () => {
  const client = fakeClient(["gibberish", '{"subject":"S2","body":"B2"}']);
  const personalizer = createPersonalizer({ deepseek: client });
  const email = await personalizer.personalize(business(), enrichment, template);
  assert.equal(email.personalized, true);
  assert.equal(email.subject, "S2");
  assert.equal(client.calls.length, 2);
});

test("QA-06b: malformed JSON twice falls back to raw template with reason", async () => {
  const client = fakeClient(["gibberish", "still gibberish"]);
  const personalizer = createPersonalizer({ deepseek: client });
  const email = await personalizer.personalize(business(), enrichment, template);
  assert.equal(email.personalized, false);
  assert.ok(email.fallbackReason?.includes("invalid response"));
  assert.equal(email.subject, "Hi Alpha Plumbing");
  assert.equal(email.bodyText, "Body for Alpha Plumbing");
  assert.equal(client.calls.length, 2);
});

test("QA-06a: DeepSeek 500s exhaust retries (3 attempts) then fall back", async () => {
  const mock = createMockFetch([{ match: "api.deepseek.com", status: 500, text: "server error" }]);
  const config = loadConfig({ GOOGLE_PLACES_API_KEY: "k", DEEPSEEK_API_KEY: "ds" });
  const client = createDeepSeekClient(config, {
    fetchFn: mock.fetchFn,
    sleep: noSleep,
    limiter: new RateLimiter(0, 1, { sleep: noSleep }),
  });
  const personalizer = createPersonalizer({ deepseek: client });
  const email = await personalizer.personalize(business(), enrichment, template);
  assert.equal(email.personalized, false);
  assert.ok(email.fallbackReason?.includes("api error"));
  assert.equal(mock.calls.length, 3);
});

test("QA-07: 401 disables further DeepSeek calls for the run, warns once", async () => {
  const warnings: string[] = [];
  const client = fakeClient([new HttpError("HTTP 401 from deepseek", 401)]);
  const personalizer = createPersonalizer({ deepseek: client, onWarn: (m) => warnings.push(m) });

  const first = await personalizer.personalize(business("One"), enrichment, template);
  const second = await personalizer.personalize(business("Two"), enrichment, template);
  const third = await personalizer.personalize(business("Three"), enrichment, template);

  assert.equal(client.calls.length, 1);
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].includes("invalid DeepSeek API key"));
  for (const email of [first, second, third]) {
    assert.equal(email.personalized, false);
    assert.ok(email.fallbackReason?.includes("invalid DeepSeek API key"));
  }
});

test("QA-03: no DeepSeek client at all goes straight to fallback (no calls)", async () => {
  const personalizer = createPersonalizer({});
  const email = await personalizer.personalize(business(), enrichment, template);
  assert.equal(email.personalized, false);
  assert.ok(email.fallbackReason?.includes("personalization disabled"));
  assert.equal(email.bodyText, "Body for Alpha Plumbing");
});

test("buildMessages includes business context and caps site text", async () => {
  const bigEnrichment: Enrichment = { ok: true, siteText: "z".repeat(10_000) };
  const sysPrompt = "You are an email rewriting assistant.";
  const messages = buildMessages(business(), bigEnrichment, template, sysPrompt);
  assert.equal(messages[0].role, "system");
  assert.ok(messages[0].content.includes("email rewriting assistant"));
  assert.ok(messages[1].content.includes("Alpha Plumbing"));
  assert.ok(messages[1].content.includes("Great work"));
  const marker = messages[1].content.indexOf("Business context (JSON):");
  const contextJson = messages[1].content.slice(messages[1].content.indexOf("{", marker));
  const parsed = JSON.parse(contextJson) as { websiteText: string };
  assert.equal(parsed.websiteText.length, 4000);
});
