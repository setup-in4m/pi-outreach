import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir, platform } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import piOutreach from "../../src/extension.ts";

/**
 * QA-02 (second half): the registered tool's execute path must return
 * isError results — never crash — for config and pipeline failures.
 * The extension is exercised directly through a stubbed ExtensionAPI; both
 * failure paths below throw before any network call is attempted.
 */

interface ToolResult {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}

interface RegisteredTool {
  name: string;
  execute: (
    toolCallId: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: ((update: unknown) => void) | undefined,
    ctx: unknown,
  ) => Promise<ToolResult>;
}

interface RegisteredCommand {
  name: string;
  handler: (args: string, ctx: unknown) => Promise<void>;
}

function loadOutreach(): { tools: RegisteredTool[]; commands: RegisteredCommand[] } {
  const tools: RegisteredTool[] = [];
  const commands: RegisteredCommand[] = [];
  const pi = {
    registerTool: (tool: unknown) => tools.push(tool as RegisteredTool),
    registerCommand: (name: string, opts: { handler: (args: string, ctx: unknown) => Promise<void> }) =>
      commands.push({ name, handler: opts.handler }),
    sendUserMessage: () => {},
  } as unknown as ExtensionAPI;
  piOutreach(pi);
  assert.equal(tools.length, 1);
  return { tools, commands };
}

const ctxStub = { ui: { notify: () => {} } } as unknown;

/** Env vars loadConfig reads; cleared before each scenario and restored after. */
const ENV_KEYS = [
  "GOOGLE_PLACES_API_KEY",
  "DEEPSEEK_API_KEY",
  "DEEPSEEK_MODEL",
  "DEEPSEEK_BASE_URL",
  "BRAVE_API_KEY",
  "TAVILY_API_KEY",
  "OUTREACH_SEARCH_PROVIDER",
  "MS_CLIENT_ID",
  "MS_TENANT_ID",
  "OUTREACH_DRY_RUN",
  "OUTREACH_OUTPUT_DIR",
  "OUTREACH_TEMPLATE",
  "OUTREACH_MAX_RESULTS_CAP",
];

async function withEnv<T>(env: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const saved = ENV_KEYS.map((key) => [key, process.env[key]] as const);
  // Redirect HOME/USERPROFILE to temp dir so readConfigFile() doesn't
  // pick up real config files from the developer's machine.
  const tmpDir = mkdtempSync(join(tmpdir(), "pi-outreach-test-"));
  const homeKey = platform() === "win32" ? "USERPROFILE" : "HOME";
  const savedHome = process.env[homeKey];
  process.env[homeKey] = tmpDir;

  for (const key of ENV_KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(env)) process.env[key] = value;
  try {
    return await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (savedHome === undefined) delete process.env[homeKey];
    else process.env[homeKey] = savedHome;
    try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* cleanup best-effort */ }
  }
}

test("extension registers the outreach_draft tool and /outreach + /outreach-setup commands", () => {
  const { tools, commands } = loadOutreach();
  assert.equal(tools[0].name, "outreach_draft");
  const names = commands.map((c) => c.name).sort();
  assert.deepEqual(names, ["outreach", "outreach-setup", "outreach-template"]);
});

test("QA-02: missing GOOGLE_PLACES_API_KEY → tool returns isError result, not a crash", async () => {
  await withEnv({}, async () => {
    const { tools } = loadOutreach();
    const result = await tools[0].execute(
      "t1",
      { query: "plumbers in Brisbane Australia" },
      undefined,
      undefined,
      ctxStub,
    );
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Configuration error/);
    assert.match(result.content[0].text, /GOOGLE_PLACES_API_KEY|outreach-setup/);
  });
});

test("pipeline throw → tool returns redacted isError result", async () => {
  const sentinel = "TESTKEY_EXT_PLACES_123";
  await withEnv({ GOOGLE_PLACES_API_KEY: sentinel, OUTREACH_DRY_RUN: "1" }, async () => {
    const { tools } = loadOutreach();
    // template_path does not exist → runOutreach throws before any network call;
    // the path embeds the secret so the error message must come back masked.
    const result = await tools[0].execute(
      "t1",
      { query: "plumbers", template_path: `./no-such-dir/${sentinel}/template.md` },
      undefined,
      undefined,
      ctxStub,
    );
    assert.equal(result.isError, true);
    const text = result.content[0].text;
    assert.match(text, /Outreach run failed/);
    assert.match(text, /Template not found/);
    assert.ok(!text.includes(sentinel), "secret leaked into tool error output");
    assert.ok(text.includes("***"));
  });
});

test("/outreach-setup command has a handler that runs without crashing", async () => {
  const { commands } = loadOutreach();
  const setup = commands.find((c) => c.name === "outreach-setup");
  assert.ok(setup, "outreach-setup command registered");
  // Handler expects ctx.ui.input; stub returns empty string (cancel-on-empty).
  const ctx = { ui: { notify: () => {}, input: async () => "" } };
  // Should not throw — empty inputs keep existing values.
  await setup.handler("", ctx as unknown);
});
