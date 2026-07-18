import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGraphClient } from "../../src/clients/graph.ts";
import { HttpError } from "../../src/util/http.ts";
import { RateLimiter } from "../../src/util/rate-limiter.ts";
import { createMockFetch, noSleep, type MockRoute } from "../helpers/mock-fetch.ts";
import { loadConfig } from "../../src/config.ts";
import type { PersonalizedEmail } from "../../src/types.ts";

const config = loadConfig({ GOOGLE_PLACES_API_KEY: "k", MS_CLIENT_ID: "client-1" });

const email: PersonalizedEmail = { subject: "Hello", bodyText: "Body text", personalized: true };

function tmpTokenPath(): string {
  return join(mkdtempSync(join(tmpdir(), "pi-outreach-graph-")), "tokens.json");
}

function makeClient(routes: MockRoute[], tokenCachePath: string, now?: () => number, sleep?: (ms: number) => Promise<void>) {
  const mock = createMockFetch(routes);
  const client = createGraphClient(config, {
    fetchFn: mock.fetchFn,
    sleep: sleep ?? noSleep,
    now,
    tokenCachePath,
    limiter: new RateLimiter(0, 1, { sleep: noSleep }),
  });
  return { mock, client };
}

test("valid cached token short-circuits auth with zero requests", async () => {
  const tokenPath = tmpTokenPath();
  writeFileSync(tokenPath, JSON.stringify({ accessToken: "tok", expiresAt: Date.now() + 3_600_000 }));
  const { mock, client } = makeClient([], tokenPath);
  const auth = await client.ensureAuth();
  assert.equal(auth.ok, true);
  assert.equal(mock.calls.length, 0);
});

test("expired token with refresh token refreshes silently (no device code)", async () => {
  const tokenPath = tmpTokenPath();
  writeFileSync(
    tokenPath,
    JSON.stringify({ accessToken: "old", refreshToken: "r1", expiresAt: Date.now() - 1000 }),
  );
  const { mock, client } = makeClient(
    [
      {
        match: "oauth2/v2.0/token",
        json: { access_token: "new-tok", refresh_token: "r2", expires_in: 3600 },
      },
    ],
    tokenPath,
  );
  const auth = await client.ensureAuth();
  assert.equal(auth.ok, true);
  assert.equal(mock.calls.length, 1);
  assert.ok(mock.calls[0].body?.includes("grant_type=refresh_token"));
  assert.equal(mock.callsTo("devicecode").length, 0);
  const saved = JSON.parse(readFileSync(tokenPath, "utf8"));
  assert.equal(saved.accessToken, "new-tok");
  assert.equal(saved.refreshToken, "r2");
});

test("device code flow: authorization_pending then success", async () => {
  const tokenPath = tmpTokenPath();
  const { mock, client } = makeClient(
    [
      {
        match: "oauth2/v2.0/devicecode",
        json: {
          device_code: "dev-1",
          user_code: "ABC123",
          verification_uri: "https://microsoft.com/devicelogin",
          interval: 0,
          expires_in: 900,
        },
      },
      { match: "oauth2/v2.0/token", status: 400, json: { error: "authorization_pending" }, times: 2 },
      { match: "oauth2/v2.0/token", json: { access_token: "tok", refresh_token: "r", expires_in: 3600 } },
    ],
    tokenPath,
  );
  const prompts: string[] = [];
  const auth = await client.ensureAuth(undefined, (code, uri) => prompts.push(`${code} ${uri}`));
  assert.equal(auth.ok, true);
  assert.deepEqual(prompts, ["ABC123 https://microsoft.com/devicelogin"]);
  assert.equal(mock.callsTo("oauth2/v2.0/token").length, 3);
  assert.ok(existsSync(tokenPath));
  assert.ok(mock.calls[1].body?.includes("urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code"));
});

