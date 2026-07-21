import type { ConfigFile } from "./config-store.ts";
import { ConfigError } from "./util/errors.ts";

export type SearchProviderName = "brave" | "tavily" | "none";

export interface OutreachConfig {
  googlePlacesApiKey: string;
  deepseekApiKey?: string;
  deepseekModel: string;
  deepseekBaseUrl: string;
  searchProvider: SearchProviderName;
  braveApiKey?: string;
  tavilyApiKey?: string;
  msClientId?: string;
  msTenantId: string;
  jinaApiKey?: string;
  dryRun: boolean;
  outputDir: string;
  templatePath?: string;
  maxResultsCap: number;
  /** Non-fatal configuration warnings collected during load. */
  warnings: string[];
  /** Secret values that must never appear in reports/progress output. */
  secrets: string[];
}

const DEFAULT_MAX_RESULTS_CAP = 20;
const VALID_PROVIDERS: readonly SearchProviderName[] = ["brave", "tavily", "none"];

function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** Resolve an API key: env first, then file fallback. */
function resolveKey(
  env: Record<string, string | undefined>,
  envName: string,
  fileKeys: ConfigFile | undefined,
  fileName: keyof ConfigFile,
): string | undefined {
  const fromEnv = clean(env[envName]);
  if (fromEnv) return fromEnv;
  return fileKeys?.[fileName] ?? undefined;
}

/**
 * Load outreach configuration. Keys are resolved in priority order:
 * 1. Environment variables (highest)
 * 2. Config file persisted by /outreach-setup
 *
 * @param env - Environment variables (defaults to process.env)
 * @param fileKeys - Optional config file values (env wins over file)
 */
export function loadConfig(
  env: Record<string, string | undefined> = process.env,
  fileKeys?: ConfigFile,
): OutreachConfig {
  const warnings: string[] = [];

  // Resolve all API keys: env wins, file is fallback
  const googlePlacesApiKey = resolveKey(env, "GOOGLE_PLACES_API_KEY", fileKeys, "GOOGLE_PLACES_API_KEY");
  if (!googlePlacesApiKey) {
    throw new ConfigError(
      'GOOGLE_PLACES_API_KEY is not set. Create an API key with "Places API (New)" enabled ' +
        "in the Google Cloud console (https://console.cloud.google.com/apis/library/places.googleapis.com) " +
        "and export it as GOOGLE_PLACES_API_KEY, or run /outreach-setup to configure it interactively.",
    );
  }

  const deepseekApiKey = resolveKey(env, "DEEPSEEK_API_KEY", fileKeys, "DEEPSEEK_API_KEY");
  if (!deepseekApiKey) {
    warnings.push(
      "DEEPSEEK_API_KEY is not set — personalization is disabled; drafts will use the raw template with basic placeholder substitution.",
    );
  }

  const braveApiKey = resolveKey(env, "BRAVE_API_KEY", fileKeys, "BRAVE_API_KEY");
  const tavilyApiKey = resolveKey(env, "TAVILY_API_KEY", fileKeys, "TAVILY_API_KEY");

  const rawProvider = (clean(env.OUTREACH_SEARCH_PROVIDER) ?? "none").toLowerCase();
  if (!VALID_PROVIDERS.includes(rawProvider as SearchProviderName)) {
    throw new ConfigError(
      `OUTREACH_SEARCH_PROVIDER must be one of ${VALID_PROVIDERS.join(", ")} (got "${rawProvider}").`,
    );
  }
  let searchProvider = rawProvider as SearchProviderName;
  if (searchProvider === "brave" && !braveApiKey) {
    warnings.push(
      'OUTREACH_SEARCH_PROVIDER=brave but BRAVE_API_KEY is not set — downgrading to "none" (no website lookup for businesses without a Places website).',
    );
    searchProvider = "none";
  }
  if (searchProvider === "tavily" && !tavilyApiKey) {
    warnings.push(
      'OUTREACH_SEARCH_PROVIDER=tavily but TAVILY_API_KEY is not set — downgrading to "none" (no website lookup for businesses without a Places website).',
    );
    searchProvider = "none";
  }

  let maxResultsCap = DEFAULT_MAX_RESULTS_CAP;
  const rawCap = clean(env.OUTREACH_MAX_RESULTS_CAP);
  if (rawCap !== undefined) {
    const parsed = Number.parseInt(rawCap, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      maxResultsCap = parsed;
    } else {
      warnings.push(
        `OUTREACH_MAX_RESULTS_CAP="${rawCap}" is not a positive integer — using default ${DEFAULT_MAX_RESULTS_CAP}.`,
      );
    }
  }

  // msClientId and msTenantId also get file fallback
  const msClientId = resolveKey(env, "MS_CLIENT_ID", fileKeys, "MS_CLIENT_ID");
  const msTenantId = resolveKey(env, "MS_TENANT_ID", fileKeys, "MS_TENANT_ID") ?? "consumers";
  const jinaApiKey = resolveKey(env, "JINA_API_KEY", fileKeys, "JINA_API_KEY");

  const secrets = [googlePlacesApiKey, deepseekApiKey, braveApiKey, tavilyApiKey, jinaApiKey].filter(
    (value): value is string => Boolean(value),
  );

  return {
    googlePlacesApiKey,
    deepseekApiKey,
    deepseekModel: clean(env.DEEPSEEK_MODEL) ?? "deepseek-chat",
    deepseekBaseUrl: clean(env.DEEPSEEK_BASE_URL) ?? "https://api.deepseek.com",
    searchProvider,
    braveApiKey,
    tavilyApiKey,
    msClientId,
    msTenantId,
    jinaApiKey,
    dryRun: clean(env.OUTREACH_DRY_RUN) === "1",
    outputDir: clean(env.OUTREACH_OUTPUT_DIR) ?? "./outreach-drafts",
    templatePath: clean(env.OUTREACH_TEMPLATE),
    maxResultsCap,
    warnings,
    secrets,
  };
}
