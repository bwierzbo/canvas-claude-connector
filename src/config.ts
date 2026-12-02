/**
 * Configuration is read from a plain key/value record so the same code works with
 * `process.env` (Node, Vercel) and the `env` binding object (Cloudflare Workers).
 */
export type EnvSource = Record<string, unknown>;

export interface CanvasConfig {
  /** Canvas origin, e.g. https://school.instructure.com (no trailing slash, no /api/v1). */
  baseUrl: string;
  /** Personal access token. Never log or return this value. */
  apiToken: string;
  /** Optional IANA time zone override. When unset, the Canvas profile time zone is used. */
  timeZone?: string;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

function readString(env: EnvSource, key: string): string | undefined {
  const value = env[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/**
 * Accepts what students typically paste (a full URL, a trailing slash, a URL ending in
 * /api/v1, or a bare hostname) and returns the bare origin.
 */
export function normalizeBaseUrl(input: string): string {
  let raw = input.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(
      `CANVAS_BASE_URL is not a valid URL. Use your school's Canvas address, e.g. https://yourschool.instructure.com`,
    );
  }

  const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocal)) {
    throw new ConfigError(
      "CANVAS_BASE_URL must use https:// so your access token is never sent unencrypted.",
    );
  }
  return url.origin;
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function loadCanvasConfig(env: EnvSource): CanvasConfig {
  const baseUrl = readString(env, "CANVAS_BASE_URL");
  const apiToken = readString(env, "CANVAS_API_TOKEN");

  const missing = [
    baseUrl ? null : "CANVAS_BASE_URL",
    apiToken ? null : "CANVAS_API_TOKEN",
  ].filter((name): name is string => name !== null);
  if (!baseUrl || !apiToken) {
    throw new ConfigError(
      `Missing required environment variable(s): ${missing.join(", ")}. ` +
        "Set CANVAS_BASE_URL to your school's Canvas address and CANVAS_API_TOKEN to a personal access token " +
        "(Canvas > Account > Settings > New Access Token).",
    );
  }

  const timeZone = readString(env, "CANVAS_TIMEZONE");
  if (timeZone && !isValidTimeZone(timeZone)) {
    throw new ConfigError(
      `CANVAS_TIMEZONE "${timeZone}" is not a valid IANA time zone (example: America/New_York).`,
    );
  }

  return { baseUrl: normalizeBaseUrl(baseUrl), apiToken, timeZone };
}

/** The shared secret that protects the HTTP endpoint. Undefined means "not configured". */
export function loadHttpSecret(env: EnvSource): string | undefined {
  return readString(env, "MCP_AUTH_TOKEN");
}
