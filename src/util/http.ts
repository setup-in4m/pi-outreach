/**
 * Shared HTTP JSON wrapper: per-request timeout, bounded retries with
 * exponential backoff + jitter on 429/5xx/network errors, Retry-After support,
 * and external AbortSignal passthrough so Esc cancels in-flight work.
 */

export interface HttpDeps {
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export class HttpError extends Error {
  readonly status?: number;
  readonly body?: string;

  constructor(message: string, status?: number, body?: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "HttpError";
    this.status = status;
    this.body = body;
  }
}

export interface HttpJsonOptions extends HttpDeps {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  /** Object → JSON body; URLSearchParams → form-encoded body. */
  body?: unknown;
  /** Per-attempt timeout. Default 15 000 ms. */
  timeoutMs?: number;
  /** Extra attempts after the first. Default 2. */
  retries?: number;
  signal?: AbortSignal;
  /** Non-2xx statuses that should be returned (with parsed body) instead of thrown. */
  allowStatuses?: number[];
}

export interface HttpJsonResult<T> {
  status: number;
  headers: Headers;
  data: T;
}

export const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const BACKOFF_BASE_MS = 500;

function backoffMs(attempt: number, random: () => number): number {
  return BACKOFF_BASE_MS * 2 ** attempt + Math.floor(random() * 250);
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number.parseInt(header, 10);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  return undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function httpJson<T = unknown>(opts: HttpJsonOptions): Promise<HttpJsonResult<T>> {
  const fetchFn = opts.fetchFn ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const random = opts.random ?? Math.random;
  const retries = opts.retries ?? 2;
  const timeoutMs = opts.timeoutMs ?? 15_000;

  const headers: Record<string, string> = { ...opts.headers };
  const hasContentType = Object.keys(headers).some((k) => k.toLowerCase() === "content-type");
  let bodyText: string | undefined;
  if (opts.body instanceof URLSearchParams) {
    bodyText = opts.body.toString();
    if (!hasContentType) headers["Content-Type"] = "application/x-www-form-urlencoded";
  } else if (opts.body !== undefined) {
    bodyText = JSON.stringify(opts.body);
    if (!hasContentType) headers["Content-Type"] = "application/json";
  }
  const method = opts.method ?? (bodyText !== undefined ? "POST" : "GET");

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (opts.signal?.aborted) {
      throw opts.signal.reason instanceof Error
        ? opts.signal.reason
        : new HttpError(`request to ${opts.url} aborted`);
    }

    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new HttpError(`request to ${opts.url} timed out after ${timeoutMs} ms`)),
      timeoutMs,
    );
    const onExternalAbort = () => controller.abort(opts.signal?.reason ?? new Error("aborted"));
    opts.signal?.addEventListener("abort", onExternalAbort, { once: true });

    let res: Response;
    let text: string;
    try {
      try {
        res = await fetchFn(opts.url, { method, headers, body: bodyText, signal: controller.signal });
        // Read the body while the timer/abort scope is still active: a stalled
        // body read must hit the per-attempt timeout (and external abort) too,
        // not hang forever after the headers arrived.
        text =
          res.ok || opts.allowStatuses?.includes(res.status)
            ? await res.text()
            : await res.text().catch(() => "");
      } finally {
        clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onExternalAbort);
      }
    } catch (error) {
      lastError = error;
      if (opts.signal?.aborted) throw error;
      if (attempt === retries) {
        throw error instanceof HttpError
          ? error
          : new HttpError(`network error calling ${opts.url}: ${messageOf(error)}`, undefined, undefined, {
              cause: error,
            });
      }
      await sleep(backoffMs(attempt, random));
      continue;
    }

    if (res.ok || opts.allowStatuses?.includes(res.status)) {
      let data: T;
      try {
        data = (text.length > 0 ? JSON.parse(text) : {}) as T;
      } catch (error) {
        throw new HttpError(`invalid JSON from ${opts.url}`, res.status, text.slice(0, 300), {
          cause: error,
        });
      }
      return { status: res.status, headers: res.headers, data };
    }

    const errorBody = text;
    const error = new HttpError(
      `HTTP ${res.status} from ${opts.url}${errorBody ? `: ${errorBody.slice(0, 300)}` : ""}`,
      res.status,
      errorBody,
    );
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt === retries) throw error;
    lastError = error;
    const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
    await sleep(retryAfterMs ?? backoffMs(attempt, random));
  }

  /* istanbul ignore next -- loop always returns or throws */
  throw lastError instanceof Error ? lastError : new HttpError(`request to ${opts.url} failed`);
}
