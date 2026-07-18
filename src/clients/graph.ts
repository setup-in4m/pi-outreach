import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { OutreachConfig } from "../config.ts";
import type { PersonalizedEmail } from "../types.ts";
import { defaultSleep, httpJson, type HttpDeps } from "../util/http.ts";
import { RateLimiter } from "../util/rate-limiter.ts";

/**
 * Microsoft Graph client: raw HTTP device-code auth (no MSAL) and Outlook
 * draft creation via POST /me/messages, which lands in the Drafts folder.
 *
 * Zero dispatch capability by design: this module (and the whole codebase)
 * contains no Graph endpoint that could deliver mail. Drafts stay drafts
 * until a human reviews them in Outlook.
 */

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";
const LOGIN_BASE = "https://login.microsoftonline.com";
const SCOPE = "Mail.ReadWrite offline_access";
const AUTH_WAIT_CAP_MS = 5 * 60 * 1000;
const TOKEN_EXPIRY_SLACK_MS = 60 * 1000;

export interface GraphDeps extends HttpDeps {
  now?: () => number;
  tokenCachePath?: string;
  limiter?: RateLimiter;
}

export interface GraphAuthResult {
  ok: boolean;
  reason?: string;
}

export interface DraftCreation {
  id?: string;
  webLink?: string;
}

export interface GraphClient {
  ensureAuth(
    signal?: AbortSignal,
    onUserPrompt?: (userCode: string, verificationUri: string) => void,
  ): Promise<GraphAuthResult>;
  createDraft(email: PersonalizedEmail, to: string | undefined, signal?: AbortSignal): Promise<DraftCreation>;
}

interface TokenCache {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
}

interface DeviceCodeResponse {
  device_code?: string;
  user_code?: string;
  verification_uri?: string;
  interval?: number;
  expires_in?: number;
}

export function defaultTokenCachePath(): string {
  return join(homedir(), ".pi", "agent", "extensions", "pi-outreach", "tokens.json");
}

