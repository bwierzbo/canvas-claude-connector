import { describe, expect, it } from "vitest";
import { buildSnippets, scoreDocument, searchCourseContent, tokenize, type SearchDocument } from "../src/tools/search.js";
import { reply } from "./helpers.js";
import { school } from "./fixtures.js";

/* eslint-disable @typescript-eslint/no-explicit-any -- tool output is intentionally loose JSON */
const data = (result: { data: unknown }) => result.data as any;

describe("search helpers", () => {
  it("tokenizes, lowercases, strips punctuation and de-duplicates", () => {
    expect(tokenize('  "Wind Tunnel" project, PROJECT?  ')).toEqual(["wind", "tunnel", "project"]);
    expect(tokenize("?!")).toEqual([]);
  });

  it("merges overlapping snippet windows and extracts dates", () => {
    const text = `${"intro ".repeat(80)}The report is due Dec 11 at 5pm and the slides are due Dec 9. ${"outro ".repeat(80)}`;
    const first = text.indexOf("due");
    const second = text.indexOf("due", first + 1);
    const snippets = buildSnippets(text, [first, second], 3);
    expect(snippets).toHaveLength(1);
    expect(snippets[0]!.text.startsWith("…")).toBe(true);
    expect(snippets[0]!.text.endsWith("…")).toBe(true);
    expect(snippets[0]!.dates_mentioned).toEqual(["Dec 11 at 5pm", "Dec 9"]);
  });

  it("ranks exact phrases and title matches higher", () => {
    const doc = (title: string, text: string): SearchDocument => ({ source: "pages", title, text, open_with: {} });
    const terms = tokenize("late policy");
    const phrase = scoreDocument(doc("Syllabus", "Our late policy is strict."), "late policy", terms, true)!;
    const scattered = scoreDocument(doc("Notes", "Do not be late. The policy on food is relaxed."), "late policy", terms, true)!;
    const title = scoreDocument(doc("Late policy", "See below."), "late policy", terms, true)!;
    expect(phrase.score).toBeGreaterThan(scattered.score);
    expect(title.score).toBeGreaterThan(scattered.score);
    expect(scoreDocument(doc("Notes", "Do not be late."), "late policy", terms, true)).toBeUndefined();
    expect(scoreDocument(doc("Notes", "Do not be late."), "late policy", terms, false)).toBeDefined();
  });
});

describe("search_course_content", () => {
  it("finds a deadline that only exists in text, across all four sources", async () => {
    const { ctx } = school();
    const result = data(await searchCourseContent(ctx, { course_id: "101", query: "project" }));
    expect(result.documents_searched).toEqual({ syllabus: 1, pages: 2, assignments: 5, announcements: 1 });

    const bySource = Object.fromEntries(result.results.map((entry: any) => [entry.source, entry]));
    expect(Object.keys(bySource).sort()).toEqual(["announcements", "assignments", "pages", "syllabus"]);

    expect(bySource.syllabus.snippets[0].dates_mentioned).toContain("Friday, December 11 at 5:00 PM");
    expect(bySource.announcements.snippets[0].dates_mentioned).toContain("Dec 14 at noon");
    expect(bySource.announcements.posted.local).toBe("Mon, Nov 30, 2026, 9:00 AM EST");
    expect(bySource.pages.snippets[0].dates_mentioned).toEqual(expect.arrayContaining(["Week 15", "Dec 9 at 11:59 PM"]));
    expect(bySource.pages.open_with).toEqual({ tool: "get_page", course_id: "101", page_url: "week-14-overview" });
    // The assignment itself has no Canvas due date: that is the gap this tool closes.
    expect(bySource.assignments.title).toBe("Wind Tunnel Project");
    expect(bySource.assignments.canvas_due).toBeUndefined();
    expect(bySource.assignments.open_with).toMatchObject({ tool: "get_assignment", assignment_id: "1003" });
  });

  it("requires every word, then falls back to any word", async () => {
    const { ctx } = school();
    const strict = data(await searchCourseContent(ctx, { course_id: "101", query: "midterm exam" }));
    expect(strict.match_mode).toBe("all_terms");
    expect(strict.results.map((entry: any) => entry.source)).toEqual(["syllabus"]);
    expect(strict.results[0].snippets[0].dates_mentioned).toContain("Oct 14");

    const loose = data(await searchCourseContent(ctx, { course_id: "101", query: "boundary zebra" }));
    expect(loose.match_mode).toBe("any_term");
    expect(loose.results[0].title).toBe("Lab Report 3");
    expect(loose.notes.join(" ")).toMatch(/at least one word/);
  });

  it("is case-insensitive and reports when nothing matches", async () => {
    const { ctx } = school();
    const upper = data(await searchCourseContent(ctx, { course_id: "101", query: "OFFICE HOURS" }));
    expect(upper.results[0].title).toBe("Office Hours");
    const none = data(await searchCourseContent(ctx, { course_id: "101", query: "xylophone" }));
    expect(none.result_count).toBe(0);
    expect(none.notes.join(" ")).toMatch(/No matches/);
  });

  it("limits sources and result count", async () => {
    const { ctx, calls } = school();
    const result = data(await searchCourseContent(ctx, { course_id: "101", query: "project", sources: ["syllabus", "pages"], max_results: 1 }));
    expect(result.results).toHaveLength(1);
    expect(result.notes.join(" ")).toMatch(/top 1 of 2/);
    expect(calls.some((call) => call.url.pathname.endsWith("/assignments"))).toBe(false);
    expect(calls.some((call) => call.url.pathname.endsWith("/announcements"))).toBe(false);
  });

  it("still searches the other sources when Pages is turned off for the course", async () => {
    const { ctx } = school({
      "/courses/101/pages": { status: 404, body: { message: "That page has been disabled for this course" } },
    });
    const result = data(await searchCourseContent(ctx, { course_id: "101", query: "project" }));
    expect(result.skipped_sources).toHaveLength(1);
    expect(result.skipped_sources[0].source).toBe("pages");
    expect(result.results.map((entry: any) => entry.source)).toEqual(expect.arrayContaining(["syllabus", "announcements"]));
  });

  it("fetches page bodies individually when Canvas does not include them in the list", async () => {
    const { ctx, calls } = school({
      "/courses/101/pages": reply([{ page_id: "501", url: "week-14-overview", title: "Week 14 Overview" }]),
    });
    const result = data(await searchCourseContent(ctx, { course_id: "101", query: "slides", sources: ["pages"] }));
    expect(result.results[0].title).toBe("Week 14 Overview");
    expect(calls.some((call) => call.url.pathname.endsWith("/pages/week-14-overview"))).toBe(true);
  });
});
