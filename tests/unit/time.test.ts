import { describe, expect, it } from "vitest";
import { addDays, addMonths, businessDayOf, EXCEL_DATE_FORMAT, formatDateTime, formatDay, formatPeriod, localTimeOf, resolveLocalDateTime, weekdayLetter, weekdayLetterIn, weekLetters } from "@/lib/time";

describe("business day (K2: Europe/Budapest, midnight boundary)", () => {
  it("summer: 23:59 local is still the same day, 00:00 local is the next", () => {
    expect(businessDayOf(new Date("2026-07-15T21:59:00Z"))).toBe("2026-07-15");
    expect(businessDayOf(new Date("2026-07-15T22:00:00Z"))).toBe("2026-07-16");
  });
  it("winter: the offset is one hour", () => {
    expect(businessDayOf(new Date("2026-01-15T22:59:00Z"))).toBe("2026-01-15");
    expect(businessDayOf(new Date("2026-01-15T23:00:00Z"))).toBe("2026-01-16");
  });
  it("local time is the wall clock", () => {
    expect(localTimeOf(new Date("2026-10-15T06:06:00Z"))).toBe("08:06");
  });
});

describe("local wall clock -> instant", () => {
  it("normal time", () => {
    const r = resolveLocalDateTime("2026-10-15T08:06")!;
    expect(r.instant.toISOString()).toBe("2026-10-15T06:06:00.000Z");
    expect(r.ambiguous).toBe(false);
  });
  it("autumn fall-back hour is flagged ambiguous and resolves to the earlier instant (R-18)", () => {
    const r = resolveLocalDateTime("2026-10-25T02:30")!;
    expect(r.ambiguous).toBe(true);
    expect(r.instant.toISOString()).toBe("2026-10-25T00:30:00.000Z");
  });
  it("spring-forward gap is moved past the gap", () => {
    const r = resolveLocalDateTime("2026-03-29T02:30")!;
    expect(r.skipped).toBe(true);
    expect(businessDayOf(r.instant)).toBe("2026-03-29");
    expect(localTimeOf(r.instant)).toBe("03:30");
  });
  it("rejects malformed and impossible dates", () => {
    expect(resolveLocalDateTime("2026-02-30T10:00")).toBeNull();
    expect(resolveLocalDateTime("tegnap")).toBeNull();
    expect(resolveLocalDateTime("2026-10-15T24:00")).toBeNull();
  });
  it("round trip on the 25-hour day", () => {
    for (const t of ["2026-10-25T00:30", "2026-10-25T01:59", "2026-10-25T03:00", "2026-10-25T23:59"]) {
      const r = resolveLocalDateTime(t)!;
      expect(`${businessDayOf(r.instant)}T${localTimeOf(r.instant)}`).toBe(t);
    }
  });
});

describe("day helpers", () => {
  it("addDays crosses month ends", () => expect(addDays("2026-02-28", 1)).toBe("2026-03-01"));
});

