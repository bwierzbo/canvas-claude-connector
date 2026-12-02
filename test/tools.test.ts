import { describe, expect, it } from "vitest";
import { listAnnouncements } from "../src/tools/announcements.js";
import { getAssignment, listAssignments, submissionStatus } from "../src/tools/assignments.js";
import { listCalendarEvents } from "../src/tools/calendar.js";
import { getPage, getSyllabus, listModules, normalizePageRef } from "../src/tools/content.js";
import { listCourses } from "../src/tools/courses.js";
import { getUpcomingDeadlines } from "../src/tools/deadlines.js";
import { reply } from "./helpers.js";
import { school } from "./fixtures.js";

/* eslint-disable @typescript-eslint/no-explicit-any -- tool output is intentionally loose JSON */
const data = (result: { data: unknown }) => result.data as any;

describe("list_courses", () => {
  it("returns only current courses by default", async () => {
    const { ctx, calls } = school();
    const result = data(await listCourses(ctx, {}));
    expect(result.courses.map((course: any) => course.id)).toEqual(["101", "102", "104"]);
    expect(result.courses[0]).toMatchObject({ name: "AE 301 Aerodynamics", course_code: "AE301", term: "Fall 2026" });
    expect(result.time_zone).toBe("America/New_York");
    const request = calls.find((call) => call.url.pathname.endsWith("/courses"))!;
    expect(request.url.searchParams.get("enrollment_state")).toBe("active");
  });

  it("includes concluded courses on request", async () => {
    const { ctx } = school();
    const result = data(await listCourses(ctx, { include_concluded: true }));
    expect(result.courses.map((course: any) => course.id)).toContain("103");
    expect(result.courses.find((course: any) => course.id === "103").concluded).toBe(true);
  });

  it("drops courses Canvas marks concluded even when the enrollment is still active", async () => {
    const { ctx } = school({ "/courses": reply([{ id: "1", name: "Old", concluded: true }, { id: "2", name: "New" }]) });
    const result = data(await listCourses(ctx, {}));
    expect(result.courses.map((course: any) => course.id)).toEqual(["2"]);
  });
});

describe("list_assignments", () => {
  it("lists upcoming work soonest first with local dates and status", async () => {
    const { ctx } = school();
    const result = data(await listAssignments(ctx, { course_id: 101 }));
    expect(result.bucket).toBe("upcoming");
    expect(result.assignments.map((a: any) => a.name)).toEqual(["Problem Set 9", "Final Exam"]);
    expect(result.assignments[0]).toMatchObject({
      id: "1001",
      due: { utc: "2026-12-04T04:59:00.000Z", local: "Thu, Dec 3, 2026, 11:59 PM EST" },
      due_in: "in 3 days",
      unlocks: { local: "Fri, Nov 27, 2026, 12:00 AM EST" },
      locks: { local: "Sat, Dec 5, 2026, 11:59 PM EST" },
      points_possible: 50,
      status: "not_submitted",
    });
    expect(result.assignments[1].status).toBe("nothing_to_submit_online");
    expect(result.notes[0]).toMatch(/1 assignment\(s\) in this course have no due date/);
  });

  it("separates overdue, past, undated and all", async () => {
    const { ctx } = school();
    const names = async (bucket: "overdue" | "past" | "undated" | "all") =>
      data(await listAssignments(ctx, { course_id: "101", bucket })).assignments.map((a: any) => a.name);
    expect(await names("overdue")).toEqual(["Lab Report 3"]);
    expect(await names("past")).toEqual(["Lab Report 3", "Problem Set 8"]);
    expect(await names("undated")).toEqual(["Wind Tunnel Project"]);
    expect(await names("all")).toHaveLength(5);
  });

  it("reports graded work with its score", async () => {
    const { ctx } = school();
    const past = data(await listAssignments(ctx, { course_id: "101", bucket: "past" })).assignments;
    expect(past[1]).toMatchObject({ name: "Problem Set 8", status: "graded", score: 45 });
  });
});

