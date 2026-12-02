import type { CanvasClient } from "../canvas/client.js";
import type { CanvasCourse, CanvasProfile } from "../canvas/types.js";
import { isValidTimeZone } from "../config.js";

/** Everything a tool needs. One context is created per server instance (per request in HTTP mode). */
export interface ToolContext {
  client: CanvasClient;
  /** Clock, injectable for tests. */
  now: () => Date;
  /** Resolves the user's IANA time zone: explicit override, else Canvas profile, else UTC. */
  timeZone: () => Promise<string>;
  /** The user's Canvas profile (cached). */
  profile: () => Promise<CanvasProfile>;
  /** Courses the user is actively enrolled in that have not concluded (cached). */
  activeCourses: () => Promise<CanvasCourse[]>;
}

export interface ContextOptions {
  client: CanvasClient;
  timeZone?: string;
  now?: () => Date;
}

export function isCurrentCourse(course: CanvasCourse): boolean {
  return course.concluded !== true && course.access_restricted_by_date !== true;
}

export function createContext(options: ContextOptions): ToolContext {
  const { client } = options;
  let profilePromise: Promise<CanvasProfile> | undefined;
  let coursesPromise: Promise<CanvasCourse[]> | undefined;

  const profile = () => {
    profilePromise ??= client.get<CanvasProfile>("/users/self/profile", {}, "your Canvas profile");
    // Do not cache failures.
    profilePromise.catch(() => (profilePromise = undefined));
    return profilePromise;
  };

  const timeZone = async () => {
    if (options.timeZone) return options.timeZone;
    try {
      const zone = (await profile()).time_zone;
      if (zone && isValidTimeZone(zone)) return zone;
    } catch {
      // Fall through: a time zone lookup failure should not break a tool call.
    }
    return "UTC";
  };

  const activeCourses = () => {
    coursesPromise ??= client
      .getAll<CanvasCourse>(
        "/courses",
        { enrollment_state: "active", "state[]": ["available"], "include[]": ["term", "concluded"] },
        { resource: "your course list" },
      )
      .then((courses) => courses.filter(isCurrentCourse));
    coursesPromise.catch(() => (coursesPromise = undefined));
    return coursesPromise;
  };

  return { client, now: options.now ?? (() => new Date()), timeZone, profile, activeCourses };
}

/** Canvas IDs arrive as strings or numbers; make them safe to place in a URL path. */
export function pathId(id: string | number): string {
  return encodeURIComponent(String(id).trim());
}

/** Removes null/undefined/empty-array fields so tool output stays compact. */
export function compact<T extends Record<string, unknown>>(record: T): Partial<T> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value === null || value === undefined) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    result[key] = value;
  }
  return result as Partial<T>;
}

/** Runs `task` over `items` with at most `limit` in flight, preserving order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await task(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size));
  return chunks;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What a tool returns: structured data, plus optional long-form markdown shown as its own block. */
export interface ToolResult {
  data: unknown;
  markdown?: string;
}
