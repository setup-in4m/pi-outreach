import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { loadConfig } from "./config.ts";
import { readConfigFile } from "./config-store.ts";
import { ConfigError } from "./util/errors.ts";
import { redact } from "./util/redact.ts";
import { createPlacesClient } from "./clients/places.ts";
import { createSearchClient } from "./clients/search.ts";
import { createDeepSeekClient } from "./clients/deepseek.ts";
import { createGraphClient } from "./clients/graph.ts";
import { createScraper } from "./enrich/scraper.ts";
import { createJinaClient } from "./enrich/jina.ts";
import { createPersonalizer } from "./personalize/personalizer.ts";
import { createDraftWriter } from "./output/drafts.ts";
import { formatReport, runOutreach, type PipelineDeps } from "./pipeline.ts";
import { outreachSetupHandler } from "./setup.ts";
import { templateManagerHandler } from "./template-manager.ts";
import { readSystemPromptFile, DEFAULT_SYSTEM_PROMPT } from "./template-store.ts";

export default function piOutreach(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "outreach_draft",
    label: "Outreach Draft",
    description:
      "Discover businesses matching a search query via Google Places, enrich them from their websites, " +
      "personalize an email template with DeepSeek, and create Outlook DRAFT emails via Microsoft Graph " +
      "(device-code sign-in) — or local .eml/.md files in dry-run mode. This tool only creates drafts for " +
      "human review; it has no ability to dispatch email.",
    promptSnippet: "Draft personalized outreach emails for businesses matching a query (drafts only, never dispatches email)",
    promptGuidelines: [
      "outreach_draft only creates drafts — never claim emails were dispatched, delivered, or went out.",
      "After outreach_draft completes, always show the user the full report, including where drafts were saved (Outlook Drafts folder or the local output directory), and suggest they review the drafts before doing anything with them.",
    ],
    parameters: Type.Object({
      query: Type.String({
        minLength: 1,
        description: 'Business search query, e.g. "plumbers in Brisbane Australia"',
      }),
      max_results: Type.Optional(
        Type.Number({
          minimum: 1,
          maximum: 20,
          default: 5,
          description: "Maximum number of businesses to draft for (default 5, capped by OUTREACH_MAX_RESULTS_CAP)",
        }),
      ),
      dry_run: Type.Optional(
        Type.Boolean({ description: "Write local .eml/.md files instead of Outlook drafts" }),
      ),
      template_path: Type.Optional(
        Type.String({ description: "Path to a custom email template (first line: Subject: …)" }),
      ),
    }),
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      let config;
      try {
        const fileConfig = readConfigFile();
        config = loadConfig(process.env, fileConfig);
      } catch (error) {
        if (error instanceof ConfigError) {
          return {
            content: [{ type: "text", text: `Configuration error: ${error.message}` }],
            details: {},
            isError: true,
          };
        }
        throw error;
      }

      const progressLines: string[] = [];
      const progress = (message: string) => {
        const safe = redact(message, config.secrets);
        progressLines.push(safe);
        onUpdate?.({ content: [{ type: "text", text: progressLines.join("\n") }], details: {} });
      };
      for (const warning of config.warnings) progress(`⚠ ${warning}`);

      const search = createSearchClient(config, { onWarn: (m) => progress(`⚠ ${m}`) });
      const graph = config.msClientId ? createGraphClient(config) : undefined;
      const deps: PipelineDeps = {
        places: createPlacesClient(config),
        scraper: createScraper({
          findWebsite: config.searchProvider === "none" ? undefined : search.findWebsite,
          jina: createJinaClient(config),
        }),
        personalizer: createPersonalizer({
          deepseek: config.deepseekApiKey ? createDeepSeekClient(config) : undefined,
          systemPrompt: readSystemPromptFile() ?? DEFAULT_SYSTEM_PROMPT,
          onWarn: (m) => progress(`⚠ ${m}`),
        }),
        graph,
        draftWriter: createDraftWriter(config, { graph }),
        onAuthPrompt: (userCode, verificationUri) => {
          ctx.ui.notify(`Microsoft sign-in: open ${verificationUri} and enter code ${userCode}`, "info");
        },
      };

      try {
        const report = await runOutreach(
          {
            query: params.query,
            maxResults: params.max_results,
            dryRun: params.dry_run,
            templatePath: params.template_path,
          },
          config,
          deps,
          signal,
          progress,
        );
        return {
          content: [{ type: "text", text: formatReport(report) }],
          details: { report },
        };
      } catch (error) {
        const message = redact(error instanceof Error ? error.message : String(error), config.secrets);
        return {
          content: [{ type: "text", text: `Outreach run failed: ${message}` }],
          details: {},
          isError: true,
        };
      }
    },
  });

  pi.registerCommand("outreach", {
    description: "Draft outreach emails for businesses matching a query",
    handler: async (args, ctx) => {
      const query = args?.trim();
      if (!query) {
        ctx.ui.notify("Usage: /outreach <search query>", "info");
        return;
      }
      pi.sendUserMessage(
        `Run the outreach_draft tool with query "${query}". When it finishes, show me the full report and where the drafts were saved.`,
      );
    },
  });

  pi.registerCommand("outreach-setup", {
    description: "Configure API keys for pi-outreach interactively",
    handler: outreachSetupHandler,
  });

  pi.registerCommand("outreach-template", {
    description: "View or edit the outreach email template and DeepSeek system prompt",
    handler: templateManagerHandler,
  });
}