describe("submissionStatus", () => {
  it("covers each state", () => {
    expect(submissionStatus({ id: "1", submission: { excused: true } })).toBe("excused");
    expect(submissionStatus({ id: "1", submission: { workflow_state: "graded", score: 0 } })).toBe("graded");
    expect(submissionStatus({ id: "1", submission: { workflow_state: "pending_review" } })).toBe("submitted");
    expect(submissionStatus({ id: "1", submission: { missing: true } })).toBe("missing");
    expect(submissionStatus({ id: "1", submission_types: ["none"] })).toBe("nothing_to_submit_online");
    expect(submissionStatus({ id: "1", submission_types: ["online_upload"] })).toBe("not_submitted");
  });
});

describe("get_assignment", () => {
  it("returns the description as clean markdown with the rubric", async () => {
    const { ctx } = school();
    const result = await getAssignment(ctx, { course_id: "101", assignment_id: "1001" });
    expect(result.markdown).toContain("# Problem Set 9");
    expect(result.markdown).toContain("### Instructions");
    expect(result.markdown).toContain("**9.1 to 9.6**");
    expect(result.markdown).toContain("[formula sheet](https://canvas.test/courses/101/files/77/download)");
    expect(result.markdown).not.toContain("track(");
    expect(data(result)).toMatchObject({
      name: "Problem Set 9",
      allowed_extensions: ["pdf"],
      rubric: [{ criterion: "Correctness", details: "Right answers", points: 40 }, { criterion: "Clarity", points: 10 }],
    });
  });

  it("flags a missing Canvas due date and points at the text sources", async () => {
    const { ctx } = school();
    const result = data(await getAssignment(ctx, { course_id: "101", assignment_id: "1003" }));
    expect(result.no_due_date_in_canvas).toBe(true);
    expect(result.notes[0]).toMatch(/search_course_content/);
  });
});

describe("get_syllabus", () => {
  it("converts the syllabus and drops styles", async () => {
    const { ctx } = school();
    const result = await getSyllabus(ctx, { course_id: "101" });
    expect(result.markdown).toContain("## Course Schedule");
    expect(result.markdown).toContain("due Friday, December 11 at 5:00 PM");
    expect(result.markdown).not.toContain("margin");
    expect(data(result).has_syllabus).toBe(true);
  });

  it("explains where to look when the syllabus is empty", async () => {
    const { ctx } = school();
    const result = await getSyllabus(ctx, { course_id: "102" });
    expect(result.markdown).toBeUndefined();
    expect(data(result)).toMatchObject({ has_syllabus: false });
    expect(data(result).note).toMatch(/list_modules/);
  });
});

describe("list_modules and get_page", () => {
  it("lists modules with items and fetches items Canvas left out", async () => {
    const { ctx, calls } = school();
    const result = data(await listModules(ctx, { course_id: "101" }));
    expect(result.modules).toHaveLength(2);
    expect(result.modules[0].items[0]).toMatchObject({ title: "Week 14 Overview", type: "Page", page_url: "week-14-overview" });
    expect(result.modules[0].items[1]).toMatchObject({
      type: "Assignment",
      assignment_id: "1001",
      due: { local: "Thu, Dec 3, 2026, 11:59 PM EST" },
      completed: false,
    });
    expect(result.modules[1]).toMatchObject({ name: "Week 15", state: "locked", items: [{ title: "Project Slides" }] });
    expect(calls.some((call) => call.url.pathname.endsWith("/modules/302/items"))).toBe(true);
  });

  it("gets a page by slug, by full URL, and the front page", async () => {
    const { ctx } = school();
    const bySlug = await getPage(ctx, { course_id: "101", page_url: "week-14-overview" });
    expect(bySlug.markdown).toContain("# Week 14 Overview");
    expect(bySlug.markdown).toContain("Submit your project slides by Dec 9");

    const byUrl = await getPage(ctx, { course_id: "101", page_url: "https://canvas.test/courses/101/pages/week-14-overview?module_item_id=1" });
    expect(data(byUrl).title).toBe("Week 14 Overview");

    const front = await getPage(ctx, { course_id: "101", page_url: "front_page" });
    expect(front.markdown).toContain("Start here.");
  });

  it("normalizes page references", () => {
    expect(normalizePageRef("/courses/1/pages/my%20page#top")).toBe("my page");
    expect(normalizePageRef(" week-3 ")).toBe("week-3");
  });
});

