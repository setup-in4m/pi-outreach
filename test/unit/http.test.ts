import { test } from "node:test";
import assert from "node:assert/strict";
import { HttpError, httpJson } from "../../src/util/http.ts";
import { createMockFetch } from "../helpers/mock-fetch.ts";

function sleepRecorder() {
  const sleeps: number[] = [];
  return {
    sleeps,
    sleep: async (ms: number) => {
      sleeps.push(ms);
    },
  };
}

test("retries on 5xx with exponential backoff, then succeeds (3 attempts)", async () => {
  const mock = createMockFetch([
    { match: "api.test", status: 500, text: "boom", times: 2 },
    { match: "api.test", json: { ok: true } },
  ]);
  const { sleeps, sleep } = sleepRecorder();
  const res = await httpJson<{ ok: boolean }>({
    url: "https://api.test/x",
    fetchFn: mock.fetchFn,
    sleep,
    random: () => 0,
  });
  assert.equal(res.data.ok, true);
  assert.equal(mock.calls.length, 3);
  assert.deepEqual(sleeps, [500, 1000]);
});

test("does not retry non-429 4xx", async () => {
  const mock = createMockFetch([{ match: "api.test", status: 400, text: "bad request" }]);
  await assert.rejects(
    httpJson({ url: "https://api.test/x", fetchFn: mock.fetchFn }),
    (error: unknown) => error instanceof HttpError && error.status === 400,
  );
  assert.equal(mock.calls.length, 1);
});

test("retries 429 honoring Retry-After header", async () => {
  const mock = createMockFetch([
    { match: "api.test", status: 429, headers: { "retry-after": "2" }, text: "slow down", times: 1 },
    { match: "api.test", json: { ok: 1 } },
  ]);
  const { sleeps, sleep } = sleepRecorder();
  const res = await httpJson({ url: "https://api.test/x", fetchFn: mock.fetchFn, sleep, random: () => 0 });
  assert.equal(res.status, 200);
  assert.deepEqual(sleeps, [2000]);
  assert.equal(mock.calls.length, 2);
});

test("retries network errors and eventually throws after 3 attempts", async () => {
  const mock = createMockFetch([{ match: "api.test", error: new TypeError("fetch failed") }]);
  const { sleeps, sleep } = sleepRecorder();
  await assert.rejects(
    httpJson({ url: "https://api.test/x", fetchFn: mock.fetchFn, sleep, random: () => 0 }),
    (error: unknown) => error instanceof HttpError && /network error/.test(error.message),
  );
  assert.equal(mock.calls.length, 3);
  assert.equal(sleeps.length, 2);
});

test("exhausted 5xx retries throw the last HttpError", async () => {
  const mock = createMockFetch([{ match: "api.test", status: 503, text: "unavailable" }]);
  const { sleep } = sleepRecorder();
  await assert.rejects(
    httpJson({ url: "https://api.test/x", fetchFn: mock.fetchFn, sleep, random: () => 0 }),
    (error: unknown) => error instanceof HttpError && error.status === 503,
  );
  assert.equal(mock.calls.length, 3);
});

test("JSON body sets content-type and POST default", async () => {
  const mock = createMockFetch([{ match: "api.test", json: {} }]);
  await httpJson({ url: "https://api.test/x", body: { a: 1 }, fetchFn: mock.fetchFn });
  const call = mock.calls[0];
  assert.equal(call.method, "POST");
  assert.equal(call.headers["content-type"], "application/json");
  assert.equal(call.body, '{"a":1}');
});

test("URLSearchParams body is form-encoded", async () => {
  const mock = createMockFetch([{ match: "api.test", json: {} }]);
  await httpJson({
    url: "https://api.test/x",
    body: new URLSearchParams({ a: "1", b: "two words" }),
    fetchFn: mock.fetchFn,
  });
  const call = mock.calls[0];
  assert.equal(call.headers["content-type"], "application/x-www-form-urlencoded");
  assert.equal(call.body, "a=1&b=two+words");
});

test("no body defaults to GET", async () => {
  const mock = createMockFetch([{ match: "api.test", json: {} }]);
  await httpJson({ url: "https://api.test/x", fetchFn: mock.fetchFn });
  assert.equal(mock.calls[0].method, "GET");
});

test("allowStatuses returns parsed body instead of throwing", async () => {
  const mock = createMockFetch([
    { match: "api.test", status: 400, json: { error: "authorization_pending" } },
  ]);
  const res = await httpJson<{ error: string }>({
    url: "https://api.test/x",
    fetchFn: mock.fetchFn,
    allowStatuses: [400],
  });
  assert.equal(res.status, 400);
  assert.equal(res.data.error, "authorization_pending");
  assert.equal(mock.calls.length, 1);
});

test("pre-aborted signal rejects before any fetch", async () => {
  const mock = createMockFetch([{ match: "api.test", json: {} }]);
  const controller = new AbortController();
  controller.abort(new Error("user cancelled"));
  await assert.rejects(
    httpJson({ url: "https://api.test/x", fetchFn: mock.fetchFn, signal: controller.signal }),
    /user cancelled/,
  );
  assert.equal(mock.calls.length, 0);
});

test("per-attempt timeout fires on a hanging fetch (headers never arrive)", async () => {
  const mock = createMockFetch([{ match: "api.test", hang: true }]);
  await assert.rejects(
    httpJson({ url: "https://api.test/x", fetchFn: mock.fetchFn, timeoutMs: 20, retries: 0 }),
    (error: unknown) => error instanceof HttpError && /timed out after 20 ms/.test(error.message),
  );
  assert.equal(mock.calls.length, 1);
});

test("stalled body read after headers hits the per-attempt timeout instead of hanging", async () => {
  const mock = createMockFetch([{ match: "api.test", hangBody: true, text: '{"partial":' }]);
  await assert.rejects(
    httpJson({ url: "https://api.test/x", fetchFn: mock.fetchFn, timeoutMs: 20, retries: 0 }),
    (error: unknown) => error instanceof HttpError && /timed out after 20 ms/.test(error.message),
  );
  assert.equal(mock.calls.length, 1);
});

test("external abort cancels a stalled body read and is not retried", async () => {
  const mock = createMockFetch([{ match: "api.test", hangBody: true }]);
  const controller = new AbortController();
  setTimeout(() => controller.abort(new Error("user cancelled")), 10);
  await assert.rejects(
    httpJson({ url: "https://api.test/x", fetchFn: mock.fetchFn, signal: controller.signal }),
    /user cancelled/,
  );
  assert.equal(mock.calls.length, 1);
});
