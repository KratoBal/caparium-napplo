// The timed dosing rules (card 0f0e17d8): the effective values, the due day and the countdown states.
import { describe, expect, it } from "vitest";
import { DEFAULT_NOTICE_DAYS, daysBetween, dueDayOf, dueDayOfSchedule, effectiveSchedule, intervalFromInput, intervalParts, intervalPartsOf, intervalToDays, scheduleState } from "@/lib/dose-schedule";

const chem = (replacementIntervalDays: number | null, noticeDays = DEFAULT_NOTICE_DAYS) => ({ replacementIntervalDays, noticeDays });

describe("effectiveSchedule: a pool's own value, else the chemical's", () => {
  it("a chemical without an interval is not timed, whatever the notice", () => {
    expect(effectiveSchedule(chem(null), null)).toBeNull();
    expect(effectiveSchedule(chem(null, 9), { replacementIntervalDays: null, noticeDays: 2 })).toBeNull();
  });

  it("a pool that no longer uses the chemical counts nothing, whatever the intervals say", () => {
    expect(effectiveSchedule(chem(28), { replacementIntervalDays: null, noticeDays: null, notInUse: true })).toBeNull();
    expect(effectiveSchedule(chem(28), { replacementIntervalDays: 7, noticeDays: 2, notInUse: true })).toBeNull();
    // switched back on: the same values count again; an override without the flag (the old shape) counts as in use
    expect(effectiveSchedule(chem(28), { replacementIntervalDays: 7, noticeDays: 2, notInUse: false })).toEqual({ intervalDays: 7, noticeDays: 2 });
    expect(effectiveSchedule(chem(28), { replacementIntervalDays: null, noticeDays: null })).toEqual({ intervalDays: 28, noticeDays: 5 });
  });

  it("the chemical's values count where the pool has none", () => {
    expect(effectiveSchedule(chem(28), null)).toEqual({ intervalDays: 28, noticeDays: 5 });
    expect(effectiveSchedule(chem(28, 7), { replacementIntervalDays: null, noticeDays: null })).toEqual({ intervalDays: 28, noticeDays: 7 });
  });

  it("each override replaces only its own value", () => {
    expect(effectiveSchedule(chem(28), { replacementIntervalDays: 14, noticeDays: null })).toEqual({ intervalDays: 14, noticeDays: 5 });
    expect(effectiveSchedule(chem(28), { replacementIntervalDays: null, noticeDays: 2 })).toEqual({ intervalDays: 28, noticeDays: 2 });
  });

  it("a pool's interval makes a chemical without one timed in that pool", () => {
    expect(effectiveSchedule(chem(null), { replacementIntervalDays: 21, noticeDays: null })).toEqual({ intervalDays: 21, noticeDays: 5 });
  });
});

describe("dueDayOf and daysBetween", () => {
  it("the due day is the dosing day plus the interval, across a month end and a leap day", () => {
    expect(dueDayOf("2026-12-01", 28)).toBe("2026-12-29");
    expect(dueDayOf("2026-12-20", 28)).toBe("2027-01-17");
    expect(dueDayOf("2028-02-01", 28)).toBe("2028-02-29");
  });

  it("days between are signed and not shifted by the clock change", () => {
    expect(daysBetween("2026-10-20", "2026-10-30")).toBe(10);
    expect(daysBetween("2026-10-30", "2026-10-20")).toBe(-10);
    expect(daysBetween("2026-03-25", "2026-03-30")).toBe(5);
  });
});

describe("scheduleState: nothing early, 5..1 and MA in the window, late in red", () => {
  const due = "2026-12-10";
  it("hidden before the notice window", () => {
    expect(scheduleState("2026-12-04", due, 5)).toEqual({ kind: "HIDDEN" });
    expect(scheduleState("2026-11-01", due, 5)).toEqual({ kind: "HIDDEN" });
  });

  it("the countdown starts on the notice day and counts 5, 4, 3, 2, 1", () => {
    const days = ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"].map((d) => scheduleState(d, due, 5));
    expect(days).toEqual([5, 4, 3, 2, 1].map((daysLeft) => ({ kind: "COUNTDOWN", daysLeft })));
  });

  it("the due day is MA, and after it the days late, growing, until a new dosing moves the due day", () => {
    expect(scheduleState(due, due, 5)).toEqual({ kind: "TODAY" });
    expect(scheduleState("2026-12-11", due, 5)).toEqual({ kind: "OVERDUE", daysLate: 1 });
    expect(scheduleState("2026-12-17", due, 5)).toEqual({ kind: "OVERDUE", daysLate: 7 });
    // the check-off: a dosing on the 17th makes the next due day the 17th + the interval, and the late mark is gone
    expect(scheduleState("2026-12-17", dueDayOf("2026-12-17", 28), 5)).toEqual({ kind: "HIDDEN" });
  });

  it("a notice of 0 days is shown only on the due day and after it; a long notice shows early", () => {
    expect(scheduleState("2026-12-09", due, 0)).toEqual({ kind: "HIDDEN" });
    expect(scheduleState(due, due, 0)).toEqual({ kind: "TODAY" });
    expect(scheduleState("2026-11-20", due, 30)).toEqual({ kind: "COUNTDOWN", daysLeft: 20 });
  });
});

