/** Shared domain types for the pi-outreach pipeline. */

export interface Business {
  placeId: string;
  name: string;
  address: string;
  websiteUri?: string;
  types: string[];
  rating?: number;
  userRatingCount?: number;
  reviewSnippets: string[];
}

export interface Enrichment {
  ok: boolean;
  siteText: string;
  fetchedUrl?: string;
  title?: string;
  metaDescription?: string;
  /** Best-effort mailto: address found while scraping (used to prefill drafts). */
  contactEmail?: string;
  /** Human-readable reason when ok === false. */
  failureReason?: string;
}

export interface PersonalizedEmail {
  subject: string;
  bodyText: string;
  bodyHtml?: string;
  personalized: boolean;
  /** Why the raw-template fallback was used (only when personalized === false). */
  fallbackReason?: string;
  /** Placeholder names left unresolved in the rendered output. */
  unresolvedPlaceholders?: string[];
}

export type StageName = "discovery" | "enrichment" | "personalization" | "draft";

export interface StageFailure {
  stage: StageName;
  message: string;
}

export interface BusinessOutcome {
  business: Business;
  stageFailures: StageFailure[];
  /** Outlook web link or local file path of the created draft. */
  draftLocation?: string;
  personalized: boolean;
  fallbackReason?: string;
  skipped: boolean;
  skipReason?: string;
}

export interface PipelineCounts {
  discovered: number;
  enriched: number;
  personalized: number;
  fallback: number;
  drafted: number;
  skipped: number;
}

export interface PipelineReport {
  query: string;
  counts: PipelineCounts;
  outcomes: BusinessOutcome[];
  dryRun: boolean;
  dryRunReason?: string;
  notes: string[];
  durationMs: number;
}
