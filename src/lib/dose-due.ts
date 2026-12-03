// The timed dosing's due list (card 0f0e17d8; Lili 2026-12-01 10:22-10:30 UTC): for every active TIMED chemical and every pool in use
// that has a valid dosing of it, the day it is due again and what the home page shows for it. Computed when the page is shown, nothing is
// stored (the notices' way, notices.ts): the last VALID dosing of the chemical in the pool plus the interval, so a check-off (a new
// dosing, which also takes its stock out) restarts the count and an invalidation takes the restart back.

import { prisma } from "./db";
import { DEFAULT_NOTICE_DAYS, dueDayOfSchedule, effectiveSchedule, scheduleState, type ScheduleState } from "./dose-schedule";
import { pickValid } from "./master";
import { poolInUse } from "./pool-periods";
import { businessDayOf, dateToDay, dayToDate } from "./time";

export type DueDosing = {
  chemicalId: string;
  chemical: string;
  poolId: string;
  pool: string;
  /** the last valid dosing of this chemical in this pool: its day, amount and unit (a check-off repeats them) */
  lastDay: string;
  lastQuantity: string;
  lastUnitId: string;
  lastUnit: string;
  /** the interval that counted: whole days, or calendar months (exactly one is set) */
  intervalDays: number | null;
  intervalMonths: number | null;
  noticeDays: number;
  dueDay: string;
  state: Exclude<ScheduleState, { kind: "HIDDEN" }>;
};

/** How urgent a state is, for the order of the list: the latest first, then today, then the nearest. */
const rank = (s: DueDosing["state"]) => (s.kind === "OVERDUE" ? -1_000_000 + -s.daysLate : s.kind === "TODAY" ? 0 : s.daysLeft);

/**
 * The due list at `now`: what the home page shows, the pairs inside their notice window, due today or late.
 */
export async function dueDosings(now = new Date()): Promise<DueDosing[]> {
  const today = businessDayOf(now);
  const chemicals = await prisma.chemical.findMany({
    where: {
      active: true,
      OR: [
        { replacementIntervalDays: { not: null } },
        { replacementIntervalMonths: { not: null } },
        { poolSchedules: { some: { OR: [{ replacementIntervalDays: { not: null } }, { replacementIntervalMonths: { not: null } }] } } },
      ],
    },
    include: { names: true, stockUnit: true, poolSchedules: true },
  });
  if (chemicals.length === 0) return [];
  const chemIds = chemicals.map((c) => c.id);
  // the last valid dosing per (chemical, pool): newest day first, then newest time, the first of each pair
  const last = await prisma.dosing.findMany({
    where: { status: "VALID", chemicalId: { in: chemIds }, businessDay: { lte: dayToDate(today) }, pool: poolInUse(today) },
    orderBy: [{ businessDay: "desc" }, { performedAt: "desc" }],
    distinct: ["chemicalId", "poolId"],
    include: { unit: true, pool: { include: { names: true } } },
  });
  const chemById = new Map(chemicals.map((c) => [c.id, c]));
  const out: DueDosing[] = [];
  for (const d of last) {
    const chem = chemById.get(d.chemicalId)!;
    const override = chem.poolSchedules.find((p) => p.poolId === d.poolId) ?? null;
    const eff = effectiveSchedule({ replacementIntervalDays: chem.replacementIntervalDays, replacementIntervalMonths: chem.replacementIntervalMonths, noticeDays: chem.noticeDays ?? DEFAULT_NOTICE_DAYS }, override);
    if (!eff) continue;
    const lastDay = dateToDay(d.businessDay);
    const dueDay = dueDayOfSchedule(lastDay, eff);
    const state = scheduleState(today, dueDay, eff.noticeDays);
    // a pair outside its notice window is not on the list (the list holds what the home page shows)
    if (state.kind === "HIDDEN") continue;
    out.push({
      chemicalId: chem.id,
      chemical: pickValid(chem.names, now)?.name ?? chem.names.at(-1)?.name ?? "?",
      poolId: d.poolId,
      pool: pickValid(d.pool.names, now)?.displayName ?? d.pool.code,
      lastDay,
      lastQuantity: d.quantity.toString(),
      lastUnitId: d.unitId,
      lastUnit: d.unit.symbol,
      intervalDays: eff.intervalDays ?? null,
      intervalMonths: eff.intervalMonths ?? null,
      noticeDays: eff.noticeDays,
      dueDay,
      state,
    });
  }
  return out.sort((a, b) => rank(a.state) - rank(b.state) || a.pool.localeCompare(b.pool, "hu") || a.chemical.localeCompare(b.chemical, "hu"));
}

/** The list as the client component takes it: strings and numbers only (a Decimal or a Date does not cross to a client component). */
export function dueItems(list: DueDosing[]) {
  return list.map((d) => ({ chemicalId: d.chemicalId, chemical: d.chemical, poolId: d.poolId, pool: d.pool, lastQuantity: d.lastQuantity, lastUnitId: d.lastUnitId, lastUnit: d.lastUnit, dueDay: d.dueDay, state: d.state }));
}

/** The effective values of every (chemical, pool) pair, for the dosing form's fields: the chemical's own and the pool's override. */
export async function scheduleValues() {
  const chemicals = await prisma.chemical.findMany({ where: { active: true }, include: { poolSchedules: true } });
  const own: Record<string, { replacementIntervalDays: number | null; replacementIntervalMonths: number | null; noticeDays: number }> = {};
  const pool: Record<string, { replacementIntervalDays: number | null; replacementIntervalMonths: number | null; noticeDays: number | null; notInUse: boolean }> = {};
  for (const c of chemicals) {
    own[c.id] = { replacementIntervalDays: c.replacementIntervalDays, replacementIntervalMonths: c.replacementIntervalMonths, noticeDays: c.noticeDays };
    for (const p of c.poolSchedules) pool[`${c.id}|${p.poolId}`] = { replacementIntervalDays: p.replacementIntervalDays, replacementIntervalMonths: p.replacementIntervalMonths, noticeDays: p.noticeDays, notInUse: p.notInUse };
  }
  return { own, pool };
}
