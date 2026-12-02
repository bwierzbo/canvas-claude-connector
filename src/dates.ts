/** Date helpers: time-zone aware formatting and finding date phrases in free text. */

export interface When {
  /** ISO 8601 instant in UTC, as Canvas returned it. */
  utc: string;
  /** The same instant written out in the user's time zone. */
  local: string;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** "Mon, Dec 7, 2026, 11:59 PM EST" */
export function formatInZone(date: Date, timeZone: string): string {
  return formatterFor(timeZone).format(date);
}

/** Pairs a Canvas timestamp with its local rendering. Null/invalid input gives null. */
export function when(iso: string | null | undefined, timeZone: string): When | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return { utc: date.toISOString(), local: formatInZone(date, timeZone) };
}

/** "in 3 days", "in 5 hours", "2 days ago", "in under an hour". */
export function relativeTo(target: Date, now: Date): string {
  const diffMs = target.getTime() - now.getTime();
  const absMinutes = Math.abs(diffMs) / 60_000;
  let amount: string;
  if (absMinutes < 60) amount = "under an hour";
  else if (absMinutes < 48 * 60) {
    const hours = Math.round(absMinutes / 60);
    amount = `${hours} hour${hours === 1 ? "" : "s"}`;
  } else {
    const days = Math.round(absMinutes / (60 * 24));
    amount = `${days} days`;
  }
  return diffMs >= 0 ? `in ${amount}` : `${amount} ago`;
}

/** Offset (ms) to add to a UTC instant to get wall-clock time in `timeZone`. */
function zoneOffsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** The UTC instant at which the wall clock in `timeZone` reads midnight on the given day. */
export function startOfDayInZone(year: number, month: number, day: number, timeZone: string): Date {
  const guess = Date.UTC(year, month - 1, day);
  let result = guess - zoneOffsetMs(new Date(guess), timeZone);
  // Re-evaluate once in case the first guess landed on the other side of a DST change.
  result = guess - zoneOffsetMs(new Date(result), timeZone);
  return new Date(result);
}

export class DateInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DateInputError";
  }
}

/**
 * Parses a tool argument that may be a calendar date ("2026-12-01") or a full ISO 8601
 * timestamp. Calendar dates are interpreted in the user's time zone; with
 * `edge: "end"` a calendar date means the end of that day.
 */
export function parseDateInput(
  input: string,
  timeZone: string,
  edge: "start" | "end" = "start",
  label = "date",
): Date {
  const text = input.trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (dateOnly) {
    const [year, month, day] = [Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3])];
    if (month < 1 || month > 12 || day < 1 || day > 31) {
      throw new DateInputError(`"${input}" is not a valid ${label}. Use YYYY-MM-DD or an ISO 8601 timestamp.`);
    }
    return startOfDayInZone(year, month, day + (edge === "end" ? 1 : 0), timeZone);
  }

  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(text);
  const looksIso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text);
  const parsed = looksIso && hasZone ? new Date(text) : new Date(Number.NaN);
  if (Number.isNaN(parsed.getTime())) {
    throw new DateInputError(
      `"${input}" is not a valid ${label}. Use YYYY-MM-DD (interpreted in your time zone) ` +
        "or an ISO 8601 timestamp with an offset, e.g. 2026-12-01T17:00:00-05:00.",
    );
  }
  return parsed;
}

const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const WEEKDAY = "(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\\.?";
const TIME = "(?:\\d{1,2}(?::\\d{2})?\\s*(?:a\\.?m\\.?|p\\.?m\\.?)|\\d{1,2}:\\d{2}|noon|midnight)";
const ZONE = "(?:[ECMP][SD]?T|AK[SD]?T|HST|UTC|GMT)";
const TIME_SUFFIX = `(?:,?\\s*(?:at|by|@)?\\s*${TIME}(?:\\s*${ZONE}\\b)?)?`;

const DATE_PATTERNS: RegExp[] = [
  // Monday, December 7th, 2026 at 11:59 PM  |  Dec 7  |  Dec. 7, 2026
  new RegExp(`(?:\\b${WEEKDAY},?\\s+)?\\b${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?${TIME_SUFFIX}`, "gi"),
  // 7 December 2026  |  7th of Dec
  new RegExp(`(?:\\b${WEEKDAY},?\\s+)?\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}(?:,?\\s+\\d{4})?${TIME_SUFFIX}`, "gi"),
  // 12/7, 12/07/2026, 2026-12-07
  new RegExp(`\\b(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?)\\b${TIME_SUFFIX}`, "g"),
  // Friday at 5pm  |  next Tuesday  |  by Sunday 11:59 PM
  new RegExp(`\\b(?:(?:next|this|every|each)\\s+)?${WEEKDAY}s?\\b${TIME_SUFFIX}`, "gi"),
  // Week 3, Module 4 is not a date; "Week 3" is a common syllabus deadline anchor.
  /\bweek\s+\d{1,2}\b/gi,
  // tomorrow, tonight, end of the week...
  /\b(?:today|tonight|tomorrow|end of (?:the )?(?:day|week|month|term|semester))\b/gi,
];

// "may" (the verb) and "sat" / "sun" / "wed" (the words) cause false positives on their own.
const BARE_FALSE_POSITIVE = /^(?:may|mar|sat|sun|wed|mon|fri|thu|tue)\.?$/i;

/**
 * Finds phrases in free text that look like dates or deadlines ("Dec 7 at 11:59 PM",
 * "next Friday", "10/14", "Week 3"). Returns the raw phrases, de-duplicated, in order
 * of appearance. It deliberately does not resolve them to timestamps: syllabus text
 * rarely states the year, and the reader has better context than a regex does.
 */
export function extractDateMentions(text: string, limit = 12): string[] {
  const found: Array<{ index: number; end: number; phrase: string }> = [];
  for (const pattern of DATE_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const phrase = match[0].replace(/\s+/g, " ").replace(/[\s,.]+$/, "").trim();
      if (phrase === "" || BARE_FALSE_POSITIVE.test(phrase)) continue;
      const index = match.index ?? 0;
      found.push({ index, end: index + match[0].length, phrase });
    }
  }

  // Prefer the longest phrase when matches overlap ("Friday" inside "Friday, Dec 7 at 5pm").
  found.sort((a, b) => a.index - b.index || b.end - a.end);
  const kept: typeof found = [];
  for (const candidate of found) {
    const last = kept[kept.length - 1];
    if (last && candidate.index < last.end) {
      if (candidate.end - candidate.index > last.end - last.index) kept[kept.length - 1] = candidate;
      continue;
    }
    kept.push(candidate);
  }

  const seen = new Set<string>();
  const result: string[] = [];
  for (const { phrase } of kept) {
    const key = phrase.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(phrase);
    if (result.length >= limit) break;
  }
  return result;
}
