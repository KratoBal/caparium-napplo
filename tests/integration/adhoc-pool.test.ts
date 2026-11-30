// THE AD-HOC POOL (Lili 2026-11-28, card 15aea8e8, task t-20261130-caparium-alkalmi-meres; src/lib/adhoc.ts). WHAT TURNS RED: a pool
// with no water measurement is not offered under a daily or weekly table; its ad-hoc measurement is refused, or saved without the row
// asking for it (a stale page of a former member); the row stays on the next day, or the pick adds a group membership; a pool not in
// use that day takes one; the Excel does not mark it, or marks a member's; it reaches the ZIMS export. Its own pool, days in July 2028.
import ExcelJS from "exceljs";
import { beforeAll, describe, expect, it } from "vitest";
import { createPool } from "@/lib/admin";
import { prisma } from "@/lib/db";
import type { AppError } from "@/lib/errors";
import { ADHOC_HEADER, buildWaterWorkbook } from "@/lib/exports/excel";
import { createZimsExport } from "@/lib/exports/zims";
import { createMeasurement, updateMeasurement } from "@/lib/measurements";
import { getGrid } from "@/lib/queries";
import { cest, fixtures, rid } from "./fixtures";

let f: Awaited<ReturnType<typeof fixtures>>;
beforeAll(async () => {
  f = await fixtures();
});

const code = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e as AppError).code);
const DAY = "2028-07-04";

