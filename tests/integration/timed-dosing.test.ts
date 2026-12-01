// The timed dosing (card 0f0e17d8; Lili 2026-12-01 10:22-10:30 UTC): a chemical's replacement interval and notice days, a pool's own values
// set where the dosing is recorded, the due list the home page shows, and the check-off that is an ordinary dosing (who, when, how much, the
// stock taken out) which restarts the count. Days in December 2026 (Budapest winter time, +01:00).
import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createChemical, invalidateDosing, saveDosing, setPoolNotInUse, stockLevels, updateChemical, updateChemicalSchema, dosingSchema } from "@/lib/dosing";
import { dueDosings } from "@/lib/dose-due";
import { AppError } from "@/lib/errors";
import { fixtures, rid } from "./fixtures";

let f: Awaited<ReturnType<typeof fixtures>>;
const unit: Record<string, string> = {};
const at = (d: string, t: string) => new Date(`${d}T${t}:00+01:00`);
const noon = (d: string) => at(d, "12:00");

beforeAll(async () => {
  f = await fixtures();
  for (const u of await prisma.unit.findMany()) unit[u.symbol] = u.id;
});

async function expectCode(p: Promise<unknown>, code: string) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e, `expected ${code}`).toBeInstanceOf(AppError);
  expect((e as AppError).code).toBe(code);
}

/** A fresh timed chemical per test (kept in g), so the tests do not meet in one chemical's history. */
let counter = 0;
async function timedChemical(interval: number | undefined, noticeDays?: number) {
  counter += 1;
  const name = `Teszt szén ${process.pid}-${counter}`;
  const r = (await createChemical(f.admin, { requestId: rid(), name, stockUnitId: unit.g, ...(interval !== undefined ? { replacementIntervalDays: interval } : {}), ...(noticeDays !== undefined ? { noticeDays } : {}) })) as { id: string };
  return { id: r.id, name };
}

const dose = (chemicalId: string, day: string, pool: string, quantity = "50", extra: Record<string, unknown> = {}, actor = f.aq1) =>
  saveDosing(actor, { requestId: rid(), performedAtLocal: `${day}T09:00`, poolId: f.pool(pool), chemicalId, quantity, unitId: unit.g, ...extra }, at(day, "09:00")) as Promise<{ dosingId: string }>;

const due = async (day: string, chemicalId: string) => (await dueDosings(noon(day))).filter((d) => d.chemicalId === chemicalId);

describe("a timed chemical (point 1): the interval and the notice days, bounded", () => {
  it("a chemical is created and changed with an interval and a notice; the notice defaults to 5; the audit says before and after", async () => {
    const plain = await timedChemical(undefined);
    expect(await prisma.chemical.findUniqueOrThrow({ where: { id: plain.id } })).toMatchObject({ replacementIntervalDays: null, noticeDays: 5 });
    await updateChemical(f.admin, plain.id, { requestId: rid(), replacementIntervalDays: 28, noticeDays: 6 });
    expect(await prisma.chemical.findUniqueOrThrow({ where: { id: plain.id } })).toMatchObject({ replacementIntervalDays: 28, noticeDays: 6 });
    const audit = await prisma.auditEntry.findFirstOrThrow({ where: { entityType: "Chemical", entityId: plain.id }, orderBy: { id: "desc" } });
    expect(audit.changes).toMatchObject({ replacementIntervalDays: { before: null, after: 28 }, noticeDays: { before: 5, after: 6 } });
    // back to not timed
    await updateChemical(f.admin, plain.id, { requestId: rid(), replacementIntervalDays: null });
    expect((await prisma.chemical.findUniqueOrThrow({ where: { id: plain.id } })).replacementIntervalDays).toBeNull();
  });

  it("a value out of bounds is refused by the schema and by the database; changing nothing is a 422", async () => {
    const c = await timedChemical(14);
    for (const bad of [0, -1, 3651, 1.5]) expect(() => updateChemicalSchema.parse({ requestId: rid(), replacementIntervalDays: bad })).toThrow();
    expect(() => updateChemicalSchema.parse({ requestId: rid(), noticeDays: -1 })).toThrow();
    expect(() => updateChemicalSchema.parse({ requestId: rid(), noticeDays: 366 })).toThrow();
    // the database holds the bounds as well, for a writer that skips the schema
    await expect(prisma.$executeRawUnsafe(`UPDATE "chemical" SET "replacementIntervalDays" = 0 WHERE "id" = '${c.id}'::uuid`)).rejects.toThrow(/chemical_timed_bounds/);
    await expectCode(updateChemical(f.admin, c.id, { requestId: rid(), replacementIntervalDays: 14 }), "NO_CHANGE");
  });

  it("only an administrator sets a chemical's timing", async () => {
    const c = await timedChemical(undefined);
    await expectCode(updateChemical(f.aq1, c.id, { requestId: rid(), replacementIntervalDays: 28 }), "ADMIN_ONLY");
  });
});

