// A pool's FIRST own reference range as a correction (Lili 2026-12-02, acrobot 64751/64753): the pool's earlier measurements, bound
// to the common range, move to it; the one-off repair does the same for the rows saved the wrong way before. The pools of NO3 here
// (Kis, Karantén, Ragadozós, Inkubátor) are no other spec's, and 2033-04 is no other spec's month: a range valid from the beginning
// of the history would otherwise judge another file's measurements in the shared database (water-mail sets Nagymedence's NO3 range).
import { beforeAll, describe, expect, it } from "vitest";
import { adoptReference, setReference } from "@/lib/admin";
import { prisma } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { createMeasurement } from "@/lib/measurements";
import { getGrid } from "@/lib/queries";
import { adoptCandidates, adoptFromTheStart, RANGE_HISTORY_START } from "@/lib/reference-adopt";
import { adoptRows } from "@/lib/reference-adopt-view";
import { cest, fixtures, rid } from "./fixtures";

let f: Awaited<ReturnType<typeof fixtures>>;
beforeAll(async () => {
  f = await fixtures();
});

async function code(p: Promise<unknown>) {
  return p.then(
    () => null,
    (err: unknown) => (err as AppError).code,
  );
}

const weekly = (pool: string, value: string, local: string) =>
  createMeasurement(f.aq1, { requestId: rid(), groupId: f.group("HETI"), poolId: f.pool(pool), parameterId: f.param("NO3"), value, measuredAtLocal: local }, cest(local));
const boundTo = async (measurementId: string) => (await prisma.measurement.findUniqueOrThrow({ where: { id: measurementId } })).referenceRangeId;
const cell = async (pool: string, day: string) => (await getGrid(f.group("HETI"), day))!.cells[`${f.pool(pool)}:${f.param("NO3")}`]!;
const common = () => prisma.referenceRange.findFirstOrThrow({ where: { parameterId: f.param("NO3"), poolId: null, validTo: null } });

describe("a first own range as a correction", () => {
  it("starts at the beginning of the history and takes the pool's earlier measurements over; another pool keeps the common band", async () => {
    const before = await weekly("KIS", "8,5", "2033-04-05T09:00");
    const otherPool = await weekly("KORALLOS", "8,5", "2033-04-05T09:05");
    const c = await common();
    expect(await boundTo(before.measurement.id)).toBe(c.id);
    const first = await cell("KIS", "2033-04-05");
    expect(first.range).toMatchObject({ min: c.min?.toString() ?? null, max: c.max?.toString() });

    const saved = (await setReference(f.admin, { requestId: rid(), parameterId: f.param("NO3"), poolId: f.pool("KIS"), min: null, max: "100", mode: "correction", reason: "elírás: a medence saját határa" }, cest("2033-04-06T10:00"))) as { id: string; measurementsMoved: number };
    expect(saved.measurementsMoved).toBe(1);
    const own = await prisma.referenceRange.findUniqueOrThrow({ where: { id: saved.id } });
    expect([own.poolId, own.max?.toString(), own.validFrom.toISOString(), own.validTo]).toEqual([f.pool("KIS"), "100", RANGE_HISTORY_START.toISOString(), null]);
    expect(await boundTo(before.measurement.id)).toBe(own.id);
    expect(await boundTo(otherPool.measurement.id)).toBe(c.id);
    // the earlier measurement is judged by the pool's own band now: 8,5 is far inside ≤ 100 (it was out of ≤ common before)
    const after = await cell("KIS", "2033-04-05");
    expect(after.range).toMatchObject({ max: "100" });
    expect(after.reference).toBe("IN_RANGE");
    expect((await cell("KORALLOS", "2033-04-05")).range).toMatchObject({ max: c.max?.toString() });
    // the audit names the row, the new start and how many measurements moved
    const audit = await prisma.auditEntry.findFirstOrThrow({ where: { entityId: own.id, action: "MASTER_CORRECTION" } });
    expect(audit.changes).toMatchObject({ max: { after: "100" }, measurementsMoved: { after: 1 } });
    expect(audit.reason).toBe("elírás: a medence saját határa");
    // a later measurement in the pool takes the own band as well
    const later = await weekly("KIS", "9", "2033-04-07T09:00");
    expect(await boundTo(later.measurement.id)).toBe(own.id);
  });

  it("a pool whose own range ended has nothing safe to start from", async () => {
    await setReference(f.admin, { requestId: rid(), parameterId: f.param("NO3"), poolId: f.pool("RAGADOZOS"), min: null, max: "60", mode: "change" }, cest("2033-04-06T11:00"));
    // ends the own range (validTo) the way a later change would, then the correction finds an ended row only
    await prisma.referenceRange.updateMany({ where: { parameterId: f.param("NO3"), poolId: f.pool("RAGADOZOS") }, data: { validTo: cest("2033-04-06T12:00") } });
    expect(await code(setReference(f.admin, { requestId: rid(), parameterId: f.param("NO3"), poolId: f.pool("RAGADOZOS"), min: null, max: "70", mode: "correction", reason: "elírás" }, cest("2033-04-06T13:00")))).toBe("NO_CURRENT");
  });
});

