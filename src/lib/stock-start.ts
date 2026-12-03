// The day a stock begins, from its first RECORDED row (a chemical's movement, a feed's intake; acrobot 40205 A1/A3). That row's own
// day, unless it was keyed in long after it: an old row keyed in back to 2018 is a backfill, and a stock that begins with one would
// take the whole past out of today's number (the e2e caparium-regi-nap-e2e: a chemical without movements, a dosing of 2019 as its
// first, today's stock 0 l -> -5 l). A first row dated at most LATE_ENTRY_DAYS before the day it was recorded is a late entry of
// an ordinary day (a delivery noted on Tuesday for Monday) and starts the stock on its own day, as before.
import { addDays, businessDayOf, dayToDate, isValidDay } from "./time";

export const LATE_ENTRY_DAYS = 7;

/** The stock's first day for its first recorded row: the row's day, or the recording day for a backfill. */
export function stockStartDay(rowDay: Date, recordedAt: Date): Date {
  const recorded = businessDayOf(recordedAt);
  return rowDay < dayToDate(addDays(recorded, -LATE_ENTRY_DAYS)) ? dayToDate(recorded) : rowDay;
}

/**
 * THE STOCK'S FIRST DAY, WHEN SOMEONE SET IT (Lili 2026-12-03 15:12-15:19 UTC, card a824641c): the opening stock's own date, or an
 * admin's later correction, stored on the chemical. A set day wins over the computed one above, the 7-day backfill rule included: a
 * chemical added today with an opening stock dated 2026-11-01 counts its dosing of 2026-11-03. Not set: the computed day, as before, so
 * no existing number changes until someone sets a date.
 */
export function effectiveStockStart(setDay: Date | null, computed: Date | undefined): Date | undefined {
  return setDay ?? computed;
}

/** "YYYY-MM-DD" of a stock-start day the user chose: a valid day, not after today (a stock cannot begin in the future). */
export function stockStartProblem(day: string, today: string): string | null {
  if (!isValidDay(day)) return "A kezdés dátuma érvényes nap legyen.";
  return day > today ? "A készlet kezdete nem lehet a jövőben." : null;
}