describe("the due list (points 3 and 4): nothing early, 5..1 and MA, then the days late", () => {
  it("a chemical with no dosing yet is not listed; a not timed chemical never is", async () => {
    const timed = await timedChemical(28);
    const plain = await timedChemical(undefined);
    await dose(plain.id, "2026-12-01", "SOZO");
    expect(await due("2026-12-29", timed.id)).toEqual([]);
    expect(await due("2026-12-29", plain.id)).toEqual([]);
  });

  it("the count follows the last dosing: hidden, then 5, 4, 3, 2, 1, MA, then late in growing days", async () => {
    const c = await timedChemical(28);
    await dose(c.id, "2026-12-01", "SOZO");
    // due 2026-12-29
    expect(await due("2026-12-23", c.id)).toEqual([]);
    const states = [];
    for (const d of ["2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2027-01-05"]) states.push((await due(d, c.id))[0]!.state);
    expect(states).toEqual([
      { kind: "COUNTDOWN", daysLeft: 5 },
      { kind: "COUNTDOWN", daysLeft: 4 },
      { kind: "COUNTDOWN", daysLeft: 3 },
      { kind: "COUNTDOWN", daysLeft: 2 },
      { kind: "COUNTDOWN", daysLeft: 1 },
      { kind: "TODAY" },
      { kind: "OVERDUE", daysLate: 1 },
      { kind: "OVERDUE", daysLate: 7 },
    ]);
    expect((await due("2026-12-29", c.id))[0]).toMatchObject({ chemical: c.name, dueDay: "2026-12-29", lastDay: "2026-12-01", intervalDays: 28, noticeDays: 5 });
  });

  it("a notice of 2 days on the chemical starts the count two days before", async () => {
    const c = await timedChemical(14, 2);
    await dose(c.id, "2026-12-01", "SOZO");
    // due 2026-12-15
    expect(await due("2026-12-12", c.id)).toEqual([]);
    expect((await due("2026-12-13", c.id))[0]!.state).toEqual({ kind: "COUNTDOWN", daysLeft: 2 });
  });

  it("the most late comes first, then today, then the nearest", async () => {
    const c = await timedChemical(10);
    await dose(c.id, "2026-12-01", "SOZO"); // due 12-11
    await dose(c.id, "2026-12-03", "NAGY"); // due 12-13
    const list = await due("2026-12-13", c.id);
    expect(list.map((d) => d.state.kind)).toEqual(["OVERDUE", "TODAY"]);
  });
});

