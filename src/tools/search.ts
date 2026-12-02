import type { CanvasAssignment, CanvasCourse, CanvasPage } from "../canvas/types.js";
import { extractDateMentions, when, type When } from "../dates.js";
import { htmlToMarkdown } from "../html.js";
import { fetchAnnouncements } from "./announcements.js";
import { compact, errorMessage, mapLimit, pathId, type ToolContext, type ToolResult } from "./context.js";

export type SearchSource = "syllabus" | "pages" | "assignments" | "announcements";
export const ALL_SOURCES: SearchSource[] = ["syllabus", "pages", "assignments", "announcements"];

const DAY_MS = 24 * 60 * 60 * 1000;
const SNIPPET_RADIUS = 180;
const MAX_SNIPPETS_PER_DOCUMENT = 3;
const MAX_PAGE_BODY_FETCHES = 40;

export interface SearchDocument {
  source: SearchSource;
  title: string;
  text: string;
  /** How to open the full document with another tool. */
  open_with: Record<string, string>;
  html_url?: string;
  canvas_due?: When | null;
  posted?: When | null;
}

export interface Snippet {
  text: string;
  dates_mentioned?: string[];
}

export function tokenize(query: string): string[] {
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .map((term) => term.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter((term) => term.length > 0);
  return [...new Set(terms)];
}

function positionsOf(haystack: string, needle: string): number[] {
  const positions: number[] = [];
  for (let index = haystack.indexOf(needle); index !== -1; index = haystack.indexOf(needle, index + needle.length)) {
    positions.push(index);
  }
  return positions;
}

/** Cuts readable windows around match positions, merging windows that overlap. */
export function buildSnippets(text: string, positions: number[], termLength: number): Snippet[] {
  const windows: Array<[number, number]> = [];
  for (const position of [...positions].sort((a, b) => a - b)) {
    const start = Math.max(0, position - SNIPPET_RADIUS);
    const end = Math.min(text.length, position + termLength + SNIPPET_RADIUS);
    const last = windows[windows.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else windows.push([start, end]);
  }

  return windows.slice(0, MAX_SNIPPETS_PER_DOCUMENT).map(([start, end]) => {
    // Snap to word boundaries so snippets do not start or end mid-word.
    let from = start;
    let to = end;
    if (from > 0) {
      const space = text.indexOf(" ", from);
      if (space !== -1 && space < from + 25) from = space + 1;
    }
    if (to < text.length) {
      const space = text.lastIndexOf(" ", to);
      if (space > to - 25) to = space;
    }
    const body = text.slice(from, to).replace(/\s*\n\s*/g, " ").trim();
    const snippet = `${from > 0 ? "…" : ""}${body}${to < text.length ? "…" : ""}`;
    const dates = extractDateMentions(body);
    return dates.length > 0 ? { text: snippet, dates_mentioned: dates } : { text: snippet };
  });
}

export interface Scored {
  score: number;
  snippets: Snippet[];
}

/** Scores one document. With `requireAll`, every term must appear somewhere in it. */
export function scoreDocument(document: SearchDocument, query: string, terms: string[], requireAll: boolean): Scored | undefined {
  const haystack = `${document.title}\n${document.text}`;
  const lower = haystack.toLowerCase();
  const phrase = query.trim().toLowerCase();

  const perTerm = terms.map((term) => positionsOf(lower, term));
  const matched = perTerm.filter((positions) => positions.length > 0).length;
  if (matched === 0 || (requireAll && matched < terms.length)) return undefined;

  const phrasePositions = terms.length > 1 ? positionsOf(lower, phrase) : [];
  const titleLower = document.title.toLowerCase();
  const titleHits = terms.filter((term) => titleLower.includes(term)).length;

  const termHits = perTerm.reduce((sum, positions) => sum + Math.min(positions.length, 5), 0);
  const score = matched * 10 + termHits + phrasePositions.length * 15 + titleHits * 5;

  // Anchor snippets on exact-phrase matches first, then on individual terms.
  const anchors =
    phrasePositions.length > 0
      ? { positions: phrasePositions, length: phrase.length }
      : { positions: perTerm.flat(), length: Math.max(...terms.map((term) => term.length)) };
  return { score, snippets: buildSnippets(haystack, anchors.positions, anchors.length) };
}

async function loadSyllabus(ctx: ToolContext, courseId: string | number): Promise<SearchDocument[]> {
  const course = await ctx.client.get<CanvasCourse>(
    `/courses/${pathId(courseId)}`,
    { "include[]": ["syllabus_body"] },
    `course ${courseId}`,
  );
  const text = htmlToMarkdown(course.syllabus_body, { baseUrl: ctx.client.baseUrl, maxChars: 200_000 });
  if (text === "") return [];
  return [{ source: "syllabus", title: "Syllabus", text, open_with: { tool: "get_syllabus", course_id: String(courseId) } }];
}

async function loadPages(ctx: ToolContext, courseId: string | number, notes: string[]): Promise<SearchDocument[]> {
  const course = pathId(courseId);
  const listing = await ctx.client.paginate<CanvasPage>(
    `/courses/${course}/pages`,
    { "include[]": ["body"], published: true },
    { resource: `pages for course ${courseId}`, maxItems: 300 },
  );
  if (listing.truncated) notes.push("This course has more pages than were searched.");

  // Older Canvas versions ignore include[]=body; fetch bodies one by one in that case.
  let pages = listing.items;
  if (pages.some((page) => page.body === undefined)) {
    const missing = pages.filter((page) => page.body === undefined && page.url);
    if (missing.length > MAX_PAGE_BODY_FETCHES) {
      notes.push(`Only the first ${MAX_PAGE_BODY_FETCHES} of ${missing.length} pages were searched in full; others were matched by title.`);
    }
    const fetched = await mapLimit(missing.slice(0, MAX_PAGE_BODY_FETCHES), 4, (page) =>
      ctx.client
        .get<CanvasPage>(`/courses/${course}/pages/${encodeURIComponent(page.url as string)}`, {}, `page "${page.url}"`)
        .catch(() => page),
    );
    const byUrl = new Map(fetched.map((page) => [page.url, page]));
    pages = pages.map((page) => byUrl.get(page.url) ?? page);
  }

  return pages.map((page) => ({
    source: "pages" as const,
    title: page.title ?? page.url ?? "Untitled page",
    text: htmlToMarkdown(page.body, { baseUrl: ctx.client.baseUrl, maxChars: 200_000 }),
    open_with: { tool: "get_page", course_id: String(courseId), page_url: page.url ?? "" },
    html_url: page.html_url,
  }));
}

async function loadAssignments(ctx: ToolContext, courseId: string | number, timeZone: string, notes: string[]): Promise<SearchDocument[]> {
  const listing = await ctx.client.paginate<CanvasAssignment>(
    `/courses/${pathId(courseId)}/assignments`,
    { order_by: "due_at" },
    { resource: `assignments for course ${courseId}` },
  );
  if (listing.truncated) notes.push("This course has more assignments than were searched.");
  return listing.items.map((assignment) => ({
    source: "assignments" as const,
    title: assignment.name ?? "Untitled assignment",
    text: htmlToMarkdown(assignment.description, { baseUrl: ctx.client.baseUrl, maxChars: 200_000 }),
    open_with: { tool: "get_assignment", course_id: String(courseId), assignment_id: assignment.id },
    html_url: assignment.html_url,
    canvas_due: when(assignment.due_at, timeZone),
  }));
}

async function loadAnnouncements(ctx: ToolContext, courseId: string | number, timeZone: string): Promise<SearchDocument[]> {
  // A year back covers any current term.
  const since = new Date(ctx.now().getTime() - 365 * DAY_MS);
  const announcements = await fetchAnnouncements(ctx, [String(courseId)], since);
  return announcements.map((announcement) => ({
    source: "announcements" as const,
    title: announcement.title ?? "Untitled announcement",
    text: htmlToMarkdown(announcement.message, { baseUrl: ctx.client.baseUrl, maxChars: 200_000 }),
    open_with: { tool: "list_announcements", course_ids: String(courseId) },
    html_url: announcement.html_url,
    posted: when(announcement.posted_at, timeZone),
  }));
}

export async function searchCourseContent(
  ctx: ToolContext,
  args: { course_id: string | number; query: string; sources?: SearchSource[]; max_results?: number },
): Promise<ToolResult> {
  const terms = tokenize(args.query);
  if (terms.length === 0) {
    return { data: { error: "The query has no searchable words. Try something like \"due\", \"deadline\", \"exam\" or \"late policy\"." } };
  }
  const sources = args.sources?.length ? args.sources : ALL_SOURCES;
  const maxResults = args.max_results ?? 20;
  const timeZone = await ctx.timeZone();

  const notes: string[] = [];
  const skipped: Array<{ source: SearchSource; reason: string }> = [];
  const loaders: Record<SearchSource, () => Promise<SearchDocument[]>> = {
    syllabus: () => loadSyllabus(ctx, args.course_id),
    pages: () => loadPages(ctx, args.course_id, notes),
    assignments: () => loadAssignments(ctx, args.course_id, timeZone, notes),
    announcements: () => loadAnnouncements(ctx, args.course_id, timeZone),
  };

  // A source that is turned off for the course (Pages often is) must not sink the whole search.
  const loaded = await Promise.all(
    sources.map(async (source) => {
      try {
        return await loaders[source]();
      } catch (error) {
        skipped.push({ source, reason: errorMessage(error) });
        return [];
      }
    }),
  );
  const documents = loaded.flat();

  const rank = (requireAll: boolean) =>
    documents
      .map((document) => ({ document, scored: scoreDocument(document, args.query, terms, requireAll) }))
      .filter((entry): entry is { document: SearchDocument; scored: Scored } => entry.scored !== undefined)
      .sort((a, b) => b.scored.score - a.scored.score);

  let matches = rank(true);
  let matchMode: "all_terms" | "any_term" = "all_terms";
  if (matches.length === 0 && terms.length > 1) {
    matches = rank(false);
    matchMode = "any_term";
  }

  const counts: Record<string, number> = {};
  for (const source of sources) counts[source] = documents.filter((document) => document.source === source).length;

  if (matches.length === 0) {
    notes.push(
      "No matches. Try a shorter or different query (for deadlines: \"due\", \"deadline\", \"submit\", \"exam\", \"quiz\", a month name, or \"week\").",
    );
  } else if (matchMode === "any_term") {
    notes.push("No document contained every word of the query, so these results match at least one word.");
  }
  if (matches.length > maxResults) notes.push(`Showing the top ${maxResults} of ${matches.length} matching documents.`);

  return {
    data: compact({
      course_id: String(args.course_id),
      query: args.query,
      time_zone: timeZone,
      match_mode: matches.length > 0 ? matchMode : undefined,
      documents_searched: counts,
      result_count: Math.min(matches.length, maxResults),
      results: matches.slice(0, maxResults).map(({ document, scored }) =>
        compact({
          source: document.source,
          title: document.title,
          canvas_due: document.canvas_due,
          posted: document.posted,
          snippets: scored.snippets,
          open_with: document.open_with,
          html_url: document.html_url,
        }),
      ),
      skipped_sources: skipped,
      notes,
    }),
  };
}
