/**
 * Live smoke test: runs the full outreach pipeline against real services.
 * Usage: node --experimental-strip-types test/live.ts "plumbers in Brisbane"
 */
import { loadConfig } from "../src/config.ts";
import { readConfigFile } from "../src/config-store.ts";
import { createPlacesClient } from "../src/clients/places.ts";
import { createSearchClient } from "../src/clients/search.ts";
import { createDeepSeekClient } from "../src/clients/deepseek.ts";
import { createScraper } from "../src/enrich/scraper.ts";
import { createJinaClient } from "../src/enrich/jina.ts";
import { createPersonalizer } from "../src/personalize/personalizer.ts";
import { createDraftWriter } from "../src/output/drafts.ts";
import { runOutreach, formatReport } from "../src/pipeline.ts";
import { readSystemPromptFile, DEFAULT_SYSTEM_PROMPT } from "../src/template-store.ts";

const query = process.argv[2] || "plumbers in Brisbane Australia";
const maxResults = parseInt(process.argv[3] || "3", 10);

const config = loadConfig(process.env, readConfigFile());
console.log("Config loaded:", {
  hasPlaces: !!config.googlePlacesApiKey,
  hasDeepseek: !!config.deepseekApiKey,
  hasJina: !!config.jinaApiKey,
  searchProvider: config.searchProvider,
  dryRun: true,
  warnings: config.warnings,
});

const deps = {
  places: createPlacesClient(config),
  scraper: createScraper({
    jina: createJinaClient(config),
  }),
  personalizer: createPersonalizer({
    deepseek: config.deepseekApiKey ? createDeepSeekClient(config) : undefined,
    systemPrompt: readSystemPromptFile() ?? DEFAULT_SYSTEM_PROMPT,
    onWarn: (m: string) => console.log("  ⚠", m),
  }),
  draftWriter: createDraftWriter(config),
};

console.log(`\nRunning: "${query}" (max ${maxResults})\n`);

const start = Date.now();
const report = await runOutreach(
  { query, maxResults, dryRun: true },
  config,
  deps,
  undefined,
  (msg: string) => console.log("  ", msg),
);

console.log("\n" + formatReport(report));

// Print actual email bodies
for (const outcome of report.outcomes) {
  if (outcome.draftLocation) {
    const { readFileSync } = await import("node:fs");
    const mdPath = outcome.draftLocation.replace(/\.eml$/, ".md");
    try {
      const md = readFileSync(mdPath, "utf8");
      console.log(`\n${"=".repeat(60)}`);
      console.log(md);
    } catch {
      console.log(`\n--- Could not read ${mdPath} ---`);
    }
  }
}

console.log(`\nDone in ${Date.now() - start}ms`);
