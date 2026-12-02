// The home page's one list of what waits today (Lili 2026-12-02): the order across the three kinds, and what the footer counts behind the cap.
import { describe, expect, it } from "vitest";
import type { DueItem } from "@/components/DosingForms";
import { buildTodo, hiddenByKind, stockRank, timedRank, type LowStock } from "@/lib/todo-list";

const due = (id: string, state: DueItem["state"], pool = "Karantén"): DueItem => ({
  chemicalId: id,
  chemical: `Szer ${id}`,
  poolId: `p-${id}`,
  pool,
  lastQuantity: "10",
  lastUnitId: "u",
  lastUnit: "g",
  dueDay: "2026-12-02",
  state,
});
const low = (name: string, level: number, daysLeft: number | null): LowStock => ({ name, unit: "g", level, daysLeft });
const keys = (rows: ReturnType<typeof buildTodo>) => rows.map((r) => r.key);

describe("timedRank and stockRank", () => {
  it("a later late replacement ranks before an earlier one, then today, then the nearest", () => {
    expect(timedRank({ kind: "OVERDUE", daysLate: 5 })).toBeLessThan(timedRank({ kind: "OVERDUE", daysLate: 2 }));
    expect(timedRank({ kind: "OVERDUE", daysLate: 1 })).toBeLessThan(timedRank({ kind: "TODAY" }));
    expect(timedRank({ kind: "TODAY" })).toBeLessThan(timedRank({ kind: "COUNTDOWN", daysLeft: 1 }));
    expect(timedRank({ kind: "COUNTDOWN", daysLeft: 1 })).toBeLessThan(timedRank({ kind: "COUNTDOWN", daysLeft: 3 }));
  });

  it("a chemical at or below zero ranks after the replacements due today and before one that lasts days; the nearer to running out the sooner", () => {
    expect(timedRank({ kind: "TODAY" })).toBeLessThan(stockRank(low("a", -7, null)));
    expect(stockRank(low("a", -7, null))).toBe(stockRank(low("b", 0, null)));
    expect(stockRank(low("b", 0, null))).toBeLessThan(stockRank(low("c", 12, 1.5)));
    expect(stockRank(low("c", 12, 1.5))).toBeLessThan(stockRank(low("d", 30, 2.9)));
  });

  // barracuda on #287: an unknown day count is not 0; a chemical in stock with no consumption figure goes after the ones that have one
  it("a chemical in stock with an unknown day count ranks after one at zero and after one that lasts days", () => {
    const unknown = stockRank(low("e", 40, null));
    expect(stockRank(low("b", 0, null))).toBeLessThan(unknown);
    expect(stockRank(low("d", 30, 2.9))).toBeLessThan(unknown);
    expect(Number.isFinite(unknown)).toBe(true);
  });
});

describe("buildTodo: one list, the most urgent first", () => {
  const timed = [due("a", { kind: "OVERDUE", daysLate: 5 }), due("b", { kind: "TODAY" }), due("c", { kind: "COUNTDOWN", daysLeft: 3 })];
  const stock = [low("Teszt kalcium", 0, null), low("Szén", 8, 1.2)];

  it("the missed measurement first, then the late replacement, today's, the chemical at zero, then the nearest ones by days", () => {
    const rows = buildTodo({ missedPools: ["Inkubátor", "Karantén"], timed, stock });
    expect(keys(rows)).toEqual(["measure", "timed|a|p-a", "timed|b|p-b", "stock|Teszt kalcium|g", "stock|Szén|g", "timed|c|p-c"]);
  });

  it("without a missed measurement there is no measurement row; with nothing at all the list is empty", () => {
    expect(keys(buildTodo({ missedPools: [], timed: [], stock: [] }))).toEqual([]);
    expect(keys(buildTodo({ missedPools: [], timed: [], stock: [low("Szén", 8, 1.2)] }))).toEqual(["stock|Szén|g"]);
  });

  it("a tie goes to the replacement before the chemical, then by name", () => {
    const rows = buildTodo({ missedPools: [], timed: [due("z", { kind: "COUNTDOWN", daysLeft: 2 })], stock: [low("Alfa", 5, 2)] });
    expect(keys(rows)).toEqual(["timed|z|p-z", "stock|Alfa|g"]);
  });

  it("the stock rows end with the unknown day counts, by name, and the order is stable with two of them", () => {
    const rows = buildTodo({
      missedPools: [],
      timed: [due("c", { kind: "COUNTDOWN", daysLeft: 3 })],
      stock: [low("Zöld", 20, null), low("Nulla", 0, null), low("Alga", 15, null), low("Szén", 8, 1.2)],
    });
    expect(keys(rows)).toEqual(["stock|Nulla|g", "stock|Szén|g", "timed|c|p-c", "stock|Alga|g", "stock|Zöld|g"]);
  });

  it("a chemical out is marked out; one that lasts is not", () => {
    const rows = buildTodo({ missedPools: [], timed: [], stock: [low("Nulla", 0, null), low("Negatív", -3, null), low("Van", 4, 2)] });
    expect(rows.map((r) => (r.kind === "stock" ? [r.item.name, r.out] : null))).toEqual([
      ["Negatív", true],
      ["Nulla", true],
      ["Van", false],
    ]);
  });
});

describe("hiddenByKind: what stands behind the cap", () => {
  it("counts the rows after the visible ones, by kind", () => {
    const rows = buildTodo({
      missedPools: ["Inkubátor"],
      timed: [due("a", { kind: "OVERDUE", daysLate: 5 }), due("b", { kind: "TODAY" }), due("c", { kind: "COUNTDOWN", daysLeft: 3 })],
      stock: [low("Teszt kalcium", 0, null), low("Szén", 8, 1.2)],
    });
    // rows: measure, late replacement, today's, out, low, nearest: after the three shown, one replacement is left behind two chemicals and... counted by kind
    expect(hiddenByKind(rows, 3)).toEqual({ measure: 0, timed: 1, stock: 2 });
    expect(hiddenByKind(rows, 6)).toEqual({ measure: 0, timed: 0, stock: 0 });
    expect(hiddenByKind(rows, 0)).toEqual({ measure: 1, timed: 3, stock: 2 });
  });
});
