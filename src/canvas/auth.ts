/**
 * How the client obtains the credential it sends to Canvas.
 *
 * v1 ships only {@link StaticTokenAuth} (a personal access token). The interface is the
 * seam for OAuth: a future `OAuthTokenAuth` would hold a Canvas developer-key refresh
 * token, return a fresh access token from `getAccessToken()`, and implement `refresh()`
 * so the client can retry once after a 401.
 */
export interface CanvasAuth {
  /** Returns the bearer token to send to Canvas. */
  getAccessToken(): Promise<string>;
  /**
   * Optional. Called once when Canvas answers 401. Return true if a new token was
   * obtained and the request should be retried.
   */
  refresh?(): Promise<boolean>;
}

export class StaticTokenAuth implements CanvasAuth {
  readonly #token: string;

  constructor(token: string) {
    this.#token = token;
  }

  async getAccessToken(): Promise<string> {
    return this.#token;
  }

  // Keep the token out of accidental JSON.stringify / console output.
  toJSON(): string {
    return "[StaticTokenAuth]";
  }
}
