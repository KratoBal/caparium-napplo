// The home page's "Mai teendők" list (Lili 2026-12-01 "legyen így" on the compact sample, 2026-12-02 on the warning box above it: "a felette levő figyelmeztető ablakra
// is tudunk vmi hasonlót"): the three things that wait for somebody today, as ONE list sorted by urgency: the missed daily measurement, the timed
// replacements (dose-due.ts) and the chemicals running low (notices.ts). Pure: the rows and their order, no database and no markup, so the order is tested
// on its own and the component only draws.

import type { DueItem } from "@/components/DosingForms";

/** A chemical at or below zero, or expected to run out soon (notices.ts runningOut). */
export type LowStock = { name: string; unit: string; level: number; daysLeft: number | null };

export type TodoKind = "measure" | "timed" | "stock";
export type TodoRow =
  | { kind: "measure"; key: string; rank: number; pools: string[] }
  | { kind: "timed"; key: string; rank: number; item: DueItem }
  | { kind: "stock"; key: string; rank: number; item: LowStock; out: boolean };

/**
 * Lower is more urgent. A missed measurement first, a late replacement (the later the sooner), the replacements due today, THEN a chemical at or below
 * zero (an order to place, not a task of the day's round: it must not push a replacement out of the three rows), then the nearest by days: a chemical
 * that lasts so many days and a replacement due in so many. The whole order is these numbers, in this one place.
 */
const MEASURE_RANK = -3_000_000;
const OVERDUE_RANK = -2_000_000;
const OUT_RANK = 0.5;
/**
 * A chemical still in stock whose consumption is unknown (no daysLeft): nothing says how soon it runs out, so it goes after every row that has a
 * day count, at the end of the stock rows (barracuda on #287: as 0 it went before a chemical already at zero). Finite, not Infinity: the sort
 * subtracts two ranks, and Infinity - Infinity is NaN.
 */
const UNKNOWN_DAYS_RANK = Number.MAX_SAFE_INTEGER;

const KIND_ORDER: Record<TodoKind, number> = { measure: 0, timed: 1, stock: 2 };

export function timedRank(state: DueItem["state"]): number {
  return state.kind === "OVERDUE" ? OVERDUE_RANK - state.daysLate : state.kind === "TODAY" ? 0 : state.daysLeft;
}

/** A chemical already at or below zero counts as out (ties go by name); otherwise the days it lasts, and an unknown day count last. */
export function stockRank(c: LowStock): number {
  return c.level <= 0 ? OUT_RANK : (c.daysLeft ?? UNKNOWN_DAYS_RANK);
}

export function buildTodo(input: { missedPools: string[]; timed: DueItem[]; stock: LowStock[] }): TodoRow[] {
  const rows: TodoRow[] = [];
  if (input.missedPools.length > 0) rows.push({ kind: "measure", key: "measure", rank: MEASURE_RANK, pools: input.missedPools });
  for (const item of input.timed) rows.push({ kind: "timed", key: `timed|${item.chemicalId}|${item.poolId}`, rank: timedRank(item.state), item });
  for (const item of input.stock) rows.push({ kind: "stock", key: `stock|${item.name}|${item.unit}`, rank: stockRank(item), item, out: item.level <= 0 });
  const label = (r: TodoRow) => (r.kind === "timed" ? `${r.item.pool} ${r.item.chemical}` : r.kind === "stock" ? r.item.name : "");
  return rows.sort((a, b) => a.rank - b.rank || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || label(a).localeCompare(label(b), "hu"));
}

/** What the rows behind "+ N további" are, by kind, for the footer's "(1 csere, 2 fogyó készlet)". */
export function hiddenByKind(rows: TodoRow[], visible: number): Record<TodoKind, number> {
  const out: Record<TodoKind, number> = { measure: 0, timed: 0, stock: 0 };
  for (const r of rows.slice(visible)) out[r.kind] += 1;
  return out;
}
