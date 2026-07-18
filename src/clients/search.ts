import type { OutreachConfig, SearchProviderName } from "../config.ts";
import { httpJson, type HttpDeps } from "../util/http.ts";
import { RateLimiter } from "../util/rate-limiter.ts";

/**
 * Pluggable web-search supplement. Used only to find a website URL when
 * Places returns no websiteUri. Total failure never fails a business.
 */

export interface SearchClientDeps extends HttpDeps {
  limiter?: RateLimiter;
  onWarn?: (message: string) => void;
}

export interface SearchClient {
  readonly providerName: SearchProviderName;
  findWebsite(businessName: string, address: string, signal?: AbortSignal): Promise<string | undefined>;
}

/** Aggregators/socials that are never the business's own website. */
const BLOCKLIST =
  /(facebook\.com|yelp\.com|yellowpages|instagram\.com|linkedin\.com|google\.com)/i;

interface BraveResponse {
  web?: { results?: Array<{ url?: string }> };
}

interface TavilyResponse {
  results?: Array<{ url?: string }>;
}

function firstAllowed(urls: Array<string | undefined>): string | undefined {
  for (const url of urls) {
    if (url && !BLOCKLIST.test(url)) return url;
  }
  return undefined;
}

export function createSearchClient(config: OutreachConfig, deps: SearchClientDeps = {}): SearchClient {
  // Brave free tier allows 1 request/second.
  const limiter = deps.limiter ?? new RateLimiter(1100, 1);
  const providerName = config.searchProvider;

  async function findWebsite(
    businessName: string,
    address: string,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    if (providerName === "none") return undefined;
    const query = `${businessName} ${address}`.trim();
    try {
      if (providerName === "brave") {
        const res = await limiter.schedule(() =>
          httpJson<BraveResponse>({
            url: `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=5`,
            method: "GET",
            headers: {
              "X-Subscription-Token": config.braveApiKey ?? "",
              Accept: "application/json",
            },
            signal,
            fetchFn: deps.fetchFn,
            sleep: deps.sleep,
            random: deps.random,
          }),
        );
        return firstAllowed((res.data.web?.results ?? []).map((r) => r.url));
      }
      // tavily — legacy body auth (api_key in the JSON body).
      const res = await limiter.schedule(() =>
        httpJson<TavilyResponse>({
          url: "https://api.tavily.com/search",
          method: "POST",
          body: { api_key: config.tavilyApiKey ?? "", query, max_results: 5 },
          signal,
          fetchFn: deps.fetchFn,
          sleep: deps.sleep,
          random: deps.random,
        }),
      );
      return firstAllowed((res.data.results ?? []).map((r) => r.url));
    } catch (error) {
      deps.onWarn?.(
        `${providerName} website lookup failed for "${businessName}": ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return undefined;
    }
  }

  return { providerName, findWebsite };
}
