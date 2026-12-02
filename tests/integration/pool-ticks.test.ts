// The pool ticks of the daily water measurement (Lili 2026-10-29, task caparium-lili-nagyobb-m, item 8): visszamosás and
// rátöltés under the big pools, vízcsere under the small tanks; saved apart from the values, shown in the Excel (not in the PDF report, Lili
// 2026-10-29 22:01), never in the ZIMS export (its code does not read them). February 2029: a month no other spec uses (the database is shared across files).
import ExcelJS from "exceljs";
import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { ADHOC_HEADER, buildWaterWorkbook } from "@/lib/exports/excel";
import { createMeasurement } from "@/lib/measurements";
import { setPoolTick, ticksOfDay } from "@/lib/pool-ticks";
import { getGrid } from "@/lib/queries";
import { dayToDate } from "@/lib/time";
import { waterReport } from "@/lib/water-report";
import { waterReportPdf } from "@/lib/water-report-pdf";
import { readPdfLines } from "../support/pdf-readback";
import { fixtures, rid } from "./fixtures";

let f: Awaited<ReturnType<typeof fixtures>>;
beforeAll(async () => {
  f = await fixtures();
});
const code = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e as AppError).code);

const DAY = "2029-02-14"; // winter time: UTC+1
const now = new Date(`${DAY}T10:00:00+01:00`);
const tick = (pool: string, kind: "BACKWASH" | "BACKWASH_2" | "BACKWASH_3" | "TOPUP" | "TOPUP_SW" | "TOPUP_RO" | "WATER_CHANGE", done: boolean, group = "NAPI_NAGY", at = now, actor = f.aq1) =>
  setPoolTick(actor, { requestId: rid(), groupId: f.group(group), poolId: f.pool(pool), day: DAY, kind, done }, at);

describe("the pool ticks", () => {
  it("an aquarist ticks and unticks today's pool; the same request twice is one change; the grid carries them", async () => {
    await tick("NAGY", "BACKWASH", true);
    await tick("NAGY", "TOPUP_SW", true);
    const req = rid();
    const input = { requestId: req, groupId: f.group("NAPI_NAGY"), poolId: f.pool("NAGY"), day: DAY, kind: "BACKWASH" as const, done: false };
    expect((await setPoolTick(f.aq1, input, now)).replayed).toBe(false);
    expect((await setPoolTick(f.aq1, input, now)).replayed).toBe(true);
    expect(await ticksOfDay(DAY)).toEqual({ [`${f.pool("NAGY")}:TOPUP_SW`]: true });
    const grid = await getGrid(f.group("NAPI_NAGY"), DAY);
    // Lili 2026-11-01 23:30-23:32 UTC: "Rátöltés" first; the Nagymedence's backwash is its three sand filters, the others' one tick
    // Lili 2026-12-02 (acrobot 64875, 64876): the top-up of every pool of this group is two ticks, SW and RO
    expect(grid?.tickKinds[f.pool("NAGY")]).toEqual(["TOPUP_SW", "TOPUP_RO", "BACKWASH", "BACKWASH_2", "BACKWASH_3"]);
    expect(grid?.tickKinds[f.pool("KIS")]).toEqual(["TOPUP_SW", "TOPUP_RO", "BACKWASH"]);
    expect(grid?.ticks).toEqual({ [`${f.pool("NAGY")}:TOPUP_SW`]: true });
    // unticking what is not ticked changes nothing
    await tick("NAGY", "BACKWASH", false);
    expect(Object.keys(await ticksOfDay(DAY))).toHaveLength(1);
    await tick("NAGY", "BACKWASH", true); // back on for the reports below
    // the small tanks have their own kind, and a weekly group has none
    await tick("KORALLOS", "WATER_CHANGE", true, "NAPI_KIS");
    expect(Object.keys(await ticksOfDay(DAY)).sort()).toEqual([`${f.pool("KORALLOS")}:WATER_CHANGE`, `${f.pool("NAGY")}:BACKWASH`, `${f.pool("NAGY")}:TOPUP_SW`].sort());
    // the small tanks keep their one tick: no SW and RO there
    expect(await code(tick("KORALLOS", "TOPUP_SW", true, "NAPI_KIS"))).toBe("TICK_NOT_FOR_GROUP");
    expect(Object.values((await getGrid(f.group("HETI"), DAY))!.tickKinds).flat()).toEqual([]);
  });

  it("refuses a kind the group does not have, a pool that is not in the group, another day for an aquarist; an admin may", async () => {
    expect(await code(tick("NAGY", "WATER_CHANGE", true))).toBe("TICK_NOT_FOR_GROUP");
    // the second and third sand filter are the Nagymedence's only
    expect(await code(tick("KIS", "BACKWASH_2", true))).toBe("TICK_NOT_FOR_GROUP");
    expect(await code(tick("KORALLOS", "BACKWASH", true, "NAPI_NAGY"))).toBe("POOL_NOT_IN_GROUP");
    // the older single top-up is not offered any more: it cannot be set, only taken off (the page shows it on the days that have it)
    expect(await code(tick("NAGY", "TOPUP", true))).toBe("TICK_NOT_FOR_GROUP");
    expect(await code(tick("NAGY", "TOPUP", false, "NAPI_NAGY", new Date("2029-02-15T10:00:00+01:00")))).toBe("NOT_TODAY");
    await tick("KARANTEN", "BACKWASH", true, "NAPI_NAGY", new Date("2029-02-15T10:00:00+01:00"), f.admin); // an admin, another day
    expect(Object.keys(await ticksOfDay(DAY))).toContain(`${f.pool("KARANTEN")}:BACKWASH`);
    await tick("KARANTEN", "BACKWASH", false, "NAPI_NAGY", new Date("2029-02-15T10:00:00+01:00"), f.admin);
  });

  it("the Excel carries 'volt' (and SW, RO for the top-up) once per pool and day under its column, on the first row; the PDF report does not show them", async () => {
    const measure = (param: string, value: string, time: string) =>
      createMeasurement(
        f.aq1,
        { requestId: rid(), groupId: f.group("NAPI_NAGY"), poolId: f.pool("NAGY"), parameterId: f.param(param), value, measuredAtLocal: `${DAY}T${time}` },
        new Date(`${DAY}T${time}:00+01:00`),
      );
    await measure("PH", "8,1", "09:00");
    await measure("TEMP", "24", "09:05");
    // the Nagymedence's first sand filter (its BACKWASH, on above) and its third; the Kismedence's one backwash
    await tick("NAGY", "BACKWASH_3", true);
    await tick("NAGY", "TOPUP_RO", true); // the SW is on from the first test: "SW, RO" in the cell
    await tick("KIS", "BACKWASH", true);
    await createMeasurement(
      f.aq1,
      { requestId: rid(), groupId: f.group("NAPI_NAGY"), poolId: f.pool("KIS"), parameterId: f.param("PH"), value: "8,2", measuredAtLocal: `${DAY}T09:10` },
      new Date(`${DAY}T09:10:00+01:00`),
    );
    const { buffer } = await buildWaterWorkbook({ from: DAY, to: DAY, poolIds: [f.pool("NAGY"), f.pool("KIS")] });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    const ticksOf = (ws: ExcelJS.Worksheet, r: number) => [12, 13, 14, 15, 16, 17].map((c) => ws.getRow(r).getCell(c).value ?? "");
    for (const name of ["Vízmérés teljes", "Nagymedence", "Kismedence"]) {
      const ws = wb.getWorksheet(name)!;
      // Lili 2026-11-01 23:30-23:32 UTC: "Rátöltés" first, the Nagymedence's sand filters HSZ1-HSZ3
      expect((ws.getRow(1).values as unknown[]).slice(12), name).toEqual(["Rátöltés", "Visszamosás", "HSZ1", "HSZ2", "HSZ3", "Vízcsere", ADHOC_HEADER]);
    }
    for (const name of ["Vízmérés teljes", "Nagymedence"]) {
      const ws = wb.getWorksheet(name)!;
      expect(ticksOf(ws, 2), name).toEqual(["SW, RO", "", "volt", "", "volt", ""]); // the first row of the pool and the day
      expect(ticksOf(ws, 3), name).toEqual(["", "", "", "", "", ""]); // the second row of the same day: not repeated
    }
    // the Kismedence's backwash under "Visszamosás", not under HSZ1
    expect(ticksOf(wb.getWorksheet("Kismedence")!, 2)).toEqual(["", "volt", "", "", "", ""]);
    // Lili (acrobot msg 38143, 2026-10-29 22:01): the ticks are NOT in the PDF report, only in the Excel
    const report = await waterReport(DAY);
    expect(report.pools.find((p) => p.pool === "Nagymedence")).toBeDefined();
    const lines = await readPdfLines(await waterReportPdf(report));
    expect(lines.find((l) => l.startsWith("Nagymedence"))).toBe("Nagymedence");
    expect(lines.join("\n")).not.toMatch(/visszamos|rátölt|vízcsere/i);
  });
});

