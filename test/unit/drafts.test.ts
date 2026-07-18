import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDraftWriter, slugify } from "../../src/output/drafts.ts";
import type { Business, Enrichment, PersonalizedEmail } from "../../src/types.ts";
import { loadConfig } from "../../src/config.ts";

function business(name: string): Business {
  return { placeId: "p1", name, address: "1 Test St", types: [], reviewSnippets: [] };
}

const email: PersonalizedEmail = {
  subject: "Quick idea",
  bodyText: "Hello there",
  personalized: false,
  fallbackReason: "personalization disabled",
};

function makeConfig() {
  const outputDir = mkdtempSync(join(tmpdir(), "pi-outreach-drafts-"));
  return { config: { ...loadConfig({ GOOGLE_PLACES_API_KEY: "k" }), outputDir }, outputDir };
}

test("slugify normalizes names", () => {
  assert.equal(slugify("Alpha Plumbing & Gas Pty. Ltd."), "alpha-plumbing-gas-pty-ltd");
  assert.equal(slugify("  ---  "), "business");
});

test("dry-run writes .eml + .md under a timestamped run dir", async () => {
  const { config } = makeConfig();
  const writer = createDraftWriter(config, { now: () => new Date("2025-01-02T03:04:05").getTime() });
  const record = await writer.write(business("Alpha Plumbing"), email, undefined, "dry-run");

  assert.equal(record.mode, "dry-run");
  assert.ok(record.location.endsWith("alpha-plumbing.eml"));
  const runDir = writer.getOutputDir();
  assert.ok(runDir);
  const files = readdirSync(runDir).sort();
  assert.deepEqual(files, ["alpha-plumbing.eml", "alpha-plumbing.md"]);

  const md = readFileSync(join(runDir, "alpha-plumbing.md"), "utf8");
  assert.ok(md.includes("# Draft — Alpha Plumbing"));
  assert.ok(md.includes("Personalized: no — personalization disabled"));
  assert.ok(md.includes("Quick idea"));
  assert.ok(md.includes("Hello there"));
});

test("duplicate business names get de-duplicated slugs", async () => {
  const { config } = makeConfig();
  const writer = createDraftWriter(config);
  const first = await writer.write(business("Same Name"), email, undefined, "dry-run");
  const second = await writer.write(business("Same Name"), email, undefined, "dry-run");
  assert.ok(first.location.endsWith("same-name.eml"));
  assert.ok(second.location.endsWith("same-name-2.eml"));
});

test("scraped contact email lands in the eml To header", async () => {
  const { config } = makeConfig();
  const writer = createDraftWriter(config);
  const enrichment: Enrichment = { ok: true, siteText: "x", contactEmail: "info@same.example" };
  const record = await writer.write(business("With Contact"), email, enrichment, "dry-run");
  const eml = readFileSync(record.location, "utf8");
  assert.ok(eml.includes("To: info@same.example\r\n"));
});

test("outlook mode delegates to the graph client", async () => {
  const { config } = makeConfig();
  const seen: Array<{ subject: string; to?: string }> = [];
  const graph = {
    ensureAuth: async () => ({ ok: true }),
    createDraft: async (draftEmail: PersonalizedEmail, to?: string) => {
      seen.push({ subject: draftEmail.subject, to });
      return { id: "m1", webLink: "https://outlook.example/m1" };
    },
  };
  const writer = createDraftWriter(config, { graph });
  const enrichment: Enrichment = { ok: true, siteText: "x", contactEmail: "c@x.example" };
  const record = await writer.write(business("Alpha"), email, enrichment, "outlook");
  assert.equal(record.mode, "outlook");
  assert.equal(record.location, "https://outlook.example/m1");
  assert.deepEqual(seen, [{ subject: "Quick idea", to: "c@x.example" }]);
  assert.equal(writer.getOutputDir(), undefined);
});

test("outlook mode without a graph client throws", async () => {
  const { config } = makeConfig();
  const writer = createDraftWriter(config);
  await assert.rejects(writer.write(business("Alpha"), email, undefined, "outlook"), /Graph client/);
});