export function createGraphClient(config: OutreachConfig, deps: GraphDeps = {}): GraphClient {
  const tokenPath = deps.tokenCachePath ?? defaultTokenCachePath();
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  const limiter = deps.limiter ?? new RateLimiter(0, 1);
  const tokenUrl = `${LOGIN_BASE}/${config.msTenantId}/oauth2/v2.0/token`;
  const deviceCodeUrl = `${LOGIN_BASE}/${config.msTenantId}/oauth2/v2.0/devicecode`;

  let cache: TokenCache | undefined = loadCache();

  function loadCache(): TokenCache | undefined {
    try {
      const parsed = JSON.parse(readFileSync(tokenPath, "utf8")) as Partial<TokenCache>;
      if (typeof parsed.accessToken === "string" && typeof parsed.expiresAt === "number") {
        return {
          accessToken: parsed.accessToken,
          refreshToken: typeof parsed.refreshToken === "string" ? parsed.refreshToken : undefined,
          expiresAt: parsed.expiresAt,
        };
      }
    } catch {
      // missing/corrupt cache → re-authenticate
    }
    return undefined;
  }

  function saveCache(next: TokenCache): void {
    try {
      mkdirSync(dirname(tokenPath), { recursive: true });
      writeFileSync(tokenPath, JSON.stringify(next, null, 2), { encoding: "utf8", mode: 0o600 });
      try {
        chmodSync(tokenPath, 0o600); // no-op on Windows; documented in README
      } catch {
        // best effort
      }
    } catch {
      // cache write failures are non-fatal (auth still valid in memory)
    }
  }

  function storeTokens(data: TokenResponse): void {
    if (!data.access_token) throw new Error("token response missing access_token");
    cache = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? cache?.refreshToken,
      expiresAt: now() + (data.expires_in ?? 3600) * 1000,
    };
    saveCache(cache);
  }

  async function tryRefresh(signal?: AbortSignal): Promise<boolean> {
    if (!cache?.refreshToken || !config.msClientId) return false;
    try {
      const res = await httpJson<TokenResponse>({
        url: tokenUrl,
        method: "POST",
        body: new URLSearchParams({
          client_id: config.msClientId,
          grant_type: "refresh_token",
          refresh_token: cache.refreshToken,
          scope: SCOPE,
        }),
        signal,
        fetchFn: deps.fetchFn,
        sleep: deps.sleep,
        random: deps.random,
      });
      storeTokens(res.data);
      return true;
    } catch {
      return false;
    }
  }

  async function deviceCodeFlow(
    signal?: AbortSignal,
    onUserPrompt?: (userCode: string, verificationUri: string) => void,
  ): Promise<GraphAuthResult> {
    if (!config.msClientId) return { ok: false, reason: "MS_CLIENT_ID is not configured" };

    let device: DeviceCodeResponse;
    try {
      const res = await httpJson<DeviceCodeResponse>({
        url: deviceCodeUrl,
        method: "POST",
        body: new URLSearchParams({ client_id: config.msClientId, scope: SCOPE }),
        signal,
        fetchFn: deps.fetchFn,
        sleep: deps.sleep,
        random: deps.random,
      });
      device = res.data;
    } catch (error) {
      return {
        ok: false,
        reason: `device code request failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (!device.device_code || !device.user_code || !device.verification_uri) {
      return { ok: false, reason: "device code response was incomplete" };
    }

    onUserPrompt?.(device.user_code, device.verification_uri);

    let intervalMs = (device.interval ?? 5) * 1000;
    const deadline = now() + Math.min(AUTH_WAIT_CAP_MS, (device.expires_in ?? 900) * 1000);

    while (now() < deadline) {
      if (signal?.aborted) return { ok: false, reason: "authentication aborted" };
      await sleep(intervalMs);
      let status: number;
      let data: TokenResponse;
      try {
        const res = await httpJson<TokenResponse>({
          url: tokenUrl,
          method: "POST",
          body: new URLSearchParams({
            client_id: config.msClientId,
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
            device_code: device.device_code,
          }),
          allowStatuses: [400],
          retries: 0,
          signal,
          fetchFn: deps.fetchFn,
          sleep: deps.sleep,
          random: deps.random,
        });
        status = res.status;
        data = res.data;
      } catch (error) {
        return {
          ok: false,
          reason: `token polling failed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
      if (status === 400) {
        if (data.error === "authorization_pending") continue;
        if (data.error === "slow_down") {
          intervalMs += 5000;
          continue;
        }
        return { ok: false, reason: `device code auth failed: ${data.error ?? "unknown error"}` };
      }
      try {
        storeTokens(data);
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
      return { ok: true };
    }
    return { ok: false, reason: "device code auth timed out (5 minute cap)" };
  }

  async function ensureAuth(
    signal?: AbortSignal,
    onUserPrompt?: (userCode: string, verificationUri: string) => void,
  ): Promise<GraphAuthResult> {
    if (!config.msClientId) return { ok: false, reason: "MS_CLIENT_ID is not configured" };
    if (cache && cache.expiresAt > now() + TOKEN_EXPIRY_SLACK_MS) return { ok: true };
    if (await tryRefresh(signal)) return { ok: true };
    return deviceCodeFlow(signal, onUserPrompt);
  }

  async function createDraft(
    email: PersonalizedEmail,
    to: string | undefined,
    signal?: AbortSignal,
  ): Promise<DraftCreation> {
    if (!cache) throw new Error("not authenticated with Microsoft Graph");
    const accessToken = cache.accessToken;
    const res = await limiter.schedule(() =>
      httpJson<{ id?: string; webLink?: string }>({
        url: `${GRAPH_BASE}/me/messages`,
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}` },
        body: {
          subject: email.subject,
          body: { contentType: "Text", content: email.bodyText },
          // Recipient stays empty unless scraping found a public address —
          // the human reviewer fills it in before anything leaves Drafts.
          toRecipients: to ? [{ emailAddress: { address: to } }] : [],
        },
        signal,
        fetchFn: deps.fetchFn,
        sleep: deps.sleep,
        random: deps.random,
      }),
    );
    return { id: res.data.id, webLink: res.data.webLink };
  }

  return { ensureAuth, createDraft };
}
