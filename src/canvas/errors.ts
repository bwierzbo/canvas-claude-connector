export type CanvasErrorKind =
  | "invalid_token"
  | "forbidden"
  | "not_found"
  | "rate_limited"
  | "bad_base_url"
  | "network"
  | "server_error"
  | "bad_request";

/**
 * An error whose `message` is safe and useful to show to the end user (and to Claude).
 * Messages never contain the access token or request headers.
 */
export class CanvasError extends Error {
  readonly kind: CanvasErrorKind;
  readonly status?: number;

  constructor(kind: CanvasErrorKind, message: string, status?: number) {
    super(message);
    this.name = "CanvasError";
    this.kind = kind;
    this.status = status;
  }
}

/** Pulls the human-readable message(s) out of the several error shapes Canvas uses. */
export function extractCanvasMessage(body: unknown): string | undefined {
  if (typeof body === "string") {
    const text = body.trim();
    return text === "" || text.startsWith("<") ? undefined : text.slice(0, 300);
  }
  if (!body || typeof body !== "object") return undefined;
  const record = body as Record<string, unknown>;

  const parts: string[] = [];
  if (Array.isArray(record.errors)) {
    for (const entry of record.errors) {
      if (typeof entry === "string") parts.push(entry);
      else if (entry && typeof entry === "object") {
        const message = (entry as Record<string, unknown>).message;
        if (typeof message === "string") parts.push(message);
      }
    }
  } else if (record.errors && typeof record.errors === "object") {
    parts.push(JSON.stringify(record.errors).slice(0, 300));
  }
  if (typeof record.message === "string") parts.push(record.message);
  if (typeof record.error === "string") parts.push(record.error);

  return parts.length > 0 ? parts.join("; ") : undefined;
}

const TOKEN_HELP =
  "Create a new one in Canvas under Account > Settings > Approved Integrations > New Access Token, " +
  "then update CANVAS_API_TOKEN. If that page has no \"New Access Token\" button, your school has disabled " +
  "personal access tokens for students and this server cannot be used with that Canvas until they allow it " +
  "(ask your IT help desk).";

/** Maps an unsuccessful Canvas response to a clear, actionable error. */
export function errorFromResponse(status: number, body: unknown, resource: string): CanvasError {
  const detail = extractCanvasMessage(body);
  const lower = (detail ?? "").toLowerCase();

  if (status === 401) {
    // Canvas answers 401 both for bad credentials and for "you may not do this".
    if (lower.includes("invalid access token") || lower.includes("expired") || lower.includes("revoked")) {
      return new CanvasError(
        "invalid_token",
        `Canvas rejected the access token (it is wrong, expired, or was deleted). ${TOKEN_HELP}`,
        status,
      );
    }
    if (lower.includes("user authorization required") || lower.includes("unauthenticated")) {
      return new CanvasError(
        "invalid_token",
        `Canvas did not accept the request as signed in. Check that CANVAS_API_TOKEN is set correctly. ${TOKEN_HELP}`,
        status,
      );
    }
    return new CanvasError(
      "forbidden",
      `Your Canvas account does not have permission to view ${resource}. ` +
        "The course may be unpublished, concluded, or this content may be restricted by your instructor." +
        (detail ? ` (Canvas said: ${detail})` : ""),
      status,
    );
  }

  if (status === 403) {
    return new CanvasError(
      "forbidden",
      `Canvas refused access to ${resource}. Your account is missing the permission needed, ` +
        "or the token was created with limited scopes that do not cover this request." +
        (detail ? ` (Canvas said: ${detail})` : ""),
      status,
    );
  }

  if (status === 404) {
    return new CanvasError(
      "not_found",
      `Canvas could not find ${resource}. Check the IDs. Canvas also answers "not found" for items you ` +
        "are not allowed to see and for course features (such as Pages or Syllabus) the instructor has turned off." +
        (detail ? ` (Canvas said: ${detail})` : ""),
      status,
    );
  }

  if (status === 400 || status === 422) {
    return new CanvasError(
      "bad_request",
      `Canvas rejected the request for ${resource}${detail ? `: ${detail}` : "."}`,
      status,
    );
  }

  if (status >= 500) {
    return new CanvasError(
      "server_error",
      `Canvas had a server problem (HTTP ${status}) while loading ${resource}. Try again in a moment.`,
      status,
    );
  }

  return new CanvasError(
    "bad_request",
    `Unexpected response from Canvas (HTTP ${status}) for ${resource}${detail ? `: ${detail}` : "."}`,
    status,
  );
}