describe("list_announcements", () => {
  it("defaults to all active courses and the last 14 days, newest first", async () => {
    const { ctx, calls } = school();
    const result = data(await listAnnouncements(ctx, {}));
    expect(result.announcements.map((a: any) => a.title)).toEqual(["Project deadline extended", "Welcome back"]);
    expect(result.announcements[0]).toMatchObject({
      course_id: "101",
      course_name: "AE 301 Aerodynamics",
      author: "Dr. Rivera",
      posted: { local: "Mon, Nov 30, 2026, 9:00 AM EST" },
    });
    expect(result.announcements[0].message).toContain("now due Dec 14 at noon");
    const request = calls.find((call) => call.url.pathname.endsWith("/announcements"))!;
    expect(request.url.searchParams.getAll("context_codes[]")).toEqual(["course_101", "course_102", "course_104"]);
    expect(request.url.searchParams.get("start_date")).toBe("2026-11-17T15:00:00.000Z");
  });

  it("filters by course and since (a calendar date in the user's zone)", async () => {
    const { ctx, calls } = school();
    const result = data(await listAnnouncements(ctx, { course_ids: [102], since: "2026-11-30" }));
    expect(result.announcements).toBeUndefined();
    expect(result.count).toBe(0);
    const request = calls.find((call) => call.url.pathname.endsWith("/announcements"))!;
    expect(request.url.searchParams.getAll("context_codes[]")).toEqual(["course_102"]);
    expect(request.url.searchParams.get("start_date")).toBe("2026-11-30T05:00:00.000Z");
  });

  it("splits many courses into requests of at most 10 context codes", async () => {
    const many = Array.from({ length: 23 }, (_, index) => ({ id: String(index + 1), name: `Course ${index + 1}` }));
    const { ctx, calls } = school({ "/courses": reply(many) });
    await listAnnouncements(ctx, {});
    const sizes = calls
      .filter((call) => call.url.pathname.endsWith("/announcements"))
      .map((call) => call.url.searchParams.getAll("context_codes[]").length);
    expect(sizes.sort()).toEqual([10, 10, 3].sort());
  });
});

describe("list_calendar_events", () => {
  it("merges events and assignments, sorted, including the personal calendar", async () => {
    const { ctx, calls } = school();
    const result = data(await listCalendarEvents(ctx, {}));
    expect(result.events.map((event: any) => [event.kind, event.title])).toEqual([
      ["event", "Dentist"],
      ["assignment", "Problem Set 9"],
      ["event", "Final exam review session"],
    ]);
    expect(result.events[2]).toMatchObject({
      course_name: "AE 301 Aerodynamics",
      location: "COAS 126",
      starts: { local: "Thu, Dec 10, 2026, 2:00 PM EST" },
      ends: { local: "Thu, Dec 10, 2026, 3:30 PM EST" },
      description: "Bring questions.",
    });
    expect(result.events[1]).toMatchObject({ assignment_id: "1001", points_possible: 50 });
    // No submission came with the calendar entry, so no status is guessed.
    expect(result.events[1].status).toBeUndefined();
    const request = calls.find((call) => call.url.pathname.endsWith("/calendar_events"))!;
    expect(request.url.searchParams.getAll("context_codes[]")[0]).toBe("user_42");
  });

  it("turns calendar dates into a local-day range and validates order", async () => {
    const { ctx, calls } = school();
    await listCalendarEvents(ctx, { start: "2026-12-01", end: "2026-12-07", course_ids: ["101"] });
    const request = calls.find((call) => call.url.pathname.endsWith("/calendar_events"))!;
    expect(request.url.searchParams.get("start_date")).toBe("2026-12-01T05:00:00.000Z");
    expect(request.url.searchParams.get("end_date")).toBe("2026-12-08T05:00:00.000Z");
    expect(request.url.searchParams.getAll("context_codes[]")).toEqual(["course_101"]);
    await expect(listCalendarEvents(ctx, { start: "2026-12-07", end: "2026-12-01" })).rejects.toThrow(/end must be after start/);
  });
});

