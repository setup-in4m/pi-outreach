import type { Business } from "../types.ts";
import type { OutreachConfig } from "../config.ts";
import { HttpError, httpJson, type HttpDeps } from "../util/http.ts";
import { RateLimiter } from "../util/rate-limiter.ts";
import { StageError } from "../util/errors.ts";

const PLACES_BASE = "https://places.googleapis.com/v1";

/**
 * Places API (New) only returns fields listed in the mask — `nextPageToken`
 * MUST be included or pagination silently dies (the live API can return
 * fewer than pageSize results together with a token).
 */
export const SEARCH_FIELD_MASK =
  "nextPageToken,places.id,places.displayName,places.formattedAddress,places.websiteUri,places.types,places.rating,places.userRatingCount";

const MAX_PAGE_SIZE = 20;
const REVIEW_COUNT = 3;
const REVIEW_MAX_CHARS = 200;

export interface PlacesClientDeps extends HttpDeps {
  limiter?: RateLimiter;
}

export interface PlacesClient {
  textSearch(query: string, maxResults: number, signal?: AbortSignal): Promise<Business[]>;
  /** Top review texts for a place. Failures are non-fatal → empty array. */
  getReviews(placeId: string, signal?: AbortSignal): Promise<string[]>;
}

interface RawPlace {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  websiteUri?: string;
  types?: string[];
  rating?: number;
  userRatingCount?: number;
}

interface PlacesSearchResponse {
  places?: RawPlace[];
  nextPageToken?: string;
}

interface PlaceDetailsResponse {
  reviews?: Array<{ text?: { text?: string } }>;
}

function mapPlace(place: RawPlace): Business {
  return {
    placeId: place.id ?? "",
    name: place.displayName?.text ?? "(unnamed business)",
    address: place.formattedAddress ?? "",
    websiteUri: place.websiteUri,
    types: place.types ?? [],
    rating: place.rating,
    userRatingCount: place.userRatingCount,
    reviewSnippets: [],
  };
}

export function createPlacesClient(config: OutreachConfig, deps: PlacesClientDeps = {}): PlacesClient {
  const limiter = deps.limiter ?? new RateLimiter(150, 1);
  const authHeaders = { "X-Goog-Api-Key": config.googlePlacesApiKey };

  async function textSearch(query: string, maxResults: number, signal?: AbortSignal): Promise<Business[]> {
    const businesses: Business[] = [];
    let pageToken: string | undefined;

    while (businesses.length < maxResults) {
      const body: Record<string, unknown> = {
        textQuery: query,
        pageSize: Math.min(maxResults - businesses.length, MAX_PAGE_SIZE),
      };
      if (pageToken) body.pageToken = pageToken;

      let data: PlacesSearchResponse;
      try {
        const res = await limiter.schedule(() =>
          httpJson<PlacesSearchResponse>({
            url: `${PLACES_BASE}/places:searchText`,
            method: "POST",
            headers: { ...authHeaders, "X-Goog-FieldMask": SEARCH_FIELD_MASK },
            body,
            signal,
            fetchFn: deps.fetchFn,
            sleep: deps.sleep,
            random: deps.random,
          }),
        );
        data = res.data;
      } catch (error) {
        if (error instanceof HttpError && (error.status === 400 || error.status === 403)) {
          throw new StageError(
            "discovery",
            `Places API request rejected (HTTP ${error.status}) — check that GOOGLE_PLACES_API_KEY is valid and "Places API (New)" is enabled for the key (legacy Places API keys do not work).`,
            { cause: error },
          );
        }
        throw new StageError(
          "discovery",
          `Places text search failed: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }

      const places = data.places ?? [];
      for (const place of places) {
        if (businesses.length >= maxResults) break;
        businesses.push(mapPlace(place));
      }
      pageToken = data.nextPageToken;
      if (!pageToken || places.length === 0) break;
    }

    return businesses;
  }

  async function getReviews(placeId: string, signal?: AbortSignal): Promise<string[]> {
    try {
      const res = await limiter.schedule(() =>
        httpJson<PlaceDetailsResponse>({
          url: `${PLACES_BASE}/places/${encodeURIComponent(placeId)}`,
          method: "GET",
          headers: { ...authHeaders, "X-Goog-FieldMask": "reviews" },
          signal,
          fetchFn: deps.fetchFn,
          sleep: deps.sleep,
          random: deps.random,
        }),
      );
      return (res.data.reviews ?? [])
        .slice(0, REVIEW_COUNT)
        .map((review) => (review.text?.text ?? "").trim())
        .filter((text) => text.length > 0)
        .map((text) => (text.length > REVIEW_MAX_CHARS ? text.slice(0, REVIEW_MAX_CHARS) : text));
    } catch {
      return [];
    }
  }

  return { textSearch, getReviews };
}