describe("an ad-hoc pool on the daily and the weekly table", () => {
  it("is offered, takes a measurement for its day only, is marked in the Excel and stays out of the ZIMS", async () => {
    const tag = rid().replace(/[^a-z0-9]/gi, "").slice(-6).toUpperCase();
    const name = `Alkalmi sozo ${tag}`;
    // a pool with no water measurement (as the small salt tank), in use from 07-01
    const pool = ((await createPool(f.admin, { requestId: rid(), name, code: `ALKALMI_${tag}`, volumeLiters: "200", groupIds: [], noWaterMeasurement: true }, cest("2028-07-01T08:00"))) as { id: string }).id;
    const memberships = await prisma.groupMembership.count();
    const measure = (group: string, local: string, extra: Record<string, unknown>) =>
      createMeasurement(
        f.aq1,
        { requestId: rid(), groupId: f.group(group), poolId: pool, measuredAtLocal: local, ...extra } as Parameters<typeof createMeasurement>[1],
        cest(local),
      );

    // offered under the small tanks' table, not on it
    const before = (await getGrid(f.group("NAPI_KIS"), DAY))!;
    expect(before.layout.pools.map((p) => p.id)).not.toContain(pool);
    expect(before.adhocChoices).toContainEqual({ id: pool, name });
    // a member is never offered
    expect(before.adhocChoices.map((c) => c.id)).not.toContain(f.pool("RAGADOZOS"));

    // without the row asking for it, a non-member is still refused (a stale page of a former member)
    expect(await code(measure("NAPI_KIS", `${DAY}T09:00`, { parameterId: f.param("SAL"), value: "35" }))).toBe("NOT_IN_GROUP");
    // not in use that day: no ad-hoc measurement either
    expect(await code(measure("NAPI_KIS", "2028-06-30T09:00", { parameterId: f.param("SAL"), value: "35", adhoc: true }))).toBe("POOL_INACTIVE");

    const sal = (await measure("NAPI_KIS", `${DAY}T09:00`, { parameterId: f.param("SAL"), value: "35", adhoc: true })).measurement;
    // the weekly table too, with its dilution
    await measure("HETI", `${DAY}T09:05`, { parameterId: f.param("NO3"), value: "2", dilution: 5, diluentWater: "RO", adhoc: true });
    // a member of the day, on the same table, for the Excel and the ZIMS below
    const member = (
      await createMeasurement(
        f.aq1,
        { requestId: rid(), groupId: f.group("NAPI_KIS"), poolId: f.pool("RAGADOZOS"), parameterId: f.param("SAL"), value: "34", measuredAtLocal: `${DAY}T09:10`, adhoc: true },
        cest(`${DAY}T09:10`),
      )
    ).measurement;

    // on the day: its row after the members, marked, every column; no longer offered; no membership was made
    const day = (await getGrid(f.group("NAPI_KIS"), DAY))!;
    expect(day.layout.pools.at(-1)).toEqual({ id: pool, name, active: true, adhoc: true });
    expect(day.layout.pools.filter((p) => "adhoc" in p).map((p) => p.id)).toEqual([pool]);
    expect(day.adhocChoices.map((c) => c.id)).not.toContain(pool);
    expect(day.cells[`${pool}:${f.param("SAL")}`]?.value).toBe("35");
    expect(Object.keys(day.tickKinds)).not.toContain(pool);
    const weekly = (await getGrid(f.group("HETI"), DAY))!;
    expect(weekly.cells[`${pool}:${f.param("NO3")}`]).toMatchObject({ value: "10", baseValue: "2", dilution: 5, diluentWater: "RO" });
    expect(await prisma.groupMembership.count()).toBe(memberships);
    // the next day it is not on the table, it is offered again
    const next = (await getGrid(f.group("NAPI_KIS"), "2028-07-05"))!;
    expect(next.layout.pools.map((p) => p.id)).not.toContain(pool);
    expect(next.adhocChoices.map((c) => c.id)).toContain(pool);

    // corrected like any other measurement
    const fixed = await updateMeasurement(f.aq1, sal.id, { requestId: rid(), expectedVersion: 1, value: "35,5" }, cest(`${DAY}T09:30`));
    expect(fixed.measurement.value).toBe("35.5");
    // its time too (an ad-hoc measurement stays ad-hoc wherever it goes)
    const moved = await updateMeasurement(f.aq1, sal.id, { requestId: rid(), expectedVersion: 2, measuredAtLocal: `${DAY}T08:30` }, cest(`${DAY}T09:31`));
    expect(moved.measurement.measuredAt).toBe(cest(`${DAY}T08:30`).toISOString());
    // a member's measurement is not turned silently into an ad-hoc one (barracuda on #283): a pool that joined the table on
    // 07-03 has its 07-04 value refused on 07-02, where it was no member
    const joined = ((await createPool(f.admin, { requestId: rid(), name: `Uj tag ${tag}`, code: `UJTAG_${tag}`, volumeLiters: "300", groupIds: [f.group("NAPI_KIS")] }, cest("2028-07-03T08:00"))) as { id: string }).id;
    const own = (
      await createMeasurement(
        f.aq1,
        { requestId: rid(), groupId: f.group("NAPI_KIS"), poolId: joined, parameterId: f.param("SAL"), value: "34", measuredAtLocal: `${DAY}T10:00` },
        cest(`${DAY}T10:00`),
      )
    ).measurement;
    const moveOwn = (local: string) => updateMeasurement(f.admin, own.id, { requestId: rid(), expectedVersion: 1, measuredAtLocal: local }, cest(`${DAY}T10:05`));
    expect(await code(moveOwn("2028-07-02T10:00"))).toBe("NOT_IN_GROUP");
    // the control: within its membership the same move goes
    expect((await moveOwn("2028-07-03T10:00")).measurement.measuredAt).toBe(cest("2028-07-03T10:00").toISOString());

    // the Excel: on its day, "igen" in the last column; the member's row has none
    const { buffer } = await buildWaterWorkbook({ from: DAY, to: DAY, poolIds: [pool, f.pool("RAGADOZOS")] });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    const summary = wb.getWorksheet("Vízmérés teljes")!;
    const head = (summary.getRow(1).values as unknown[]).slice(1);
    const col = head.indexOf(ADHOC_HEADER) + 1;
    expect(col).toBe(head.length);
    const rows = (summary.getSheetValues().slice(2) as unknown[][]).map((v) => [v[3], v[4], v[col]]);
    expect(rows).toEqual([
      [name, "Sűrűség", "igen"],
      [name, "NO3", "igen"],
      // the member's name is not this test's (another file renames the pool, and the files' order differs in the CI)
      [expect.any(String), "Sűrűség", ""],
    ]);
    expect(wb.getWorksheet(name)!.getRow(2).getCell(col).value).toBe("igen");

    // the ZIMS: the member's measurement only, no file for the ad-hoc pool (Lili: the ZIMS is not touched)
    const run = await createZimsExport(f.aq1, { requestId: rid(), from: DAY, to: DAY, poolIds: [pool, f.pool("RAGADOZOS")], purpose: "PREVIEW" });
    const items = await prisma.exportItem.findMany({ where: { exportRunId: run.runId }, select: { measurementId: true } });
    expect(items.map((i) => i.measurementId)).toEqual([member.id]);
    const files = await prisma.exportFile.findMany({ where: { exportRunId: run.runId }, select: { poolId: true } });
    expect(files.map((x) => x.poolId)).toEqual([f.pool("RAGADOZOS")]);
  });
});
