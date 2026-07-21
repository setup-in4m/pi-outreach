import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, platform } from "node:os";
import { join } from "node:path";

// The store uses the real filesystem path derived from HOME/USERPROFILE.
// This test saves + restores HOME so the store reads/writes to a temp dir.

const savedEnv: Record<string, string | undefined> = {};
const homeKey = platform() === "win32" ? "USERPROFILE" : "HOME";
let tmpDir: string;

function setupTempHome() {
  savedEnv[homeKey] = process.env[homeKey];
  tmpDir = mkdtempSync(join(tmpdir(), "pi-outreach-ts-"));
  process.env[homeKey] = tmpDir;
}

function restoreHome() {
  if (savedEnv[homeKey] === undefined) delete process.env[homeKey];
  else process.env[homeKey] = savedEnv[homeKey];
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
}

// We must dynamically import after HOME is set because the module reads HOME at load time
// to compute store paths. Actually — the store functions compute the path at call time
// by reading process.env, so dynamic import is NOT needed. We can import statically.

import {
  readTemplateFile,
  writeTemplateFile,
  hasTemplateFile,
  readSystemPromptFile,
  writeSystemPromptFile,
  hasSystemPromptFile,
  DEFAULT_SYSTEM_PROMPT,
} from "../../src/template-store.ts";

test.beforeEach(() => setupTempHome());
test.afterEach(() => restoreHome());

test("template file round-trip: write → has → read", () => {
  assert.equal(hasTemplateFile(), false);
  assert.equal(readTemplateFile(), undefined);

  writeTemplateFile("Subject: Test\n\nBody content");
  assert.equal(hasTemplateFile(), true);
  assert.equal(readTemplateFile(), "Subject: Test\n\nBody content");
});

test("template file: overwrite replaces content", () => {
  writeTemplateFile("Subject: Old\n\nOld body");
  writeTemplateFile("Subject: New\n\nNew body");
  assert.equal(readTemplateFile(), "Subject: New\n\nNew body");
});

test("system prompt file round-trip: write → has → read", () => {
  assert.equal(hasSystemPromptFile(), false);
  assert.equal(readSystemPromptFile(), undefined);

  writeSystemPromptFile("Custom prompt v2");
  assert.equal(hasSystemPromptFile(), true);
  assert.equal(readSystemPromptFile(), "Custom prompt v2");
});

test("DEFAULT_SYSTEM_PROMPT is a non-empty string", () => {
  assert.ok(DEFAULT_SYSTEM_PROMPT.length > 50);
  assert.ok(DEFAULT_SYSTEM_PROMPT.includes("JSON"));
});