describe("the older single top-up (Lili 2026-12-02: the old measurements stay as they were)", () => {
  it("a day that has it keeps 'volt' in the Excel and shows the tick on the grid; it can be taken off, never set again", async () => {
    const poolId = f.pool("KARANTEN");
    // written the way the old page did (the API does not set it any more)
    await prisma.poolTick.create({ data: { poolId, businessDay: dayToDate(DAY), kind: "TOPUP", createdById: f.aq1.id } });
    await createMeasurement(
      f.aq1,
      { requestId: rid(), groupId: f.group("NAPI_NAGY"), poolId, parameterId: f.param("PH"), value: "8,0", measuredAtLocal: `${DAY}T09:20` },
      new Date(`${DAY}T09:20:00+01:00`),
    );
    expect((await getGrid(f.group("NAPI_NAGY"), DAY))!.ticks[`${poolId}:TOPUP`]).toBe(true);
    const book = async () => {
      const { buffer } = await buildWaterWorkbook({ from: DAY, to: DAY, poolIds: [poolId] });
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buffer as unknown as ArrayBuffer);
      return wb.getWorksheet("Karantén")!.getRow(2).getCell(12).value ?? "";
    };
    expect(await book()).toBe("volt");
    // taken off: gone from the grid and the Excel; set again: refused
    await tick("KARANTEN", "TOPUP", false);
    expect((await getGrid(f.group("NAPI_NAGY"), DAY))!.ticks[`${poolId}:TOPUP`]).toBeUndefined();
    expect(await book()).toBe("");
    expect(await code(tick("KARANTEN", "TOPUP", true))).toBe("TICK_NOT_FOR_GROUP");
    // and on that day the two new boxes work as everywhere
    await tick("KARANTEN", "TOPUP_RO", true);
    expect(await book()).toBe("RO");
  });
});
