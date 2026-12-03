// The opening stock with its own date and an admin's later correction of the stock's start (Lili 2026-12-03, card a824641c, acrobot
// 65898). Own chemicals, days in March 2033, used by no other integration file.
import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createChemical, recordMovement, saveDosing, stockLevels, updateChemical } from "@/lib/dosing";
import { AppError } from "@/lib/errors";
import { fixtures, rid } from "./fixtures";

let f: Awaited<ReturnType<typeof fixtures>>;
const unit: Record<string, string> = {};
// "today" of these tests: Lili adds the chemical on 2033-03-10, its opening stock is dated 2033-03-01
const NOW = new Date("2033-03-10T10:00:00+01:00");
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);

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

const newChem = async (name: string) => ((await createChemical(f.admin, { requestId: rid(), name, stockUnitId: unit.l }, NOW)) as { id: string }).id;
// the chemical's audit rows that change its stock start (its creation is a MASTER_CHANGE row too)
const startAudits = async (id: string) =>
  (await prisma.auditEntry.findMany({ where: { entityType: "Chemical", entityId: id, action: "MASTER_CHANGE" } })).filter((a) => "stockStartDay" in (a.changes as object));
const row = async (id: string) => (await stockLevels(later(60))).find((c) => c.id === id)!;
const dose = (id: string, local: string, q: string, min: number) =>
  saveDosing(f.admin, { requestId: rid(), performedAtLocal: local, poolId: f.pool("SOZO"), chemicalId: id, quantity: q, unitId: unit.l }, later(min));

describe("the opening stock with its own date (Lili's case)", () => {
  it("a chemical added today, opening stock dated 9 days back: a dosing after that day lowers the stock, one before it does not", async () => {
    const chem = await newChem("Kezdodatum szer");
    await recordMovement(f.admin, { requestId: rid(), chemicalId: chem, quantity: "10", unitId: unit.l, startDay: "2033-03-01" }, NOW);
    expect(await row(chem)).toMatchObject({ level: 10, stockStartDay: "2033-03-01", stockStartSet: true, stockTracked: true, openingStock: 10 });
    await dose(chem, "2033-03-03T09:00", "2", 1);
    expect(await row(chem)).toMatchObject({ level: 8, openingStock: 10 });
    // the day before the start: logged, the stock does not move
    await dose(chem, "2033-02-28T09:00", "3", 2);
    expect((await row(chem)).level).toBe(8);
    const line = await prisma.stockMovement.findFirstOrThrow({ where: { chemicalId: chem, type: "INTAKE" } });
    expect(line.businessDay.toISOString().slice(0, 10)).toBe("2033-03-01");
    expect((await startAudits(chem)).map((a) => a.changes)).toEqual([{ stockStartDay: { before: null, after: "2033-03-01" } }]);
  });

  it("the same case WITHOUT a date: the stock begins today, as before, and the dosing of 03-03 does not count", async () => {
    const chem = await newChem("Kezdodatum nelkul szer");
    await recordMovement(f.admin, { requestId: rid(), chemicalId: chem, quantity: "10", unitId: unit.l }, NOW);
    await dose(chem, "2033-03-03T09:00", "2", 1);
    expect(await row(chem)).toMatchObject({ level: 10, stockStartDay: "2033-03-10", stockStartSet: false, openingStock: 10 });
  });

  it("refuses a date in the future, one on a correction, and a second opening stock", async () => {
    const chem = await newChem("Kezdodatum tiltas szer");
    await expectCode(recordMovement(f.admin, { requestId: rid(), chemicalId: chem, quantity: "10", unitId: unit.l, startDay: "2033-03-11" }, NOW), "START_DAY");
    await expectCode(recordMovement(f.admin, { requestId: rid(), chemicalId: chem, quantity: "1", unitId: unit.l, type: "CORRECTION", startDay: "2033-03-01" }, NOW), "START_NOT_INTAKE");
    await recordMovement(f.admin, { requestId: rid(), chemicalId: chem, quantity: "10", unitId: unit.l, startDay: "2033-03-01" }, NOW);
    await expectCode(recordMovement(f.admin, { requestId: rid(), chemicalId: chem, quantity: "5", unitId: unit.l, startDay: "2033-02-01" }, later(1)), "START_SET");
    // a chemical that already has stock lines (no set day): the dated opening is refused too, the admin edit is the way
    const old = await newChem("Kezdodatum regi szer");
    await recordMovement(f.admin, { requestId: rid(), chemicalId: old, quantity: "4", unitId: unit.l }, NOW);
    await expectCode(recordMovement(f.admin, { requestId: rid(), chemicalId: old, quantity: "5", unitId: unit.l, startDay: "2033-03-01" }, later(1)), "START_SET");
    // an aquarist records no stock line at all (admin work, as before)
    await expectCode(recordMovement(f.aq1, { requestId: rid(), chemicalId: old, quantity: "5", unitId: unit.l, startDay: "2033-03-01" }, later(1)), "ADMIN_ONLY");
  });
});