describe("the one-off repair for the rows saved a change and then corrected", () => {
  it("lists the row, moves the pool's measurements once, and a second run finds nothing", async () => {
    const before = await weekly("KARANTEN", "49", "2033-04-05T09:00");
    const c = await common();
    // Lili's way: a first save is a change (from the save on), the second a correction of that new row
    await setReference(f.admin, { requestId: rid(), parameterId: f.param("NO3"), poolId: f.pool("KARANTEN"), min: null, max: "10", mode: "change" }, cest("2033-04-06T14:00"));
    await setReference(f.admin, { requestId: rid(), parameterId: f.param("NO3"), poolId: f.pool("KARANTEN"), min: null, max: "70", mode: "correction", reason: "elírás" }, cest("2033-04-06T14:10"));
    expect(await boundTo(before.measurement.id)).toBe(c.id);
    expect((await cell("KARANTEN", "2033-04-05")).range).toMatchObject({ max: c.max?.toString() });

    const since = new Date(Date.now() - 5 * 60_000);
    const mine = (await adoptCandidates(prisma, since)).filter((x) => x.parameterCode === "NO3" && x.poolCode === "KARANTEN");
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ max: "70", toMove: 1 });

    const manifest: { id: string; previous: string | null }[] = [];
    await prisma.$transaction(async (tx) => {
      const range = await tx.referenceRange.findUniqueOrThrow({ where: { id: mine[0]!.rangeId } });
      expect((await adoptFromTheStart(tx, { range, actorId: f.admin.id, reason: "repair", manifest })).moved).toBe(1);
    });
    expect(manifest).toEqual([{ id: before.measurement.id, previous: c.id }]);
    expect(await boundTo(before.measurement.id)).toBe(mine[0]!.rangeId);
    expect((await cell("KARANTEN", "2033-04-05")).range).toMatchObject({ max: "70" });
    expect((await prisma.referenceRange.findUniqueOrThrow({ where: { id: mine[0]!.rangeId } })).validFrom.toISOString()).toBe(RANGE_HISTORY_START.toISOString());
    // idempotent: nothing is left to list
    expect((await adoptCandidates(prisma, since)).filter((x) => x.poolCode === "KARANTEN" && x.parameterCode === "NO3")).toEqual([]);
  });

  it("does not list an own range that was only changed (no correction), an old one, or a pool with an earlier own range", async () => {
    const since = new Date(Date.now() - 5 * 60_000);
    await weekly("INKUBATOR", "7", "2033-04-12T10:00");
    await setReference(f.admin, { requestId: rid(), parameterId: f.param("NO3"), poolId: f.pool("INKUBATOR"), min: null, max: "30", mode: "change" }, cest("2033-04-06T15:00"));
    const row = await prisma.referenceRange.findFirstOrThrow({ where: { parameterId: f.param("NO3"), poolId: f.pool("INKUBATOR"), validTo: null } });
    // a change only: the saver did not ask for the past
    expect((await adoptCandidates(prisma, since)).some((x) => x.rangeId === row.id)).toBe(false);
    // a correction on a row made long before `since` is none of this repair's business either
    await setReference(f.admin, { requestId: rid(), parameterId: f.param("NO3"), poolId: f.pool("INKUBATOR"), min: null, max: "31", mode: "correction", reason: "elírás" }, cest("2033-04-06T15:10"));
    expect((await adoptCandidates(prisma, new Date(Date.now() + 60_000))).some((x) => x.rangeId === row.id)).toBe(false);
    // ... and an own row that has an earlier sibling (a change after a change) overlaps nothing it could adopt
    await setReference(f.admin, { requestId: rid(), parameterId: f.param("NO3"), poolId: f.pool("INKUBATOR"), min: null, max: "32", mode: "change" }, cest("2033-04-06T16:00"));
    await setReference(f.admin, { requestId: rid(), parameterId: f.param("NO3"), poolId: f.pool("INKUBATOR"), min: null, max: "33", mode: "correction", reason: "elírás" }, cest("2033-04-06T16:10"));
    const open = await prisma.referenceRange.findFirstOrThrow({ where: { parameterId: f.param("NO3"), poolId: f.pool("INKUBATOR"), validTo: null } });
    expect((await adoptCandidates(prisma, since)).some((x) => x.rangeId === open.id)).toBe(false);
  });
});

