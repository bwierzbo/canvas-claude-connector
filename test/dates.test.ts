import { describe, expect, it } from "vitest";
import {
  DateInputError,
  extractDateMentions,
  formatInZone,
  parseDateInput,
  relativeTo,
  startOfDayInZone,
  when,
} from "../src/dates.js";

describe("time zone formatting", () => {
  it("renders an instant in the user's zone, crossing the date line when needed", () => {
    // 04:59 UTC on Dec 8 is 11:59 PM on Dec 7 in New York.
    const date = new Date("2026-12-08T04:59:00Z");
    expect(formatInZone(date, "America/New_York")).toBe("Mon, Dec 7, 2026, 11:59 PM EST");
    expect(formatInZone(date, "America/Los_Angeles")).toBe("Mon, Dec 7, 2026, 8:59 PM PST");
  });

  it("pairs UTC with local time and tolerates missing values", () => {
    expect(when("2026-07-01T16:00:00Z", "America/Chicago")).toEqual({
      utc: "2026-07-01T16:00:00.000Z",
      local: "Wed, Jul 1, 2026, 11:00 AM CDT",
    });
    expect(when(null, "UTC")).toBeNull();
    expect(when("not a date", "UTC")).toBeNull();
  });

  it("describes relative time", () => {
    const now = new Date("2026-12-01T12:00:00Z");
    expect(relativeTo(new Date("2026-12-01T12:20:00Z"), now)).toBe("in under an hour");
    expect(relativeTo(new Date("2026-12-01T17:00:00Z"), now)).toBe("in 5 hours");
    expect(relativeTo(new Date("2026-12-04T12:00:00Z"), now)).toBe("in 3 days");
    expect(relativeTo(new Date("2026-11-29T12:00:00Z"), now)).toBe("2 days ago");
  });
});

describe("parseDateInput", () => {
  it("interprets a calendar date as local midnight", () => {
    expect(parseDateInput("2026-12-01", "America/New_York").toISOString()).toBe("2026-12-01T05:00:00.000Z");
    expect(parseDateInput("2026-07-01", "America/New_York").toISOString()).toBe("2026-07-01T04:00:00.000Z");
    expect(parseDateInput("2026-12-01", "Asia/Tokyo").toISOString()).toBe("2026-11-30T15:00:00.000Z");
  });

  it("treats an end date as the end of that local day", () => {
    expect(parseDateInput("2026-12-01", "America/New_York", "end").toISOString()).toBe("2026-12-02T05:00:00.000Z");
  });

  it("handles the daylight-saving switch", () => {
    // US clocks spring forward on 2026-03-08.
    expect(startOfDayInZone(2026, 3, 8, "America/New_York").toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(startOfDayInZone(2026, 3, 9, "America/New_York").toISOString()).toBe("2026-03-09T04:00:00.000Z");
  });

  it("accepts full timestamps with an offset and rejects everything else", () => {
    expect(parseDateInput("2026-12-01T17:00:00-05:00", "UTC").toISOString()).toBe("2026-12-01T22:00:00.000Z");
    expect(() => parseDateInput("next friday", "UTC")).toThrow(DateInputError);
    expect(() => parseDateInput("2026-12-01T17:00:00", "UTC")).toThrow(DateInputError);
    expect(() => parseDateInput("2026-13-01", "UTC")).toThrow(DateInputError);
  });
});

describe("extractDateMentions", () => {
  it("finds month/day phrases with times", () => {
    expect(extractDateMentions("The final paper is due Monday, December 7th at 11:59 PM. No extensions.")).toEqual([
      "Monday, December 7th at 11:59 PM",
    ]);
    expect(extractDateMentions("Midterm: Oct. 14, 2026; Final: 16 December 2026")).toEqual([
      "Oct. 14, 2026",
      "16 December 2026",
    ]);
  });

  it("finds numeric dates, weekdays and week numbers", () => {
    expect(extractDateMentions("Lab reports are due 10/14 by 5pm, and quizzes close every Friday at noon.")).toEqual([
      "10/14 by 5pm",
      "every Friday at noon",
    ]);
    expect(extractDateMentions("Project proposal due in Week 3; presentations 2026-11-20.")).toEqual([
      "Week 3",
      "2026-11-20",
    ]);
  });

  it("does not flag ordinary words that look like months or days", () => {
    expect(extractDateMentions("You may work in pairs. The cat sat on the mat. March on.")).toEqual([]);
  });

  it("de-duplicates and respects the limit", () => {
    expect(extractDateMentions("Due Dec 5. Reminder: due Dec 5. Also Dec 6 and Dec 7.", 2)).toEqual(["Dec 5", "Dec 6"]);
  });
});
