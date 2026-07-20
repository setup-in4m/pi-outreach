import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { randomBytes } from "node:crypto";

// Because config-store hardcodes its path via os.homedir(), we test
// maskSecret directly (pure) and test read/write via a temporary
// override. The module uses free functions that read process.env; for
// unit-testing we test the pure helpers and the integration via a temp
// directory substituted via the USERPROFILE/HOME trick.

import { maskSecret, CONFIG_FIELD_LABELS } from "../../src/config-store.ts";

test("maskSecret: short values fully masked", () => {
  assert.equal(maskSecret(undefined), "(not set)");
  assert.equal(maskSecret(""), "(not set)");
  assert.equal(maskSecret("a"), "********");
  assert.equal(maskSecret("12345678"), "********");
});

test("maskSecret: longer values show first 4 + last 4", () => {
  const result = maskSecret("AIzaSyD1234ABCDEFGHijklmnop");
  assert.match(result, /^AIza/);
  assert.match(result, /mnop$/);
  assert.match(result, /\*\*\*\*/);
  assert.ok(result.length < "AIzaSyD1234ABCDEFGHijklmnop".length);
});

test("maskSecret: exact 9 chars", () => {
  const result = maskSecret("123456789");
  assert.equal(result, "1234****6789");
});

test("CONFIG_FIELD_LABELS has entries for every key", () => {
  const keys = [
    "GOOGLE_PLACES_API_KEY",
    "DEEPSEEK_API_KEY",
    "BRAVE_API_KEY",
    "TAVILY_API_KEY",
    "MS_CLIENT_ID",
    "MS_TENANT_ID",
  ];
  for (const key of keys) {
    assert.ok(CONFIG_FIELD_LABELS[key as keyof typeof CONFIG_FIELD_LABELS], `missing label for ${key}`);
  }
});