describe("the settings page's re-link button (acrobot 64836)", () => {
  // Magnesium in Karantén and Ragadozós: no other spec sets a range for them. 2033-05, a month no other spec uses.
  const mg = (pool: string, value: string, local: string) =>
    createMeasurement(f.aq1, { requestId: rid(), groupId: f.group("HETI"), poolId: f.pool(pool), parameterId: f.param("MG"), value, measuredAtLocal: local }, cest(local));
  const mgCell = async (pool: string, day: string) => (await getGrid(f.group("HETI"), day))!.cells[`${f.pool(pool)}:${f.param("MG")}`]!;

  it("lists the row with names and what would move, does it once as an admin, records the moved measurements, and finds nothing the second time", async () => {
    const before = await mg("KARANTEN", "1300", "2033-05-02T09:00");
    const common = await prisma.referenceRange.findFirstOrThrow({ where: { parameterId: f.param("MG"), poolId: null, validTo: null } });
    // Lili's way: a first save is a change, the second a correction of that new row
    await setReference(f.admin, { requestId: rid(), parameterId: f.param("MG"), poolId: f.pool("KARANTEN"), min: "1250", max: "1290", mode: "change" }, cest("2033-05-03T14:00"));
    await setReference(f.admin, { requestId: rid(), parameterId: f.param("MG"), poolId: f.pool("KARANTEN"), min: "1250", max: "1290", mode: "correction", reason: "elírás" }, cest("2033-05-03T14:10"));
    expect(await boundTo(before.measurement.id)).toBe(common.id);
    expect((await mgCell("KARANTEN", "2033-05-02")).reference).toBe("IN_RANGE");

    const listed = (await adoptRows()).filter((r) => r.parameter === "Mg" || r.toMove > 0).filter((r) => r.pool === "Karantén");
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ pool: "Karantén", unit: "ppm", min: "1250", max: "1290", toMove: 1 });
    const rangeId = listed[0]!.rangeId;

    // an aquarist cannot press it; nothing moved
    expect(await code(adoptReference(f.aq1, { requestId: rid(), rangeId }))).toBe("ADMIN_ONLY");
    expect(await boundTo(before.measurement.id)).toBe(common.id);

    const done = (await adoptReference(f.admin, { requestId: rid(), rangeId })) as { measurementsMoved: number };
    expect(done.measurementsMoved).toBe(1);
    expect(await boundTo(before.measurement.id)).toBe(rangeId);
    expect((await mgCell("KARANTEN", "2033-05-02")).reference).toBe("HIGH");
    // the audit entry names the move and keeps what was moved with its previous binding
    const audit = (await prisma.auditEntry.findMany({ where: { entityId: rangeId, action: "MASTER_CORRECTION" }, orderBy: { at: "desc" } }))[0]!;
    expect(audit.changes).toMatchObject({ measurementsMoved: { after: 1 }, manifest: { after: [{ id: before.measurement.id, previous: common.id }] } });
    // a second press (a stale page) finds nothing to move, and the list no longer has the row
    expect(await code(adoptReference(f.admin, { requestId: rid(), rangeId }))).toBe("NOTHING_TO_MOVE");
    expect((await adoptRows()).some((r) => r.rangeId === rangeId)).toBe(false);
    expect(await code(adoptReference(f.admin, { requestId: rid(), rangeId: "00000000-0000-4000-8000-00000000dead" }))).toBe("NOT_FOUND");
  });

  it("a row saved as a change only is not offered, and the button refuses it", async () => {
    await mg("RAGADOZOS", "1300", "2033-05-02T09:05");
    await setReference(f.admin, { requestId: rid(), parameterId: f.param("MG"), poolId: f.pool("RAGADOZOS"), min: "1250", max: "1290", mode: "change" }, cest("2033-05-03T15:00"));
    const row = await prisma.referenceRange.findFirstOrThrow({ where: { parameterId: f.param("MG"), poolId: f.pool("RAGADOZOS"), validTo: null } });
    expect((await adoptRows()).some((r) => r.rangeId === row.id)).toBe(false);
    expect(await code(adoptReference(f.admin, { requestId: rid(), rangeId: row.id }))).toBe("NOTHING_TO_MOVE");
  });
});