describe("the interval as a person writes it", () => {
  it("whole weeks when it divides by 7, else days; and back", () => {
    expect(intervalParts(28)).toEqual({ value: 4, unit: "week" });
    expect(intervalParts(10)).toEqual({ value: 10, unit: "day" });
    expect(intervalToDays(4, "week")).toBe(28);
    expect(intervalToDays(10, "day")).toBe(10);
  });

  it("a fraction, zero, a negative or a value over ten years is refused", () => {
    expect(intervalToDays(1.5, "week")).toBeNull();
    expect(intervalToDays(0, "day")).toBeNull();
    expect(intervalToDays(-3, "day")).toBeNull();
    expect(intervalToDays(522, "week")).toBeNull();
    expect(intervalToDays(521, "week")).toBe(3647);
  });
});

// Lili 2026-12-03: the interval in calendar months, next to days.
describe("a month interval (Lili 2026-12-03)", () => {
  const months = (replacementIntervalMonths: number | null, replacementIntervalDays: number | null = null, noticeDays = DEFAULT_NOTICE_DAYS) => ({ replacementIntervalDays, replacementIntervalMonths, noticeDays });

  it("a chemical with months is timed in months, and the days shape is as it was (no months key at all)", () => {
    expect(effectiveSchedule(months(3), null)).toEqual({ intervalMonths: 3, noticeDays: 5 });
    expect(effectiveSchedule(chem(28), null)).toEqual({ intervalDays: 28, noticeDays: 5 });
    expect(effectiveSchedule(months(null), null)).toBeNull();
  });

  it("a pool's interval replaces the chemical's AS A WHOLE, in either direction", () => {
    // months on the chemical, days on the pool: the pool's days count, the chemical's months do not leak in
    expect(effectiveSchedule(months(3), { replacementIntervalDays: 14, noticeDays: null })).toEqual({ intervalDays: 14, noticeDays: 5 });
    // days on the chemical, months on the pool
    expect(effectiveSchedule(chem(28), { replacementIntervalDays: null, replacementIntervalMonths: 2, noticeDays: null })).toEqual({ intervalMonths: 2, noticeDays: 5 });
    // a pool with neither: the chemical's months count
    expect(effectiveSchedule(months(3), { replacementIntervalDays: null, replacementIntervalMonths: null, noticeDays: 2 })).toEqual({ intervalMonths: 3, noticeDays: 2 });
  });

  it("a pool that no longer uses the chemical counts nothing, months or not", () => {
    expect(effectiveSchedule(months(3), { replacementIntervalDays: null, replacementIntervalMonths: 1, noticeDays: null, notInUse: true })).toBeNull();
  });

  it("the due day of a month interval is a calendar month, not 30 days; a days interval is unchanged", () => {
    expect(dueDayOfSchedule("2027-01-31", { intervalMonths: 1, noticeDays: 5 })).toBe("2027-02-28");
    expect(dueDayOfSchedule("2028-01-31", { intervalMonths: 1, noticeDays: 5 })).toBe("2028-02-29");
    expect(dueDayOfSchedule("2026-12-15", { intervalMonths: 1, noticeDays: 5 })).toBe("2027-01-15");
    // a month end is not carried on: replaced on 28 February, the next one is on 28 March (not the 31st)
    expect(dueDayOfSchedule("2027-02-28", { intervalMonths: 1, noticeDays: 5 })).toBe("2027-03-28");
    // 30 days from 31 January would be 2 March: the month interval is not that
    expect(dueDayOfSchedule("2027-01-31", { intervalDays: 30, noticeDays: 5 })).toBe("2027-03-02");
    expect(dueDayOfSchedule("2026-12-01", { intervalDays: 28, noticeDays: 5 })).toBe(dueDayOf("2026-12-01", 28));
  });

  it("the count follows the month due day: the countdown and the late days", () => {
    const due = dueDayOfSchedule("2027-01-31", { intervalMonths: 1, noticeDays: 5 });
    expect(scheduleState("2027-02-22", due, 5)).toEqual({ kind: "HIDDEN" });
    expect(scheduleState("2027-02-23", due, 5)).toEqual({ kind: "COUNTDOWN", daysLeft: 5 });
    expect(scheduleState("2027-02-28", due, 5)).toEqual({ kind: "TODAY" });
    expect(scheduleState("2027-03-02", due, 5)).toEqual({ kind: "OVERDUE", daysLate: 2 });
  });

  it("as a person writes it: months are months, whatever the number", () => {
    expect(intervalPartsOf({ replacementIntervalDays: null, replacementIntervalMonths: 7 })).toEqual({ value: 7, unit: "month" });
    expect(intervalPartsOf({ replacementIntervalDays: 28, replacementIntervalMonths: null })).toEqual({ value: 4, unit: "week" });
    expect(intervalPartsOf({ replacementIntervalDays: 10 })).toEqual({ value: 10, unit: "day" });
    expect(intervalPartsOf({ replacementIntervalDays: null, replacementIntervalMonths: null })).toBeNull();
  });

  it("a number and a unit become exactly one of the two columns, in the bounds (3650 days, 120 months)", () => {
    expect(intervalFromInput(3, "month")).toEqual({ replacementIntervalDays: null, replacementIntervalMonths: 3 });
    expect(intervalFromInput(4, "week")).toEqual({ replacementIntervalDays: 28, replacementIntervalMonths: null });
    expect(intervalFromInput(10, "day")).toEqual({ replacementIntervalDays: 10, replacementIntervalMonths: null });
    expect(intervalFromInput(120, "month")).not.toBeNull();
    for (const bad of [0, -1, 1.5, 121]) expect(intervalFromInput(bad, "month"), String(bad)).toBeNull();
    expect(intervalFromInput(522, "week")).toBeNull();
  });
});