// Lili 2026-10-30 (acrobot 38840): one shape for every date a person reads, 2026.10.30., except ZIMS and the date inputs
describe("the dotted date (formatDay, formatPeriod, formatDateTime)", () => {
  it("a day is year.month.day. with a closing dot", () => {
    expect(formatDay("2026-10-30")).toBe("2026.10.30.");
    expect(formatDay("2026-01-05")).toBe("2026.01.05.");
  });

  it("anything that is not a day is returned as it came, not turned into a made-up date", () => {
    for (const v of ["", "nincs", "2026-1-5", "2026-10-30T09:05", "2026.10.30."]) expect(formatDay(v), v).toBe(v);
  });

  it("a period is two dates with an en dash, one date when it is one day, and never a double dot", () => {
    expect(formatPeriod("2026-10-01", "2026-10-30")).toBe("2026.10.01. – 2026.10.30.");
    expect(formatPeriod("2026-10-01", "2026-10-01")).toBe("2026.10.01.");
    expect(formatPeriod("2026-10-01", "2026-10-30")).not.toMatch(/\.\./);
  });

  it("an instant is the Budapest date and time: summer time, winter time, and the day boundary", () => {
    // summer time ends on 2026-10-25: the 20th is +02:00, the 30th and the month after are +01:00
    expect(formatDateTime(new Date("2026-10-20T07:05:00Z"))).toBe("2026.10.20. 09:05");
    expect(formatDateTime(new Date("2026-11-30T07:05:00Z"))).toBe("2026.11.30. 08:05");
    expect(formatDateTime(new Date("2026-10-30T22:30:00Z"))).toBe("2026.10.30. 23:30");
    expect(formatDateTime(new Date("2026-10-30T23:30:00Z"))).toBe("2026.10.31. 00:30");
    expect(formatDateTime("2026-10-30T07:05:00.000Z")).toBe("2026.10.30. 08:05");
    expect(formatDateTime("nem idő")).toBe("nem idő");
  });

  it("the Excel format quotes the dots, so the month is not read as minutes", () => {
    expect(EXCEL_DATE_FORMAT).toBe('yyyy"."mm"."dd"."');
  });
});

describe("the day's letter (Lili 2026-10-29, package item 7)", () => {
  it("as the timetable writes it, Monday first", () => {
    expect(["2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29", "2026-10-30", "2026-10-31", "2026-11-01"].map(weekdayLetter)).toEqual(["H", "K", "Sze", "Cs", "P", "Szo", "V"]);
    // the English view: two letters, as T and S would repeat; the timetable's columns from Monday
    expect(["2026-10-26", "2026-11-01"].map((d) => weekdayLetterIn("en", d))).toEqual(["Mo", "Su"]);
    expect(weekLetters("hu")).toEqual(["H", "K", "Sze", "Cs", "P", "Szo", "V"]);
    expect(weekLetters("en")).toEqual(["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]);
  });
});

// Lili 2026-12-03: the replacement interval in calendar months. The same day of the target month; a day the target month lacks becomes its
// last day. The day is only cut where it is missing: a month end is NOT carried on to the next month's end.
describe("addMonths: calendar months, a missing day is cut", () => {
  it("the same day of the next month", () => {
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
    expect(addMonths("2026-01-15", 1)).toBe("2026-02-15");
    expect(addMonths("2026-12-01", 3)).toBe("2027-03-01");
  });

  it("31 January + 1 month is the last day of February, in a leap year too", () => {
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2027-01-30", 1)).toBe("2027-02-28");
    expect(addMonths("2027-01-29", 1)).toBe("2027-02-28");
  });

  it("a month end is NOT carried on: 28 February + 1 month is 28 March, not 31 March (whoever replaces on the 28th expects the 28th)", () => {
    expect(addMonths("2027-02-28", 1)).toBe("2027-03-28");
    expect(addMonths("2028-02-29", 1)).toBe("2028-03-29");
    expect(addMonths("2026-04-30", 1)).toBe("2026-05-30");
    expect(addMonths("2026-06-30", 3)).toBe("2026-09-30");
    // the day goes where it exists and is cut where it does not
    expect(addMonths("2026-10-31", 4)).toBe("2027-02-28");
    expect(addMonths("2028-02-29", 12)).toBe("2029-02-28");
  });

  it("a day that exists in the target month is kept", () => {
    expect(addMonths("2027-01-28", 1)).toBe("2027-02-28");
    expect(addMonths("2026-04-29", 1)).toBe("2026-05-29");
  });

  it("crosses years, and ten years is 120 months", () => {
    expect(addMonths("2026-11-30", 3)).toBe("2027-02-28");
    expect(addMonths("2026-12-31", 2)).toBe("2027-02-28");
    expect(addMonths("2026-12-03", 120)).toBe("2036-12-03");
    expect(addMonths("2026-12-03", 13)).toBe("2028-01-03");
  });
});
