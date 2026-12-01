// The timed dosing (Lili 2026-12-01 10:22-10:30 UTC, Caparium thread; card 0f0e17d8): a chemical such as carbon or a nitrate-binding pad
// is replaced in the same place every x days/weeks. Pure rules, no database: the due day, the home page's countdown and the effective
// values (a pool's own override, else the chemical's). The countdown is never stored: it is the last VALID dosing of the chemical in the
// pool plus the interval, so a check-off (a new dosing) restarts it and an invalidation takes it back.

import { addDays, dateToDay, dayToDate } from "./time";

/** "Ennyi nappal előtte szóljon": the default of a chemical that was not given another (the customer's own number). */
export const DEFAULT_NOTICE_DAYS = 5;
/** The bounds the form and the database both hold: an interval of 1 day to ten years, a notice of 0 to 365 days. */
export const MAX_INTERVAL_DAYS = 3650;
export const MAX_NOTICE_DAYS = 365;

export type ScheduleValues = { replacementIntervalDays: number | null; noticeDays: number | null; notInUse?: boolean };
export type Effective = { intervalDays: number; noticeDays: number };

/**
 * The values that count for one chemical in one pool: the pool's own where it has one, else the chemical's. `null` when no interval
 * is given anywhere (the chemical is not timed here), or when the pool says it no longer uses the chemical ("Itt már nem használjuk"):
 * nothing is counted down.
 */
export function effectiveSchedule(chemical: { replacementIntervalDays: number | null; noticeDays: number }, override: ScheduleValues | null): Effective | null {
  if (override?.notInUse) return null;
  const intervalDays = override?.replacementIntervalDays ?? chemical.replacementIntervalDays;
  if (intervalDays === null || intervalDays === undefined) return null;
  return { intervalDays, noticeDays: override?.noticeDays ?? chemical.noticeDays };
}

/** The day the replacement is due: the day of the last valid dosing plus the interval. */
export function dueDayOf(lastDosingDay: string, intervalDays: number): string {
  return addDays(lastDosingDay, intervalDays);
}

/** Whole days from `from` to `to` (negative when `to` is earlier), both business days. */
export function daysBetween(from: string, to: string): number {
  return Math.round((dayToDate(to).getTime() - dayToDate(from).getTime()) / 86_400_000);
}

export type ScheduleState =
  | { kind: "HIDDEN" }
  | { kind: "COUNTDOWN"; daysLeft: number }
  | { kind: "TODAY" }
  | { kind: "OVERDUE"; daysLate: number };

/**
 * What the home page shows for a due day (point 3 and 4 of the request): nothing before the notice window; "5, 4, 3, 2, 1 day" inside it;
 * "MA" (today) on the due day; after it the days it is late, in red, until somebody checks it off (a new dosing moves the due day).
 */
export function scheduleState(today: string, dueDay: string, noticeDays: number): ScheduleState {
  const left = daysBetween(today, dueDay);
  if (left < 0) return { kind: "OVERDUE", daysLate: -left };
  if (left === 0) return { kind: "TODAY" };
  if (left <= noticeDays) return { kind: "COUNTDOWN", daysLeft: left };
  return { kind: "HIDDEN" };
}

/** One interval as a person writes it: whole weeks when it is a multiple of 7, else days. */
export function intervalParts(intervalDays: number): { value: number; unit: "day" | "week" } {
  return intervalDays % 7 === 0 ? { value: intervalDays / 7, unit: "week" } : { value: intervalDays, unit: "day" };
}

/** The other way: a number and a unit to days; `null` when it is not a whole number in the bounds. */
export function intervalToDays(value: number, unit: "day" | "week"): number | null {
  if (!Number.isInteger(value) || value < 1) return null;
  const days = unit === "week" ? value * 7 : value;
  return days <= MAX_INTERVAL_DAYS ? days : null;
}

/** Re-export for callers that only need the day type conversion. */
export { dateToDay };
