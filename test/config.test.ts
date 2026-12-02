import { describe, expect, it } from "vitest";
import { ConfigError, loadCanvasConfig, loadHttpSecret, normalizeBaseUrl } from "../src/config.js";

describe("normalizeBaseUrl", () => {
  it("reduces what people paste to the bare origin", () => {
    expect(normalizeBaseUrl("https://erau.instructure.com/")).toBe("https://erau.instructure.com");
    expect(normalizeBaseUrl("https://erau.instructure.com/api/v1")).toBe("https://erau.instructure.com");
    expect(normalizeBaseUrl("erau.instructure.com")).toBe("https://erau.instructure.com");
    expect(normalizeBaseUrl("https://canvas.school.edu/courses/123")).toBe("https://canvas.school.edu");
  });

  it("requires https except on localhost", () => {
    expect(() => normalizeBaseUrl("http://erau.instructure.com")).toThrow(ConfigError);
    expect(normalizeBaseUrl("http://localhost:3000")).toBe("http://localhost:3000");
  });
});

describe("loadCanvasConfig", () => {
  it("reads and trims the environment", () => {
    expect(
      loadCanvasConfig({ CANVAS_BASE_URL: " https://x.instructure.com/ ", CANVAS_API_TOKEN: " tok ", CANVAS_TIMEZONE: "America/Denver" }),
    ).toEqual({ baseUrl: "https://x.instructure.com", apiToken: "tok", timeZone: "America/Denver" });
  });

  it("names the missing variables without echoing values", () => {
    expect(() => loadCanvasConfig({ CANVAS_BASE_URL: "https://x.instructure.com" })).toThrow(/CANVAS_API_TOKEN/);
    expect(() => loadCanvasConfig({})).toThrow(/CANVAS_BASE_URL, CANVAS_API_TOKEN/);
  });

  it("rejects an invalid time zone", () => {
    expect(() =>
      loadCanvasConfig({ CANVAS_BASE_URL: "https://x.instructure.com", CANVAS_API_TOKEN: "t", CANVAS_TIMEZONE: "Mars/Olympus" }),
    ).toThrow(/not a valid IANA time zone/);
  });
});

describe("loadHttpSecret", () => {
  it("treats blank as unset", () => {
    expect(loadHttpSecret({ MCP_AUTH_TOKEN: "  " })).toBeUndefined();
    expect(loadHttpSecret({ MCP_AUTH_TOKEN: "abc" })).toBe("abc");
  });
});