describe("the check-off (point 5): an ordinary dosing, the stock goes down, the count restarts", () => {
  it("a late item is checked off by a dosing: who, when and how much are recorded, the stock is lower, and the late mark is gone", async () => {
    const c = await timedChemical(28);
    await dose(c.id, "2026-12-01", "SOZO", "50");
    expect((await due("2026-12-31", c.id))[0]!.state).toEqual({ kind: "OVERDUE", daysLate: 2 });
    const before = (await stockLevels(noon("2026-12-31"))).find((s) => s.id === c.id)!.level;
    const done = await dose(c.id, "2026-12-31", "SOZO", "60", {}, f.aq2);
    const row = await prisma.dosing.findUniqueOrThrow({ where: { id: done.dosingId }, include: { movement: true } });
    expect([row.performedById, row.quantity.toString(), row.movement?.quantity.toString()]).toEqual([f.aq2.id, "60", "-60"]);
    expect((await stockLevels(noon("2026-12-31"))).find((s) => s.id === c.id)!.level).toBeCloseTo(before - 60, 4);
    // the count starts again from the check-off, with the quantity of the last dosing to repeat
    expect(await due("2026-12-31", c.id)).toEqual([]);
    expect(await due("2027-01-22", c.id)).toEqual([]);
    const next = (await due("2027-01-26", c.id))[0]!;
    expect([next.dueDay, next.state, next.lastQuantity, next.lastDay]).toEqual(["2027-01-28", { kind: "COUNTDOWN", daysLeft: 2 }, "60", "2026-12-31"]);
  });

  it("invalidating the check-off takes the restart back: the earlier dosing counts again, late as before", async () => {
    const c = await timedChemical(28);
    await dose(c.id, "2026-12-01", "SOZO");
    const done = await dose(c.id, "2026-12-30", "SOZO");
    expect(await due("2026-12-30", c.id)).toEqual([]);
    await invalidateDosing(f.aq1, done.dosingId, { requestId: rid(), expectedVersion: 1, reason: "rossz medence" }, at("2026-12-30", "10:00"));
    expect((await due("2026-12-30", c.id))[0]!.state).toEqual({ kind: "OVERDUE", daysLate: 1 });
  });

  it("an inactive chemical is not listed", async () => {
    const c = await timedChemical(7);
    await dose(c.id, "2026-12-01", "SOZO");
    expect(await due("2026-12-08", c.id)).toHaveLength(1);
    await updateChemical(f.admin, c.id, { requestId: rid(), active: false });
    expect(await due("2026-12-08", c.id)).toEqual([]);
  });
});

