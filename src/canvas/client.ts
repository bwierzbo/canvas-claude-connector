import type { CanvasAuth } from "./auth.js";
import { CanvasError, errorFromResponse } from "./errors.js";

export type QueryValue = string | number | boolean | undefined | null | ReadonlyArray<string | number>;
export type Query = Record<string, QueryValue>;

export interface CanvasClientOptions {
  baseUrl: string;
  auth: CanvasAuth;
  /** Injectable for tests and non-Node runtimes. Defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Injectable for tests. Defaults to a real timer. */
  sleep?: (ms: number) => Promise<void>;
  /** Retries after the first attempt for throttling and transient server errors. */
  maxRetries?: number;
  /** Per-request timeout in milliseconds. */
  timeoutMs?: number;
  userAgent?: string;
}

export interface PaginateOptions {
  /** Stop after this many items (default 1000). */
  maxItems?: number;
  /** Stop after this many pages (default 30). */
  maxPages?: number;
  /** Human-readable name used in error messages, e.g. "assignments for course 42". */
  resource?: string;
}

export interface Page<T> {
  items: T[];
  /** True when a limit stopped pagination before Canvas ran out of results. */
  truncated: boolean;
}

const DEFAULT_PER_PAGE = 100;
/** Canvas starts each token at a quota of 700 and throttles at 0. */
const LOW_WATER_MARK = 100;
const MAX_PROACTIVE_DELAY_MS = 2_000;
const MAX_BACKOFF_MS = 30_000;

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Extracts the rel="next" target from an RFC 8288 Link header. */
export function parseNextLink(header: string | null): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(",")) {
    const match = /<([^>]+)>\s*;(.*)/.exec(part);
    if (match?.[1] && /rel\s*=\s*"?next"?/i.test(match[2] ?? "")) return match[1];
  }
  return undefined;
}

function isRateLimited(status: number, bodyText: string, remaining: number | undefined): boolean {
  if (status === 429) return true;
  if (status !== 403) return false;
  // Canvas signals throttling as 403 with a plain-text "Rate Limit Exceeded" body.
  return /rate limit exceeded/i.test(bodyText) || (remaining !== undefined && remaining <= 0);
}

/**
 * Minimal read-only Canvas REST client: bearer auth, Link-header pagination,
 * rate-limit awareness with backoff, and errors written for end users.
 */
export class CanvasClient {
  readonly baseUrl: string;
  readonly #auth: CanvasAuth;
  readonly #fetch: typeof fetch;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #maxRetries: number;
  readonly #timeoutMs: number;
  readonly #userAgent: string;
  #rateLimitRemaining: number | undefined;

  constructor(options: CanvasClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.#auth = options.auth;
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#sleep = options.sleep ?? realSleep;
    this.#maxRetries = options.maxRetries ?? 4;
    this.#timeoutMs = options.timeoutMs ?? 30_000;
    this.#userAgent = options.userAgent ?? "canvas-claude-connector";
  }

  /** Last X-Rate-Limit-Remaining value seen, if any. */
  get rateLimitRemaining(): number | undefined {
    return this.#rateLimitRemaining;
  }

