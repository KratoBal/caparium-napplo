// The stock's start with a set date (Lili 2026-12-03, card a824641c): a set day wins over the computed one, the 7-day backfill rule
// included; without one the computed day stays, so no existing number changes until someone sets a date.
import { describe, expect, it } from "vitest";
import { effectiveStockStart, stockStartDay, stockStartProblem } from "@/lib/stock-start";
import { dayToDate } from "@/lib/time";

describe("effectiveStockStart", () => {
  it("a set day wins, earlier or later than the computed one", () => {
    const computed = stockStartDay(dayToDate("2026-12-03"), new Date("2026-12-03T14:00:00Z"));
    expect(effectiveStockStart(dayToDate("2026-11-01"), computed)).toEqual(dayToDate("2026-11-01"));
    expect(effectiveStockStart(dayToDate("2026-12-05"), computed)).toEqual(dayToDate("2026-12-05"));
  });
  it("a set day wins over the 7-day backfill rule: an opening stock dated a month back is its own day", () => {
    // the first row dated 2026-11-01, recorded 2026-12-03: the computed start is the recording day
    const computed = stockStartDay(dayToDate("2026-11-01"), new Date("2026-12-03T14:00:00Z"));
    expect(computed).toEqual(dayToDate("2026-12-03"));
    expect(effectiveStockStart(dayToDate("2026-11-01"), computed)).toEqual(dayToDate("2026-11-01"));
  });
  it("nothing set: the computed day, or none for a chemical with no movement", () => {
    expect(effectiveStockStart(null, dayToDate("2026-11-20"))).toEqual(dayToDate("2026-11-20"));
    expect(effectiveStockStart(null, undefined)).toBeUndefined();
  });
});

describe("stockStartProblem", () => {
  it("today and earlier days are taken", () => {
    expect(stockStartProblem("2026-12-03", "2026-12-03")).toBeNull();
    expect(stockStartProblem("2026-11-01", "2026-12-03")).toBeNull();
  });
  it("a day after today is refused: a stock cannot begin in the future", () => {
    expect(stockStartProblem("2026-12-04", "2026-12-03")).toBe("A készlet kezdete nem lehet a jövőben.");
  });
  it("a malformed or impossible day is refused", () => {
    for (const d of ["", "2026-11-31", "2026-1-01", "2026.11.01.", "tegnap"]) expect(stockStartProblem(d, "2026-12-03"), d).toBe("A kezdés dátuma érvényes nap legyen.");
  });
});
