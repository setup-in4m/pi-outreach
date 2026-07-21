import type { OutreachConfig } from "../config.ts";

/**
 * Jina Reader client — converts any URL to clean markdown with JS rendering.
 *
 * Free tier (no API key): rate-limited but sufficient for outreach volumes.
 * With JINA_API_KEY: higher rate limits, priority routing.
 *
 * API: GET https://r.jina.ai/{url}
 * Docs: https://jina.ai/reader
 */

export interface JinaResult {
  ok: boolean;
  /** Clean markdown extracted from the page. */
  markdown: string;
  /** Page title (first line of Jina output, when available). */
  title?: string;
  /** Error message when ok is false. */
  error?: string;
}

export interface JinaClient {
  fetch(url: string, signal?: AbortSignal): Promise<JinaResult>;
}

const JINA_BASE = "https://r.jina.ai";
const TIMEOUT_MS = 20_000;

export function createJinaClient(config: OutreachConfig): JinaClient | undefined {
  // Jina is always available (free tier needs no key), but we gate on
  // explicit opt-out via JINA_ENABLED=0.
  const enabled = process.env.JINA_ENABLED !== "0";
  if (!enabled) return undefined;

  async function fetchPage(url: string, signal?: AbortSignal): Promise<JinaResult> {
    const target = `${JINA_BASE}/${url}`;
    const headers: Record<string, string> = {
      Accept: "text/markdown",
      "X-Return-Format": "markdown",
      "X-Timeout": "15",
    };
    if (config.jinaApiKey) {
      headers.Authorization = `Bearer ${config.jinaApiKey}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`Jina timed out fetching ${url}`)), TIMEOUT_MS);
    const onExternalAbort = () => controller.abort(signal?.reason ?? new Error("aborted"));
    signal?.addEventListener("abort", onExternalAbort, { once: true });

    try {
      const res = await fetch(target, { headers, signal: controller.signal });
      if (!res.ok) {
        // 429 = rate limited, 402 = payment required, etc.
        return { ok: false, markdown: "", error: `Jina returned HTTP ${res.status}` };
      }
      const raw = await res.text();
      if (!raw || raw.length < 50) {
        return { ok: false, markdown: "", error: "Jina returned empty or near-empty content" };
      }
      // Jina Reader returns "Title: Page Title\n\nContent..." for markdown mode
      let title: string | undefined;
      let body = raw;
      const titleMatch = /^Title:\s*(.+?)(?:\n|$)/.exec(raw);
      if (titleMatch) {
        title = titleMatch[1].trim();
        body = raw.slice(titleMatch[0].length).trim();
      }
      return { ok: true, markdown: body, title };
    } catch (error) {
      if (signal?.aborted) throw error; // user abort must propagate
      return { ok: false, markdown: "", error: `Jina fetch failed: ${error instanceof Error ? error.message : String(error)}` };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onExternalAbort);
    }
  }

  return { fetch: fetchPage };
}