describe("a pool's own values (point 2): set at the dosing, the chemical's where it has none", () => {
  it("a pool's interval overrides the chemical's for that pool only, and a null takes it back", async () => {
    const c = await timedChemical(28);
    await dose(c.id, "2026-12-01", "SOZO", "50", { schedule: { replacementIntervalDays: 14 } });
    await dose(c.id, "2026-12-01", "NAGY", "50");
    // SOZO is due on the 15th, NAGY on the 29th
    const on15 = await due("2026-12-15", c.id);
    expect(on15.map((d) => [d.poolId, d.state.kind, d.intervalDays])).toEqual([[f.pool("SOZO"), "TODAY", 14]]);
    expect((await due("2026-12-29", c.id)).find((d) => d.poolId === f.pool("NAGY"))!.state).toEqual({ kind: "TODAY" });
    // the next dosing of SOZO clears the override: the chemical's 28 days count again
    await dose(c.id, "2026-12-15", "SOZO", "50", { schedule: { replacementIntervalDays: null } });
    const sozo = (await due("2027-01-12", c.id)).find((d) => d.poolId === f.pool("SOZO"))!;
    expect([sozo.dueDay, sozo.intervalDays, sozo.state]).toEqual(["2027-01-12", 28, { kind: "TODAY" }]);
  });

  it("a pool's notice days override only the notice; an absent key leaves the other value as it was", async () => {
    const c = await timedChemical(14);
    await dose(c.id, "2026-12-01", "SOZO", "50", { schedule: { replacementIntervalDays: 21, noticeDays: 1 } });
    // due 12-22, notice 1: nothing on the 20th, the countdown on the 21st
    expect(await due("2026-12-20", c.id)).toEqual([]);
    expect((await due("2026-12-21", c.id))[0]!.state).toEqual({ kind: "COUNTDOWN", daysLeft: 1 });
    // a later dosing that sends only the notice keeps the pool's interval
    await dose(c.id, "2026-12-22", "SOZO", "50", { schedule: { noticeDays: 3 } });
    const row = await prisma.chemicalPoolSchedule.findFirstOrThrow({ where: { chemicalId: c.id, poolId: f.pool("SOZO") } });
    expect([row.replacementIntervalDays, row.noticeDays]).toEqual([21, 3]);
    // and the other way round: a dosing that sends only the interval keeps the pool's notice
    await dose(c.id, "2026-12-23", "SOZO", "50", { schedule: { replacementIntervalDays: 28 } });
    const kept = await prisma.chemicalPoolSchedule.findFirstOrThrow({ where: { chemicalId: c.id, poolId: f.pool("SOZO") } });
    expect([kept.replacementIntervalDays, kept.noticeDays]).toEqual([28, 3]);
  });

  it("a pool's interval makes a chemical without an interval of its own timed in that pool only", async () => {
    const c = await timedChemical(undefined);
    await dose(c.id, "2026-12-01", "SOZO", "50", { schedule: { replacementIntervalDays: 7 } });
    await dose(c.id, "2026-12-01", "NAGY");
    expect((await due("2026-12-08", c.id)).map((d) => d.poolId)).toEqual([f.pool("SOZO")]);
  });

  it("the change is in the dosing's audit entry, before and after; an unchanged value writes nothing; the schema holds the bounds", async () => {
    const c = await timedChemical(28);
    const first = await dose(c.id, "2026-12-01", "SOZO", "50", { schedule: { replacementIntervalDays: 14 } });
    const entry = await prisma.auditEntry.findFirstOrThrow({ where: { entityType: "Dosing", entityId: first.dosingId } });
    expect(entry.changes).toMatchObject({ poolIntervalDays: { before: null, after: 14 } });
    const same = await dose(c.id, "2026-12-02", "SOZO", "50", { schedule: { replacementIntervalDays: 14 } });
    const entry2 = await prisma.auditEntry.findFirstOrThrow({ where: { entityType: "Dosing", entityId: same.dosingId } });
    expect(Object.keys(entry2.changes as object)).not.toContain("poolIntervalDays");
    for (const bad of [0, 3651, 2.5]) expect(() => dosingSchema.parse({ requestId: rid(), poolId: f.pool("SOZO"), chemicalId: c.id, quantity: "1", unitId: unit.g, schedule: { replacementIntervalDays: bad } })).toThrow();
  });
});

