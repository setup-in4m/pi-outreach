import type { StageName } from "../types.ts";

/** Configuration problem the user must fix (missing/invalid env vars etc.). */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/** Failure attributed to a specific pipeline stage. */
export class StageError extends Error {
  readonly stage: StageName;

  constructor(stage: StageName, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "StageError";
    this.stage = stage;
  }
}
