import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadTemplate, parseTemplate, renderTemplate } from "../../src/personalize/template.ts";
import { ConfigError } from "../../src/util/errors.ts";
import { loadConfig } from "../../src/config.ts";

const baseConfig = () => loadConfig({ GOOGLE_PLACES_API_KEY: "k" });

test("parseTemplate splits Subject line from body and strips HTML comments", () => {
  const template = parseTemplate(
    "Subject: Hello {{businessName}}\n<!-- guidance -->\n\nBody line one\nBody line two\n",
    "test",
  );
  assert.equal(template.subject, "Hello {{businessName}}");
  assert.equal(template.body, "Body line one\nBody line two");
  assert.ok(!template.body.includes("guidance"));
});

test("template without Subject line throws ConfigError", () => {
  assert.throws(
    () => parseTemplate("no subject here\nbody", "bad.md"),
    (error: unknown) => error instanceof ConfigError && /Subject:/.test(error.message),
  );
});

test("renderTemplate substitutes vars and reports unresolved placeholders", () => {
  const template = parseTemplate(
    "Subject: For {{businessName}}\n\nHi {{businessName}}, from {{senderName}}",
    "test",
  );
  const rendered = renderTemplate(template, { businessName: "Alpha" });
  assert.equal(rendered.subject, "For Alpha");
  assert.equal(rendered.body, "Hi Alpha, from {{senderName}}");
  assert.deepEqual(rendered.unresolved, ["senderName"]);
});

test("resolution order: explicit param > env > cwd > bundled", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-outreach-tpl-"));
  const explicitPath = join(dir, "explicit.md");
  const envPath = join(dir, "env.md");
  const cwdDir = mkdtempSync(join(tmpdir(), "pi-outreach-cwd-"));
  writeFileSync(explicitPath, "Subject: explicit\n\nexplicit body");
  writeFileSync(envPath, "Subject: env\n\nenv body");
  writeFileSync(join(cwdDir, "outreach-template.md"), "Subject: cwd\n\ncwd body");

  const configWithEnv = { ...baseConfig(), templatePath: envPath };

  // explicit wins over env + cwd
  assert.equal(loadTemplate(configWithEnv, explicitPath, cwdDir).subject, "explicit");
  // env wins over cwd
  assert.equal(loadTemplate(configWithEnv, undefined, cwdDir).subject, "env");
  // cwd wins over bundled
  assert.equal(loadTemplate(baseConfig(), undefined, cwdDir).subject, "cwd");
});

test("falls back to the bundled default template", () => {
  const emptyCwd = mkdtempSync(join(tmpdir(), "pi-outreach-empty-"));
  const template = loadTemplate(baseConfig(), undefined, emptyCwd);
  assert.ok(template.subject.includes("{{businessName}}"));
  assert.ok(template.body.includes("{{senderName}}"));
  assert.ok(template.source.endsWith("outreach-template.md"));
});

test("missing explicit template path throws ConfigError", () => {
  assert.throws(
    () => loadTemplate(baseConfig(), "does-not-exist.md"),
    (error: unknown) => error instanceof ConfigError && /template_path/.test(error.message),
  );
  assert.throws(
    () => loadTemplate({ ...baseConfig(), templatePath: "also-missing.md" }),
    (error: unknown) => error instanceof ConfigError && /OUTREACH_TEMPLATE/.test(error.message),
  );
});
