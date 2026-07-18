/** Scripted fetch mock: queued responses per URL pattern + call recorder. */

export interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export interface MockRoute {
  /** Substring or regex tested against the request URL. */
  match: string | RegExp;
  method?: string;
  /** How many times this route may answer (default: unlimited). */
  times?: number;
  status?: number;
  headers?: Record<string, string>;
  json?: unknown;
  text?: string;
  /** Throw instead of responding (network error simulation). */
  error?: Error;
  /** Never respond; reject with the abort reason when `init.signal` fires (stalled-connection simulation). */
  hang?: boolean;
  /**
   * Respond with headers but a body stream that never ends; the stream errors
   * with the abort reason when `init.signal` fires (stalled-body-read simulation,
   * mirroring how undici ties the response body to the request signal).
   */
  hangBody?: boolean;
  handler?: (call: RecordedCall) => Response | Promise<Response>;
}

export interface MockFetch {
  fetchFn: typeof fetch;
  calls: RecordedCall[];
  callsTo(match: string | RegExp): RecordedCall[];
}

export const noSleep = async (_ms: number): Promise<void> => {};

function normalizeHeaders(headers: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key.toLowerCase()] = value;
    });
    return out;
  }
  for (const [key, value] of Object.entries(headers as Record<string, string>)) {
    out[key.toLowerCase()] = String(value);
  }
  return out;
}

function matches(url: string, match: string | RegExp): boolean {
  return typeof match === "string" ? url.includes(match) : match.test(url);
}

function abortReasonOf(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("This operation was aborted", "AbortError");
}

export function createMockFetch(routes: MockRoute[]): MockFetch {
  const calls: RecordedCall[] = [];
  const state = routes.map((route) => ({ route, left: route.times ?? Number.POSITIVE_INFINITY }));

  const fetchFn = (async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : ((input as Request).url ?? String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    let body: string | undefined;
    if (typeof init?.body === "string") body = init.body;
    else if (init?.body instanceof URLSearchParams) body = init.body.toString();
    else if (init?.body != null) body = String(init.body);
    const call: RecordedCall = { url, method, headers: normalizeHeaders(init?.headers), body, signal: init?.signal ?? undefined };
    calls.push(call);

    const signal = init?.signal ?? undefined;
    if (signal?.aborted) throw abortReasonOf(signal);

    const entry = state.find(
      (candidate) =>
        candidate.left > 0 &&
        (candidate.route.method ? candidate.route.method.toUpperCase() === method : true) &&
        matches(url, candidate.route.match),
    );
    if (!entry) {
      throw new Error(`mock-fetch: no route for ${method} ${url}`);
    }
    entry.left--;
    const route = entry.route;
    if (route.error) throw route.error;
    if (route.hang) {
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(abortReasonOf(signal)), { once: true });
      });
    }
    if (route.handler) return route.handler(call);
    const status = route.status ?? 200;
    const headers = {
      "content-type": route.json !== undefined ? "application/json" : "text/plain",
      ...route.headers,
    };
    if (route.hangBody) {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          if (route.text) controller.enqueue(new TextEncoder().encode(route.text));
          // Never close; error the stream when the request signal aborts.
          signal?.addEventListener("abort", () => controller.error(abortReasonOf(signal)), { once: true });
        },
      });
      return new Response(stream, { status, headers });
    }
    const bodyText = route.json !== undefined ? JSON.stringify(route.json) : (route.text ?? "");
    return new Response(bodyText, { status, headers });
  }) as typeof fetch;

  return {
    fetchFn,
    calls,
    callsTo: (match: string | RegExp) => calls.filter((call) => matches(call.url, match)),
  };
}
