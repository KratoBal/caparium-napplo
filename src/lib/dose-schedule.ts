// The timed dosing (Lili 2026-12-01 10:22-10:30 UTC, Caparium thread; card 0f0e17d8): a chemical such as carbon or a nitrate-binding pad
// is replaced in the same place every x days/weeks. Pure rules, no database: the due day, the home page's countdown and the effective
// values (a pool's own override, else the chemical's). The countdown is never stored: it is the last VALID dosing of the chemical in the
// pool plus the interval, so a check-off (a new dosing) restarts it and an invalidation takes it back.

import { addDays, addMonths, dateToDay, dayToDate } from "./time";

/** "Ennyi nappal előtte szóljon": the default of a chemical that was not given another (the customer's own number). */
export const DEFAULT_NOTICE_DAYS = 5;
/** The bounds the form and the database both hold: an interval of 1 day to ten years, a notice of 0 to 365 days. */
export const MAX_INTERVAL_DAYS = 3650;
export const MAX_NOTICE_DAYS = 365;
/** The same ten years, when the interval is given in calendar months (Lili 2026-12-03): 120 months. */
export const MAX_INTERVAL_MONTHS = 120;

/**
 * An interval is EITHER days (a week is seven of them) OR calendar months, never both: the database holds the two columns and refuses a
 * row that has both. `replacementIntervalMonths` is optional so a value without it (the shape before the months) reads as "no months".
 */
export type ScheduleValues = { replacementIntervalDays: number | null; replacementIntervalMonths?: number | null; noticeDays: number | null; notInUse?: boolean };
export type Effective = { intervalDays: number; intervalMonths?: undefined; noticeDays: number } | { intervalMonths: number; intervalDays?: undefined; noticeDays: number };

/**
 * The values that count for one chemical in one pool: the pool's own where it has one, else the chemical's. `null` when no interval
 * is given anywhere (the chemical is not timed here), or when the pool says it no longer uses the chemical ("Itt már nem használjuk"):
 * nothing is counted down.
 */
export function effectiveSchedule(
  chemical: { replacementIntervalDays: number | null; replacementIntervalMonths?: number | null; noticeDays: number },
  override: ScheduleValues | null,
): Effective | null {
  if (override?.notInUse) return null;
  // the pool's interval replaces the chemical's AS A WHOLE: a pool that says 3 months does not inherit the chemical's days
  const poolHasInterval = (override?.replacementIntervalDays ?? null) !== null || (override?.replacementIntervalMonths ?? null) !== null;
  const source = poolHasInterval ? override! : chemical;
  const noticeDays = override?.noticeDays ?? chemical.noticeDays;
  const months = source.replacementIntervalMonths ?? null;
  if (months !== null) return { intervalMonths: months, noticeDays };
  const days = source.replacementIntervalDays;
  if (days === null || days === undefined) return null;
  return { intervalDays: days, noticeDays };
}

/** The day the replacement is due: the day of the last valid dosing plus the interval. */
export function dueDayOf(lastDosingDay: string, intervalDays: number): string {
  return addDays(lastDosingDay, intervalDays);
}

/** The same for an effective schedule: days are added as days, months as calendar months (addMonths: the same day, cut to the last day where the month lacks it). */
export function dueDayOfSchedule(lastDosingDay: string, schedule: Effective): string {
  return schedule.intervalMonths !== undefined ? addMonths(lastDosingDay, schedule.intervalMonths) : addDays(lastDosingDay, schedule.intervalDays);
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

/** One interval as a person writes it, months included: a month interval is months, else as `intervalParts`. */
export function intervalPartsOf(interval: { replacementIntervalDays: number | null; replacementIntervalMonths?: number | null }): { value: number; unit: "day" | "week" | "month" } | null {
  if (interval.replacementIntervalMonths != null) return { value: interval.replacementIntervalMonths, unit: "month" };
  return interval.replacementIntervalDays != null ? intervalParts(interval.replacementIntervalDays) : null;
}

/** The unit a person picks for an interval. */
export type IntervalUnit = "day" | "week" | "month";

/**
 * A number and a unit to the two columns: days for day and week, months for month; exactly one is set. `null` when it is not a whole
 * number in the bounds (1 day to ten years: 3650 days, or 120 months). The form and the server both build the pair this way.
 */
export function intervalFromInput(value: number, unit: IntervalUnit): { replacementIntervalDays: number | null; replacementIntervalMonths: number | null } | null {
  if (!Number.isInteger(value) || value < 1) return null;
  if (unit === "month") return value <= MAX_INTERVAL_MONTHS ? { replacementIntervalDays: null, replacementIntervalMonths: value } : null;
  const days = intervalToDays(value, unit);
  return days === null ? null : { replacementIntervalDays: days, replacementIntervalMonths: null };
}

/** Re-export for callers that only need the day type conversion. */
export { dateToDay };