test("device code flow: authorization_declined fails auth", async () => {
  const tokenPath = tmpTokenPath();
  const { client } = makeClient(
    [
      {
        match: "oauth2/v2.0/devicecode",
        json: { device_code: "d", user_code: "U", verification_uri: "https://m/d", interval: 0, expires_in: 900 },
      },
      { match: "oauth2/v2.0/token", status: 400, json: { error: "authorization_declined" } },
    ],
    tokenPath,
  );
  const auth = await client.ensureAuth();
  assert.equal(auth.ok, false);
  assert.ok(auth.reason?.includes("authorization_declined"));
});

test("device code flow: polling past the cap times out", async () => {
  const tokenPath = tmpTokenPath();
  let t = 1_000_000;
  const { client } = makeClient(
    [
      {
        match: "oauth2/v2.0/devicecode",
        json: { device_code: "d", user_code: "U", verification_uri: "https://m/d", interval: 5, expires_in: 900 },
      },
      { match: "oauth2/v2.0/token", status: 400, json: { error: "authorization_pending" } },
    ],
    tokenPath,
    () => t,
    async (ms: number) => {
      t += Math.max(ms, 1);
    },
  );
  const auth = await client.ensureAuth();
  assert.equal(auth.ok, false);
  assert.ok(auth.reason?.includes("timed out"));
});

test("slow_down increases the polling interval", async () => {
  const tokenPath = tmpTokenPath();
  const sleeps: number[] = [];
  const { client } = makeClient(
    [
      {
        match: "oauth2/v2.0/devicecode",
        json: { device_code: "d", user_code: "U", verification_uri: "https://m/d", interval: 1, expires_in: 900 },
      },
      { match: "oauth2/v2.0/token", status: 400, json: { error: "slow_down" }, times: 1 },
      { match: "oauth2/v2.0/token", json: { access_token: "tok", expires_in: 3600 } },
    ],
    tokenPath,
    undefined,
    async (ms: number) => {
      sleeps.push(ms);
    },
  );
  const auth = await client.ensureAuth();
  assert.equal(auth.ok, true);
  assert.deepEqual(sleeps, [1000, 6000]);
});

test("createDraft posts to /me/messages with subject, text body, and recipients", async () => {
  const tokenPath = tmpTokenPath();
  writeFileSync(tokenPath, JSON.stringify({ accessToken: "tok", expiresAt: Date.now() + 3_600_000 }));
  const { mock, client } = makeClient(
    [{ match: "graph.microsoft.com/v1.0/me/messages", status: 201, json: { id: "m1", webLink: "https://outlook.example/m1" } }],
    tokenPath,
  );
  await client.ensureAuth();
  const created = await client.createDraft(email, "found@biz.example");
  assert.equal(created.webLink, "https://outlook.example/m1");
  const call = mock.calls[0];
  assert.equal(call.method, "POST");
  assert.equal(call.headers.authorization, "Bearer tok");
  const body = JSON.parse(call.body ?? "{}");
  assert.equal(body.subject, "Hello");
  assert.deepEqual(body.body, { contentType: "Text", content: "Body text" });
  assert.deepEqual(body.toRecipients, [{ emailAddress: { address: "found@biz.example" } }]);
});

test("createDraft with no contact leaves toRecipients empty", async () => {
  const tokenPath = tmpTokenPath();
  writeFileSync(tokenPath, JSON.stringify({ accessToken: "tok", expiresAt: Date.now() + 3_600_000 }));
  const { mock, client } = makeClient(
    [{ match: "me/messages", status: 201, json: { id: "m1" } }],
    tokenPath,
  );
  await client.ensureAuth();
  const created = await client.createDraft(email, undefined);
  assert.equal(created.id, "m1");
  const body = JSON.parse(mock.calls[0].body ?? "{}");
  assert.deepEqual(body.toRecipients, []);
});

test("createDraft surfaces 401 as HttpError for the pipeline to downgrade", async () => {
  const tokenPath = tmpTokenPath();
  writeFileSync(tokenPath, JSON.stringify({ accessToken: "tok", expiresAt: Date.now() + 3_600_000 }));
  const { client } = makeClient([{ match: "me/messages", status: 401, text: "unauthorized" }], tokenPath);
  await client.ensureAuth();
  await assert.rejects(
    client.createDraft(email, undefined),
    (error: unknown) => error instanceof HttpError && error.status === 401,
  );
});