describe("get_upcoming_deadlines", () => {
  it("aggregates across courses, sorted, in the user's time zone", async () => {
    const { ctx } = school();
    const result = data(await getUpcomingDeadlines(ctx, {}));
    expect(result.time_zone).toBe("America/New_York");
    expect(result.courses_checked).toBe(3);
    expect(result.upcoming.map((item: any) => [item.course_name, item.name, item.status])).toEqual([
      ["HU 145 Themes in Humanities", "Essay 2", "submitted"],
      ["AE 301 Aerodynamics", "Problem Set 9", "not_submitted"],
    ]);
    expect(result.upcoming[0].due.local).toBe("Wed, Dec 2, 2026, 5:00 PM EST");
    expect(result.window.days).toBe(14);
  });

  it("widens the window with days", async () => {
    const { ctx } = school();
    const result = data(await getUpcomingDeadlines(ctx, { days: 30 }));
    expect(result.upcoming.map((item: any) => item.name)).toEqual(["Essay 2", "Problem Set 9", "Final Exam"]);
  });

  it("lists recent overdue work but not ancient misses", async () => {
    const { ctx } = school();
    const result = data(await getUpcomingDeadlines(ctx, {}));
    expect(result.overdue.map((item: any) => item.name)).toEqual(["Lab Report 3"]);
    expect(result.overdue[0].due_in).toBe("6 days ago");
    const without = data(await getUpcomingDeadlines(ctx, { include_overdue: false }));
    expect(without.overdue).toBeUndefined();
  });

  it("surfaces unsubmitted assignments that have no Canvas due date", async () => {
    const { ctx } = school();
    const result = data(await getUpcomingDeadlines(ctx, {}));
    expect(result.no_due_date_in_canvas).toEqual([
      {
        course_id: "101",
        course_name: "AE 301 Aerodynamics",
        count: 1,
        assignments: [{ id: "1003", name: "Wind Tunnel Project", points_possible: 200 }],
      },
    ]);
    expect(result.notes.join(" ")).toMatch(/search_course_content/);
  });

  it("keeps going when one course cannot be read", async () => {
    const { ctx } = school();
    const result = data(await getUpcomingDeadlines(ctx, {}));
    expect(result.courses_with_errors).toHaveLength(1);
    expect(result.courses_with_errors[0]).toMatchObject({ course_id: "104" });
    expect(result.courses_with_errors[0].error).toMatch(/does not have permission/);
  });

  it("uses an explicit time zone override instead of the Canvas profile", async () => {
    const { ctx, calls } = school({}, { timeZone: "America/Los_Angeles" });
    const result = data(await getUpcomingDeadlines(ctx, {}));
    expect(result.upcoming[1].due.local).toBe("Thu, Dec 3, 2026, 8:59 PM PST");
    expect(calls.some((call) => call.url.pathname.endsWith("/users/self/profile"))).toBe(false);
  });

  it("falls back to UTC when the profile cannot be read", async () => {
    const { ctx } = school({ "/users/self/profile": { status: 500, body: "" } });
    const result = data(await getUpcomingDeadlines(ctx, {}));
    expect(result.time_zone).toBe("UTC");
  });
});
