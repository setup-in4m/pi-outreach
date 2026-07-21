import type { Business, Enrichment } from "../types.ts";
import { htmlToText } from "./html-to-text.ts";
import type { JinaClient } from "./jina.ts";

/**
 * Website enrichment: hybrid scraper that tries Jina Reader first (handles
 * SPAs, JS rendering, returns clean markdown) and falls back to direct fetch
 * + HTML extraction when Jina is unavailable, rate-limited, or returns thin
 * content.
 *
 * Etiquette: only the business's own site, ≤ 2 pages, honest UA, 500 KB cap
 * (direct fetch only; Jina handles its own limits).
 */

export interface ScraperDeps {
  fetchFn?: typeof fetch;
  /** Optional search-provider lookup used when the business has no websiteUri. */
  findWebsite?: (businessName: string, address: string, signal?: AbortSignal) => Promise<string | undefined>;
  /** Jina Reader client for JS-rendered pages. When set, Jina is tried first. */
  jina?: JinaClient;
  timeoutMs?: number;
}

export interface Scraper {
  enrich(business: Business, signal?: AbortSignal): Promise<Enrichment>;
}

const USER_AGENT = "pi-outreach/1.0 (+outreach draft assistant)";
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
const MAX_BYTES = 500 * 1024;
const MIN_TEXT_CHARS = 300;
const MAX_TEXT_CHARS = 8_000;
const SECONDARY_LINK = /about|services|what-we-do/i;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

async function readBodyCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader?.();
  if (!reader) {
    const text = await res.text();
    return text.length > MAX_BYTES ? text.slice(0, MAX_BYTES) : text;
  }
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let total = 0;
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    out += decoder.decode(value, { stream: true });
    if (total >= MAX_BYTES) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  out += decoder.decode();
  return out;
}

function normalizeUrl(url: string): string {
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

export function findSecondaryLink(html: string, baseUrl: string): string | undefined {
  const hrefPattern = /href\s*=\s*["']([^"']+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = hrefPattern.exec(html)) !== null) {
    const href = match[1];
    if (/^(mailto:|tel:|javascript:|#)/i.test(href)) continue;
    if (!SECONDARY_LINK.test(href)) continue;
    try {
      const resolved = new URL(href, baseUrl);
      if (resolved.protocol === "http:" || resolved.protocol === "https:") {
        return resolved.toString();
      }
    } catch {
      // unparsable href — keep looking
    }
  }
  return undefined;
}

export function extractMailto(html: string): string | undefined {
  const match = /mailto:([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/i.exec(html);
  return match ? match[1] : undefined;
}

export function createScraper(deps: ScraperDeps = {}): Scraper {
  const fetchFn = deps.fetchFn ?? fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function fetchPage(
    url: string,
    signal?: AbortSignal,
  ): Promise<{ finalUrl: string; html: string }> {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(new Error(`fetch of ${current} timed out after ${timeoutMs} ms`)),
        timeoutMs,
      );
      const onExternalAbort = () => controller.abort(signal?.reason ?? new Error("aborted"));
      signal?.addEventListener("abort", onExternalAbort, { once: true });
      let res: Response;
      try {
        res = await fetchFn(current, {
          method: "GET",
          redirect: "manual",
          headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml" },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onExternalAbort);
      }

      if (REDIRECT_STATUSES.has(res.status)) {
        const location = res.headers.get("location");
        await res.body?.cancel?.().catch(() => {});
        if (!location) throw new Error(`redirect without Location header from ${current}`);
        current = new URL(location, current).toString();
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${current}`);
      const contentType = res.headers.get("content-type") ?? "";
      if (!/text\/html|application\/xhtml/i.test(contentType)) {
        await res.body?.cancel?.().catch(() => {});
        throw new Error(`unsupported content type "${contentType}" from ${current}`);
      }
      const html = await readBodyCapped(res);
      return { finalUrl: current, html };
    }
    throw new Error(`too many redirects fetching ${url} (max ${MAX_REDIRECTS})`);
  }

  async function enrich(business: Business, signal?: AbortSignal): Promise<Enrichment> {
    let url = business.websiteUri;
    if (!url && deps.findWebsite) {
      try {
        url = await deps.findWebsite(business.name, business.address, signal);
      } catch (error) {
        if (signal?.aborted) throw error; // user abort must not degrade into ok:false
        url = undefined;
      }
    }
    if (!url) {
      return { ok: false, siteText: "", failureReason: "no website found" };
    }

    const normalized = normalizeUrl(url);

    // ── Jina Reader (handles SPAs, JS rendering) ──
    if (deps.jina) {
      try {
        const jr = await deps.jina.fetch(normalized, signal);
        if (jr.ok && jr.markdown.length >= MIN_TEXT_CHARS) {
          const text = jr.markdown.length > MAX_TEXT_CHARS
            ? jr.markdown.slice(0, MAX_TEXT_CHARS)
            : jr.markdown;
          // Quick direct fetch just for mailto extraction (Jina returns markdown, not HTML)
          let contactEmail: string | undefined;
          try {
            const quick = await fetchPage(normalized, signal);
            contactEmail = extractMailto(quick.html);
          } catch {
            // mailto is best-effort only
          }
          return {
            ok: true,
            siteText: text,
            fetchedUrl: normalized,
            title: jr.title,
            contactEmail,
          };
        }
        // Jina returned thin content — fall through to direct fetch
      } catch {
        // Jina threw (network error etc.) — fall through to direct fetch
      }
    }

    // ── Direct fetch fallback ──
    try {
      const homepage = await fetchPage(normalized, signal);
      const extracted = htmlToText(homepage.html);
      let text = extracted.text;
      let mailtoSource = homepage.html;

      if (text.length < MIN_TEXT_CHARS) {
        const secondaryUrl = findSecondaryLink(homepage.html, homepage.finalUrl);
        if (secondaryUrl) {
          try {
            const secondary = await fetchPage(secondaryUrl, signal);
            text = `${text} ${htmlToText(secondary.html).text}`.trim();
            mailtoSource += secondary.html;
          } catch {
            // secondary page is best-effort only
          }
        }
      }

      if (text.length > MAX_TEXT_CHARS) text = text.slice(0, MAX_TEXT_CHARS);

      return {
        ok: true,
        siteText: text,
        fetchedUrl: homepage.finalUrl,
        title: extracted.title,
        metaDescription: extracted.metaDescription,
        contactEmail: extractMailto(mailtoSource),
      };
    } catch (error) {
      if (signal?.aborted) throw error; // user abort must not degrade into ok:false
      return {
        ok: false,
        siteText: "",
        fetchedUrl: normalized,
        failureReason: `site unreachable (${error instanceof Error ? error.message : String(error)})`,
      };
    }
  }

  return { enrich };
}
