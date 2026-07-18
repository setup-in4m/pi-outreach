import { defaultSleep } from "./http.ts";

export interface RateLimiterDeps {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Minimal serial-queue rate limiter: at most `concurrency` tasks in flight and
 * at least `minIntervalMs` between task starts.
 *
 * Instances used across the extension:
 *   Places 150 ms / 1 · search provider 1100 ms / 1 (Brave free = 1 rps) ·
 *   DeepSeek serial · scraper concurrency 3 · Graph serial.
 */
export class RateLimiter {
  private readonly minIntervalMs: number;
  private readonly concurrency: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private nextSlotAt = 0;
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(minIntervalMs: number, concurrency = 1, deps: RateLimiterDeps = {}) {
    this.minIntervalMs = minIntervalMs;
    this.concurrency = concurrency;
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? defaultSleep;
  }

  async schedule<T>(fn: () => Promise<T> | T): Promise<T> {
    while (this.active >= this.concurrency) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.active++;
    try {
      const now = this.now();
      const wait = Math.max(0, this.nextSlotAt - now);
      this.nextSlotAt = Math.max(now, this.nextSlotAt) + this.minIntervalMs;
      if (wait > 0) await this.sleep(wait);
      return await fn();
    } finally {
      this.active--;
      const next = this.waiters.shift();
      if (next) next();
    }
  }
}