describe("two dated openings of one chemical at once (barracuda on #295)", () => {
  it("one is stored, the other is the 409 START_SET, not a deadlock's 500", async () => {
    const chem = await newChem("Kezdodatum verseny szer");
    const open = (day: string) => recordMovement(f.admin, { requestId: rid(), chemicalId: chem, quantity: "10", unitId: unit.l, startDay: day }, NOW);
    const results = await Promise.allSettled([open("2033-03-01"), open("2033-03-02")]);
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === "rejected").map((r) => (r.reason instanceof AppError ? r.reason.code : String(r.reason)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(refused).toEqual(["START_SET"]);
    expect(await prisma.stockMovement.count({ where: { chemicalId: chem, status: "VALID" } })).toBe(1);
  });
});

describe("a chemical only dosed so far (a timed pad) has no stock to show", () => {
  it("its dosings give a computed start but no tracked stock; its first intake may still be dated, and the dosings from that day count", async () => {
    const chem = await newChem("Kezdodatum csak adagolt szer");
    await dose(chem, "2033-03-08T09:00", "1", 1);
    expect(await row(chem)).toMatchObject({ stockTracked: false, stockStartSet: false, stockStartDay: "2033-03-08" });
    await recordMovement(f.admin, { requestId: rid(), chemicalId: chem, quantity: "10", unitId: unit.l, startDay: "2033-03-05" }, later(2));
    expect(await row(chem)).toMatchObject({ stockTracked: true, stockStartSet: true, stockStartDay: "2033-03-05", level: 9, openingStock: 10 });
  });
});

describe("an admin corrects the stock's start of an existing chemical", () => {
  it("today's numbers stay until someone changes the date; the change counts the dosings from the new day and is logged", async () => {
    const chem = await newChem("Kezdes atiras szer");
    await recordMovement(f.admin, { requestId: rid(), chemicalId: chem, quantity: "10", unitId: unit.l }, NOW);
    await dose(chem, "2033-03-04T09:00", "2", 1);
    expect(await row(chem)).toMatchObject({ level: 10, stockStartDay: "2033-03-10", stockStartSet: false });
    // the opening intake is on 03-10: an earlier start keeps it and takes in the dosing of 03-04
    await updateChemical(f.admin, chem, { requestId: rid(), stockStartDay: "2033-03-02" }, later(2));
    expect(await row(chem)).toMatchObject({ level: 8, stockStartDay: "2033-03-02", stockStartSet: true });
    const [audit] = await startAudits(chem);
    expect(audit).toMatchObject({ changes: { stockStartDay: { before: null, after: "2033-03-02" } }, userId: f.admin.id });
    // the same day again is no change; a future day is refused; an aquarist cannot change it
    await expectCode(updateChemical(f.admin, chem, { requestId: rid(), stockStartDay: "2033-03-02" }, later(3)), "NO_CHANGE");
    await expectCode(updateChemical(f.admin, chem, { requestId: rid(), stockStartDay: "2033-03-11" }, later(3)), "START_DAY");
    await expectCode(updateChemical(f.aq1, chem, { requestId: rid(), stockStartDay: "2033-03-01" }, later(3)), "ADMIN_ONLY");
    // a second change logs the stored day as before
    await updateChemical(f.admin, chem, { requestId: rid(), stockStartDay: "2033-03-05" }, later(4));
    expect((await row(chem)).level).toBe(10);
    expect((await startAudits(chem)).map((a) => a.changes)).toEqual(
      expect.arrayContaining([{ stockStartDay: { before: null, after: "2033-03-02" } }, { stockStartDay: { before: "2033-03-02", after: "2033-03-05" } }]),
    );
    expect(await startAudits(chem)).toHaveLength(2);
  });
});