  buildUrl(path: string, query: Query = {}): string {
    const url = new URL(`${this.baseUrl}/api/v1${path.startsWith("/") ? path : `/${path}`}`);
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) {
        for (const entry of value) url.searchParams.append(key, String(entry));
      } else {
        url.searchParams.append(key, String(value));
      }
    }
    return url.toString();
  }

  /** GET a single JSON document. */
  async get<T>(path: string, query: Query = {}, resource = path): Promise<T> {
    const { body } = await this.#request(this.buildUrl(path, query), resource);
    return body as T;
  }

  /** GET a list endpoint, following Link rel="next" until exhausted or a limit is hit. */
  async paginate<T>(path: string, query: Query = {}, options: PaginateOptions = {}): Promise<Page<T>> {
    const maxItems = options.maxItems ?? 1_000;
    const maxPages = options.maxPages ?? 30;
    const resource = options.resource ?? path;

    const items: T[] = [];
    let url: string | undefined = this.buildUrl(path, { per_page: DEFAULT_PER_PAGE, ...query });
    let pages = 0;

    while (url) {
      const { body, next } = await this.#request(url, resource);
      if (!Array.isArray(body)) {
        throw new CanvasError("bad_request", `Canvas returned an unexpected (non-list) response for ${resource}.`);
      }
      items.push(...(body as T[]));
      pages += 1;

      if (items.length >= maxItems) {
        return { items: items.slice(0, maxItems), truncated: items.length > maxItems || next !== undefined };
      }
      if (next && pages >= maxPages) return { items, truncated: true };
      url = next;
    }
    return { items, truncated: false };
  }

  /** Convenience wrapper around {@link paginate} when the caller does not need `truncated`. */
  async getAll<T>(path: string, query: Query = {}, options: PaginateOptions = {}): Promise<T[]> {
    return (await this.paginate<T>(path, query, options)).items;
  }

  /** Never follow a pagination link to another host: it would receive the token. */
  #assertSameOrigin(url: string): void {
    if (new URL(url).origin !== new URL(this.baseUrl).origin) {
      throw new CanvasError(
        "bad_request",
        "Canvas returned a pagination link pointing at a different host; refusing to follow it.",
      );
    }
  }

  async #redact(text: string): Promise<string> {
    const token = await this.#auth.getAccessToken();
    return token ? text.split(token).join("[redacted]") : text;
  }

  async #request(url: string, resource: string): Promise<{ body: unknown; next: string | undefined }> {
    this.#assertSameOrigin(url);
    let refreshed = false;

    for (let attempt = 0; ; attempt += 1) {
      // Slow down before Canvas starts refusing requests.
      if (this.#rateLimitRemaining !== undefined && this.#rateLimitRemaining < LOW_WATER_MARK) {
        const deficit = LOW_WATER_MARK - Math.max(this.#rateLimitRemaining, 0);
        await this.#sleep(Math.min(MAX_PROACTIVE_DELAY_MS, deficit * 20));
      }

      let response: Response;
      try {
        response = await this.#fetch(url, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${await this.#auth.getAccessToken()}`,
            // String IDs avoid precision loss on Canvas's 64-bit global IDs.
            Accept: "application/json+canvas-string-ids, application/json",
            "User-Agent": this.#userAgent,
          },
          signal: AbortSignal.timeout(this.#timeoutMs),
        });
      } catch (error) {
        if (attempt < this.#maxRetries) {
          await this.#sleep(this.#backoffMs(attempt));
          continue;
        }
        const reason = error instanceof Error ? error.message : String(error);
        throw new CanvasError(
          "network",
          `Could not reach Canvas at ${new URL(this.baseUrl).host}. Check CANVAS_BASE_URL and your connection. ` +
            `(${await this.#redact(reason)})`,
        );
      }

      const remainingHeader = response.headers.get("x-rate-limit-remaining");
      if (remainingHeader !== null) {
        const remaining = Number.parseFloat(remainingHeader);
        if (Number.isFinite(remaining)) this.#rateLimitRemaining = remaining;
      }

      const text = await response.text();

      if (isRateLimited(response.status, text, this.#rateLimitRemaining)) {
        if (attempt < this.#maxRetries) {
          await this.#sleep(this.#backoffMs(attempt, response.headers.get("retry-after")));
          continue;
        }
        throw new CanvasError(
          "rate_limited",
          "Canvas is rate limiting this access token and did not recover after several retries. Wait a minute and try again.",
          response.status,
        );
      }

      if (response.status >= 502 && response.status <= 504 && attempt < this.#maxRetries) {
        await this.#sleep(this.#backoffMs(attempt, response.headers.get("retry-after")));
        continue;
      }

      let body: unknown = text;
      let parsed = false;
      if (text !== "") {
        try {
          // Canvas can prefix JSON with "while(1);" on cookie-authenticated requests.
          body = JSON.parse(text.replace(/^while\(1\);/, ""));
          parsed = true;
        } catch {
          parsed = false;
        }
      }

      if (!response.ok) {
        if (response.status === 401 && !refreshed && this.#auth.refresh) {
          refreshed = true;
          if (await this.#auth.refresh()) continue;
        }
        throw errorFromResponse(response.status, body, resource);
      }

      if (!parsed) {
        throw new CanvasError(
          "bad_base_url",
          `Canvas at ${new URL(this.baseUrl).host} answered with something that is not JSON (probably a login or ` +
            "landing page). Check that CANVAS_BASE_URL is the address you use to open Canvas in a browser, " +
            "e.g. https://yourschool.instructure.com",
          response.status,
        );
      }

      return { body, next: parseNextLink(response.headers.get("link")) };
    }
  }

  #backoffMs(attempt: number, retryAfter?: string | null): number {
    const retryAfterSeconds = retryAfter ? Number.parseFloat(retryAfter) : Number.NaN;
    if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0) {
      return Math.min(MAX_BACKOFF_MS, retryAfterSeconds * 1_000);
    }
    const exponential = 500 * 2 ** attempt;
    return Math.min(MAX_BACKOFF_MS, exponential + Math.random() * 250);
  }
}