describe("\"Itt már nem használjuk\" (review of #284): a pool switches one chemical's timed replacement off", () => {
  const off = (chemicalId: string, pool: string, notInUse: boolean, actor = f.aq1, requestId = rid()) =>
    setPoolNotInUse(actor, { requestId, chemicalId, poolId: f.pool(pool), notInUse }, noon("2026-12-02"));

  it("a pair that was dosed once and stands late disappears from the list, and only that pair; the other pool keeps counting", async () => {
    const c = await timedChemical(14);
    await dose(c.id, "2026-12-01", "SOZO");
    await dose(c.id, "2026-12-01", "NAGY");
    // both are late on the 20th
    expect((await due("2026-12-20", c.id)).map((d) => d.poolId).sort()).toEqual([f.pool("NAGY"), f.pool("SOZO")].sort());
    expect(await off(c.id, "SOZO", true)).toMatchObject({ changed: true });
    expect((await due("2026-12-20", c.id)).map((d) => d.poolId)).toEqual([f.pool("NAGY")]);
    // the dosing itself and its stock movement were not touched
    expect(await prisma.dosing.count({ where: { chemicalId: c.id, poolId: f.pool("SOZO"), status: "VALID" } })).toBe(1);
  });

  it("it works for a chemical with no row of the pool yet (the row is created, intervals null) and for a pool with its own interval", async () => {
    const c = await timedChemical(undefined);
    await dose(c.id, "2026-12-01", "SOZO", "50", { schedule: { replacementIntervalDays: 7 } });
    expect((await due("2026-12-09", c.id)).length).toBe(1);
    await off(c.id, "SOZO", true);
    expect(await due("2026-12-09", c.id)).toEqual([]);
    expect(await prisma.chemicalPoolSchedule.findFirstOrThrow({ where: { chemicalId: c.id, poolId: f.pool("SOZO") } })).toMatchObject({ notInUse: true, replacementIntervalDays: 7 });
    const d = await timedChemical(14);
    await dose(d.id, "2026-12-01", "NAGY");
    await off(d.id, "NAGY", true);
    expect(await prisma.chemicalPoolSchedule.findFirstOrThrow({ where: { chemicalId: d.id, poolId: f.pool("NAGY") } })).toMatchObject({ notInUse: true, replacementIntervalDays: null, noticeDays: null });
  });

  it("switching it back on lists the pair again from its last valid dosing; a new dosing while it is off does not switch it on", async () => {
    const c = await timedChemical(14);
    await dose(c.id, "2026-12-01", "SOZO");
    await off(c.id, "SOZO", true);
    await dose(c.id, "2026-12-03", "SOZO");
    expect(await due("2026-12-17", c.id)).toEqual([]);
    await off(c.id, "SOZO", false);
    const back = await due("2026-12-17", c.id);
    expect(back.map((d) => [d.dueDay, d.state])).toEqual([["2026-12-17", { kind: "TODAY" }]]);
  });

  it("the audit names the pair's row, before and after; the same state writes nothing; a replayed request is a no-op", async () => {
    const c = await timedChemical(14);
    await dose(c.id, "2026-12-01", "SOZO");
    const req = rid();
    await off(c.id, "SOZO", true, f.aq1, req);
    const row = await prisma.chemicalPoolSchedule.findFirstOrThrow({ where: { chemicalId: c.id, poolId: f.pool("SOZO") } });
    const entries = await prisma.auditEntry.findMany({ where: { entityType: "ChemicalPoolSchedule", entityId: row.id } });
    expect(entries.map((e) => e.changes)).toEqual([{ notInUse: { before: false, after: true } }]);
    expect(await off(c.id, "SOZO", true, f.aq1, req)).toMatchObject({ replayed: true });
    expect(await off(c.id, "SOZO", true)).toMatchObject({ changed: false });
    expect(await prisma.auditEntry.count({ where: { entityType: "ChemicalPoolSchedule", entityId: row.id } })).toBe(1);
    await off(c.id, "SOZO", false);
    expect((await prisma.auditEntry.count({ where: { entityType: "ChemicalPoolSchedule", entityId: row.id } }))).toBe(2);
  });

  it("a reader of the module and a module without access change nothing; an unknown chemical or pool is a 404", async () => {
    const c = await timedChemical(14);
    await dose(c.id, "2026-12-01", "SOZO");
    const reader = await prisma.user.create({ data: { loginId: `olvaso-adagolas-${rid()}`, fullName: "Olvasó Adagolás", role: "AQUARIST", passwordHash: "x" } });
    await prisma.modulePermission.create({ data: { userId: reader.id, module: "DOSING", level: "READ" } });
    await expectCode(off(c.id, "SOZO", true, { id: reader.id, role: "AQUARIST" }), "READ_ONLY");
    const none = await prisma.user.create({ data: { loginId: `nincs-adagolas-${rid()}`, fullName: "Nincs Adagolás", role: "AQUARIST", passwordHash: "x" } });
    await prisma.modulePermission.create({ data: { userId: none.id, module: "DOSING", level: "NONE" } });
    await expectCode(off(c.id, "SOZO", true, { id: none.id, role: "AQUARIST" }), "NO_ACCESS");
    expect(await prisma.chemicalPoolSchedule.count({ where: { chemicalId: c.id } })).toBe(0);
    await expectCode(setPoolNotInUse(f.aq1, { requestId: rid(), chemicalId: crypto.randomUUID(), poolId: f.pool("SOZO"), notInUse: true }), "CHEMICAL_NOT_FOUND");
    await expectCode(setPoolNotInUse(f.aq1, { requestId: rid(), chemicalId: c.id, poolId: crypto.randomUUID(), notInUse: true }), "POOL_NOT_FOUND");
  });
});
