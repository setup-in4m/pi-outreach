import type { OutreachConfig } from "../config.ts";
import { httpJson, type HttpDeps } from "../util/http.ts";
import { RateLimiter } from "../util/rate-limiter.ts";

/** OpenAI-compatible DeepSeek chat client. */

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface DeepSeekClient {
  chat(messages: ChatMessage[], signal?: AbortSignal): Promise<string>;
}

export interface DeepSeekClientDeps extends HttpDeps {
  limiter?: RateLimiter;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: string } }>;
}

export function createDeepSeekClient(config: OutreachConfig, deps: DeepSeekClientDeps = {}): DeepSeekClient {
  const limiter = deps.limiter ?? new RateLimiter(0, 1);
  const baseUrl = config.deepseekBaseUrl.replace(/\/+$/, "");

  async function chat(messages: ChatMessage[], signal?: AbortSignal): Promise<string> {
    const res = await limiter.schedule(() =>
      httpJson<ChatCompletionResponse>({
        url: `${baseUrl}/chat/completions`,
        method: "POST",
        headers: { Authorization: `Bearer ${config.deepseekApiKey ?? ""}` },
        body: { model: config.deepseekModel, messages, temperature: 0.7 },
        signal,
        fetchFn: deps.fetchFn,
        sleep: deps.sleep,
        random: deps.random,
      }),
    );
    const content = res.data.choices?.[0]?.message?.content;
    if (typeof content !== "string" || content.length === 0) {
      throw new Error("DeepSeek returned an empty response");
    }
    return content;
  }

  return { chat };
}
