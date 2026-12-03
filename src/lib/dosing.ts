// Chemical dosing and its stock (adatmodell 13.; ADA-01..ADA-06, JAV-09, R-16).
// A dosing (pool, chemical, amount, unit, who) writes its USAGE movement in the same transaction, in the
// chemical's stock unit; its change or invalidation changes the movement the same way, so the log and
// the stock cannot drift apart. The stock level is the sum of the valid movements, never stored; a
// negative level is allowed and flagged (R-16). The day's lock is the DOSING journal day (midnight).
// NY-08 default (temporary, documented): no starting stock; intake is admin work.

import { z } from "zod";
import { diffFields, writeAudit } from "./audit";
import { poolIsOn } from "./pool-periods";
import { prisma, type Tx } from "./db";
import { canonicalDecimal, compareDecimal, parseDecimalInput } from "./decimal";
import { AppError } from "./errors";
import { ensureJournalDay, FIRST_NAME_FROM, moduleLevel, monogramResolver, nameAt, pickValid, validAt } from "./master";
import { requireReason } from "./reasons";
import type { Actor } from "./measurements";
import { closedAt } from "./measurements";
import { MAX_INTERVAL_DAYS, MAX_INTERVAL_MONTHS, MAX_NOTICE_DAYS } from "./dose-schedule";
import { canCreate, canModify, effectiveNow } from "./permissions";
import { effectiveStockStart, stockStartDay, stockStartProblem } from "./stock-start";
import { addDays, businessDayOf, dateToDay, dayToDate, resolveLocalDateTime } from "./time";

const requestId = z.string().min(8).max(100);
const reason = z.string().trim().min(3, "Az indoklás legalább 3 karakter legyen.").max(500);
const safeText = (max: number) => z.string().trim().min(1).max(max).refine((v) => !/^[=+\-@\t\r]/.test(v), "A szöveg nem kezdődhet =, +, -, @ jellel.");

/**
 * The amount in the chemical's stock unit (JAV-09): only within one dimension. The chemical's row FOR SHARE first, in
 * the save's own transaction (a dosing, its change, a stock line): a change of its stock unit or its activity
 * (updateChemical, FOR NO KEY UPDATE) waits for this save, and this one for it. The foreign key of the inserted row
 * holds only FOR KEY SHARE, which does not meet FOR NO KEY UPDATE (barracuda on #92). Exported for that test.
 */
export async function toStockUnit(tx: Tx, chemicalId: string, quantity: string, unitId: string) {
  await tx.$queryRaw`SELECT "id" FROM "chemical" WHERE "id" = ${chemicalId}::uuid FOR SHARE`;
  const chem = await tx.chemical.findUnique({ where: { id: chemicalId }, include: { stockUnit: true } });
  if (!chem) throw new AppError(404, "CHEMICAL_NOT_FOUND", "A vegyszer nem található.");
  const unit = await tx.unit.findUnique({ where: { id: unitId } });
  if (!unit) throw new AppError(422, "UNIT_NOT_FOUND", "Ismeretlen mértékegység.");
  if (unit.dimension !== chem.stockUnit.dimension) {
    throw new AppError(422, "UNIT_DIMENSION", `Ez a vegyszer ${chem.stockUnit.symbol} egységben van nyilvántartva; ${unit.symbol} egységben nem adagolható (átváltás nélkül).`);
  }
  const v = parseDecimalInput(quantity);
  if (v === null || compareDecimal(v, "0") <= 0) throw new AppError(422, "INVALID_VALUE", "A mennyiség pozitív szám legyen.");
  const inStock = Math.round(((Number(v) * Number(unit.factorToBase ?? 1)) / Number(chem.stockUnit.factorToBase ?? 1)) * 10000) / 10000;
  // review note on #15: an amount too small for the stock unit would round to 0 and fail the sign check
  // with a 500; fixed digits also keep a tiny or huge number out of the "1e-7" form
  if (inStock === 0) throw new AppError(422, "ZERO_IN_STOCK", `Ez a mennyiség a készlet egységében (${chem.stockUnit.symbol}) nullára kerekedik; adj meg nagyobbat.`);
  return { chem, unit, value: v, inStock: inStock.toFixed(4).replace(/\.?0+$/, "") };
}

// Lili 2026-12-03: a replacement interval is in days (a week is seven) OR in calendar months, never both. The keys are written as a pair:
// when either is present the interval is replaced as a whole by what was given (the absent one is null), so a client that sends only the
// days after the months existed still gets a valid row.
const intervalDaysField = z.number().int().min(1, "A csereidő legalább 1 nap.").max(MAX_INTERVAL_DAYS, "A csereidő legfeljebb tíz év.");
const intervalMonthsField = z.number().int().min(1, "A csereidő legalább 1 hónap.").max(MAX_INTERVAL_MONTHS, "A csereidő legfeljebb tíz év.");
const NOT_BOTH_UNITS = "A csereidő napban vagy hónapban adható meg, nem mindkettőben.";

type IntervalKeys = { replacementIntervalDays?: number | null; replacementIntervalMonths?: number | null };

/** The interval an input asks for as a whole pair, or undefined when it leaves the interval alone. */
function intervalChange(input: IntervalKeys): { days: number | null; months: number | null } | undefined {
  if (input.replacementIntervalDays === undefined && input.replacementIntervalMonths === undefined) return undefined;
  return { days: input.replacementIntervalDays ?? null, months: input.replacementIntervalMonths ?? null };
}

export const dosingSchema = z.object({
  requestId,
  clientTimestamp: z.iso.datetime({ offset: true }).optional(),
  dosingId: z.uuid().optional(),
  expectedVersion: z.number().int().min(1).optional(),
  performedAtLocal: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).optional(),
  poolId: z.uuid(),
  chemicalId: z.uuid(),
  quantity: z.string().min(1).max(32),
  unitId: z.uuid(),
  reason: reason.optional(),
  // Lili 2026-12-01 (card 0f0e17d8): the chemical's replacement interval and notice days for THIS pool, set where the dosing is recorded.
  // A key that is present sets the pool's own value (null = back to the chemical's); a key that is absent leaves it as it was.
  schedule: z
    .object({
      replacementIntervalDays: intervalDaysField.nullable().optional(),
      replacementIntervalMonths: intervalMonthsField.nullable().optional(),
      noticeDays: z.number().int().min(0, "Az előre-jelzés napjai nem lehetnek negatívak.").max(MAX_NOTICE_DAYS, "Az előre-jelzés legfeljebb 365 nap.").nullable().optional(),
    })
    .refine((v) => v.replacementIntervalDays == null || v.replacementIntervalMonths == null, NOT_BOTH_UNITS)
    .optional(),
});

/** ADA-01, ADA-02: records or changes one dosing, and its USAGE movement with it. */
export async function saveDosing(actor: Actor, raw: z.input<typeof dosingSchema>, serverNow = new Date()) {
  const input = dosingSchema.parse(raw);
  if (await prisma.auditEntry.findFirst({ where: { requestId: input.requestId } })) return { replayed: true };
  const clientTs = input.clientTimestamp ? new Date(input.clientTimestamp) : null;
  const eff = effectiveNow(serverNow, clientTs, 30, 48);
  const performedAt = input.performedAtLocal ? resolveLocalDateTime(input.performedAtLocal)?.instant : eff.now;
  if (!performedAt) throw new AppError(422, "INVALID_TIME", "Az időpont érvénytelen.");
  if (performedAt.getTime() > serverNow.getTime() + 5 * 60_000) throw new AppError(422, "FUTURE_TIME", "Jövőbeli adagolást nem lehet rögzíteni.");
  const day = businessDayOf(performedAt);
  const today = businessDayOf(eff.now);
  const level = await moduleLevel(prisma, actor.id, actor.role, "DOSING");
  return prisma.$transaction(async (tx) => {
    const journal = await ensureJournalDay(tx, "DOSING", null, day);
    const closed = closedAt(journal, eff.now);
    const prior = input.dosingId ? await tx.dosing.findUnique({ where: { id: input.dosingId }, include: { movement: true } }) : null;
    if (input.dosingId) {
      if (!prior) throw new AppError(404, "NOT_FOUND", "Az adagolás nem található.");
      if (prior.status !== "VALID") throw new AppError(409, "NOT_EDITABLE", "Ez az adagolás már nem érvényes.");
      if (prior.version !== input.expectedVersion) throw new AppError(409, "VERSION_CONFLICT", "Az adagolás időközben megváltozott.");
      const d = canModify(level, { day: dateToDay(prior.businessDay), today, closed, isOwn: prior.createdById === actor.id, targetDay: day });
      if (d.kind === "DENY") throw new AppError(403, d.code, d.message);
      await requireReason(tx, d.reasonRequired, input.reason, "Korábbi vagy lezárt nap módosításához indoklás kell.");
    } else {
      const d = canCreate(level, { day, today, closed });
      if (d.kind === "DENY") throw new AppError(403, d.code, d.message);
      await requireReason(tx, d.reasonRequired, input.reason, "Korábbi vagy lezárt nap módosításához indoklás kell.");
    }
    const pool = await tx.pool.findUnique({ where: { id: input.poolId } });
    // point 16: in use on the dosing's day, by its period
    if (!pool || !(await poolIsOn(tx, pool.id, day))) throw new AppError(422, "POOL_NOT_FOUND", "A medence nem található, vagy ezen a napon nincs használatban.");
    const { chem, unit, value, inStock } = await toStockUnit(tx, input.chemicalId, input.quantity, input.unitId);
    if (!chem.active) throw new AppError(422, "CHEMICAL_INACTIVE", "Ez a vegyszer nem aktív.");
    const data = { performedAt, businessDay: dayToDate(day), poolId: pool.id, chemicalId: chem.id, quantity: value, unitId: unit.id, updatedById: actor.id, updatedAt: serverNow };
    let dosingId: string;
    if (prior) {
      const res = await tx.dosing.updateMany({ where: { id: prior.id, version: prior.version, status: "VALID" }, data: { ...data, version: { increment: 1 } } });
      if (res.count !== 1) throw new AppError(409, "VERSION_CONFLICT", "Az adagolás időközben megváltozott.");
      dosingId = prior.id;
      // the movement follows its source in the same transaction (R-16)
      await tx.stockMovement.update({
        where: { dosingId: prior.id },
        data: { chemicalId: chem.id, quantity: `-${inStock}`, originalQuantity: value, originalUnitId: unit.id, at: performedAt, businessDay: dayToDate(day), version: { increment: 1 } },
      });
    } else {
      const created = await tx.dosing.create({ data: { ...data, performedById: actor.id, requestId: input.requestId, createdById: actor.id } });
      dosingId = created.id;
      await tx.stockMovement.create({
        data: {
          chemicalId: chem.id,
          type: "USAGE",
          quantity: `-${inStock}`,
          originalQuantity: value,
          originalUnitId: unit.id,
          at: performedAt,
          businessDay: dayToDate(day),
          dosingId,
          requestId: `${input.requestId}:mozgas`,
          createdById: actor.id,
          // the save's own clock (the database's is the same live): the stock's start is the first RECORDED movement (stockStarts)
          createdAt: serverNow,
        },
      });
    }
    const scheduleChanges = input.schedule ? await savePoolSchedule(tx, actor, chem.id, pool.id, input.schedule, serverNow) : {};
    await writeAudit(tx, {
      userId: actor.id,
      action: prior ? "UPDATE" : "CREATE",
      entityType: "Dosing",
      entityId: dosingId,
      changes: {
        ...scheduleChanges,
        pool: { before: prior?.poolId ?? null, after: pool.id },
        chemical: { before: prior?.chemicalId ?? null, after: chem.id },
        quantity: { before: prior ? canonicalDecimal(prior.quantity) : null, after: value },
        unit: { before: prior?.unitId ?? null, after: unit.id },
        stockQuantity: { before: prior?.movement ? canonicalDecimal(prior.movement.quantity) : null, after: `-${inStock}` },
      },
      reason: input.reason ?? null,
      requestId: input.requestId,
      clientTimestamp: clientTs,
    });
    return { replayed: false, dosingId };
  });
}

/**
 * The chemical's replacement interval and notice days for ONE pool (card 0f0e17d8), written in the dosing's own transaction. A key that
 * is present sets the pool's value, null takes it back to the chemical's; an absent key is left. Returns the audit's field changes
 * (empty when nothing changed). The row is never deleted: both columns null means "the chemical's values count".
 */
async function savePoolSchedule(tx: Tx, actor: Actor, chemicalId: string, poolId: string, wanted: IntervalKeys & { noticeDays?: number | null }, serverNow: Date) {
  const cur = await tx.chemicalPoolSchedule.findUnique({ where: { chemicalId_poolId: { chemicalId, poolId } } });
  const before = { poolIntervalDays: cur?.replacementIntervalDays ?? null, poolIntervalMonths: cur?.replacementIntervalMonths ?? null, poolNoticeDays: cur?.noticeDays ?? null };
  const interval = intervalChange(wanted);
  const after = {
    poolIntervalDays: interval ? interval.days : before.poolIntervalDays,
    poolIntervalMonths: interval ? interval.months : before.poolIntervalMonths,
    poolNoticeDays: wanted.noticeDays === undefined ? before.poolNoticeDays : wanted.noticeDays,
  };
  const changes = diffFields(before, after);
  if (Object.keys(changes).length === 0) return {};
  await tx.chemicalPoolSchedule.upsert({
    where: { chemicalId_poolId: { chemicalId, poolId } },
    create: { chemicalId, poolId, replacementIntervalDays: after.poolIntervalDays, replacementIntervalMonths: after.poolIntervalMonths, noticeDays: after.poolNoticeDays, updatedById: actor.id, updatedAt: serverNow },
    update: { replacementIntervalDays: after.poolIntervalDays, replacementIntervalMonths: after.poolIntervalMonths, noticeDays: after.poolNoticeDays, updatedById: actor.id, updatedAt: serverNow },
  });
  return changes;
}

export const poolNotInUseSchema = z.object({ requestId, chemicalId: z.uuid(), poolId: z.uuid(), notInUse: z.boolean() });

/**
 * "Itt már nem használjuk" (review of #284, acrobot 2026-12-01): switches the timed replacement of ONE chemical in ONE pool off, or back
 * on. Its own save, not part of a dosing: the home page's row has the button, and nothing is dosed or taken out of the stock. The row of
 * the pair is created when it is missing (the intervals stay null: the chemical's own count), never deleted; the audit row is the pair's
 * schedule row, whose chemical and pool the row itself names. It needs the right to
 * record a dosing, the same as the check-off next to it.
 */
export async function setPoolNotInUse(actor: Actor, raw: z.input<typeof poolNotInUseSchema>, serverNow = new Date()) {
  const input = poolNotInUseSchema.parse(raw);
  if (await prisma.auditEntry.findFirst({ where: { requestId: input.requestId } })) return { replayed: true };
  const level = await moduleLevel(prisma, actor.id, actor.role, "DOSING");
  if (level === "NONE") throw new AppError(403, "NO_ACCESS", "Ehhez a modulhoz nincs jogosultságod.");
  if (level === "READ") throw new AppError(403, "READ_ONLY", "Ebben a modulban csak olvasási jogod van.");
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "chemical" WHERE "id" = ${input.chemicalId}::uuid FOR SHARE`;
    const chem = await tx.chemical.findUnique({ where: { id: input.chemicalId } });
    if (!chem) throw new AppError(404, "CHEMICAL_NOT_FOUND", "A vegyszer nem található.");
    const pool = await tx.pool.findUnique({ where: { id: input.poolId } });
    if (!pool) throw new AppError(404, "POOL_NOT_FOUND", "A medence nem található.");
    const cur = await tx.chemicalPoolSchedule.findUnique({ where: { chemicalId_poolId: { chemicalId: chem.id, poolId: pool.id } } });
    const changes = diffFields({ notInUse: cur?.notInUse ?? false }, { notInUse: input.notInUse });
    if (Object.keys(changes).length === 0) return { replayed: false, changed: false };
    const row = await tx.chemicalPoolSchedule.upsert({
      where: { chemicalId_poolId: { chemicalId: chem.id, poolId: pool.id } },
      create: { chemicalId: chem.id, poolId: pool.id, notInUse: input.notInUse, updatedById: actor.id, updatedAt: serverNow },
      update: { notInUse: input.notInUse, updatedById: actor.id, updatedAt: serverNow },
    });
    await writeAudit(tx, {
      userId: actor.id,
      action: cur ? "UPDATE" : "CREATE",
      entityType: "ChemicalPoolSchedule",
      entityId: row.id,
      changes,
      reason: null,
      requestId: input.requestId,
    });
    return { replayed: false, changed: true };
  });
}

export const dosingInvalidateSchema = z.object({ requestId, expectedVersion: z.number().int().min(1), reason: reason.optional() });

/** Invalidates a dosing and its movement together (R-16). */
export async function invalidateDosing(actor: Actor, id: string, raw: z.input<typeof dosingInvalidateSchema>, serverNow = new Date()) {
  const input = dosingInvalidateSchema.parse(raw);
  if (await prisma.auditEntry.findFirst({ where: { requestId: input.requestId } })) return { replayed: true };
  const level = await moduleLevel(prisma, actor.id, actor.role, "DOSING");
  return prisma.$transaction(async (tx) => {
    const cur = await tx.dosing.findUnique({ where: { id } });
    if (!cur) throw new AppError(404, "NOT_FOUND", "Az adagolás nem található.");
    const journal = await ensureJournalDay(tx, "DOSING", null, dateToDay(cur.businessDay));
    const d = canModify(level, { day: dateToDay(cur.businessDay), today: businessDayOf(serverNow), closed: closedAt(journal, serverNow), isOwn: cur.createdById === actor.id });
    if (d.kind === "DENY") throw new AppError(403, d.code, d.message);
    await requireReason(tx, true, input.reason, "Az érvénytelenítéshez indoklás kell.");
    const res = await tx.dosing.updateMany({
      where: { id, version: input.expectedVersion, status: "VALID" },
      data: { status: "INVALIDATED", invalidationReason: input.reason, version: { increment: 1 }, updatedById: actor.id, updatedAt: serverNow },
    });
    if (res.count !== 1) throw new AppError(409, "VERSION_CONFLICT", "Az adagolás időközben megváltozott.");
    await tx.stockMovement.update({ where: { dosingId: id }, data: { status: "INVALIDATED", invalidationReason: input.reason, version: { increment: 1 } } });
    await writeAudit(tx, { userId: actor.id, action: "INVALIDATE", entityType: "Dosing", entityId: id, changes: { status: { before: "VALID", after: "INVALIDATED" } }, reason: input.reason, requestId: input.requestId });
    return { replayed: false };
  });
}

async function requireDosingAdmin(actor: Actor) {
  if ((await moduleLevel(prisma, actor.id, actor.role, "DOSING")) !== "ADMIN") {
    throw new AppError(403, "ADMIN_ONLY", "Ezt csak adminisztrátor rögzítheti.");
  }
}

export const intakeSchema = z.object({
  requestId,
  chemicalId: z.uuid(),
  quantity: z.string().min(1).max(32),
  unitId: z.uuid(),
  type: z.enum(["INTAKE", "CORRECTION"]).default("INTAKE"),
  /** a correction may go either way */
  negative: z.boolean().default(false),
  note: safeText(200).optional(),
  /**
   * Lili 2026-12-03 (card a824641c): the OPENING stock's own date, "YYYY-MM-DD" (the form's default is today). Only on the chemical's
   * first stock line: the line is dated to that day, and the chemical's stock begins on it (Chemical.stockStartDay).
   */
  startDay: z.string().optional(),
});

/** Intake and stock correction (NY-08 default: admin work, no starting stock). */
export async function recordMovement(actor: Actor, raw: z.input<typeof intakeSchema>, serverNow = new Date()) {
  const input = intakeSchema.parse(raw);
  await requireDosingAdmin(actor);
  const prior = await prisma.stockMovement.findUnique({ where: { requestId: input.requestId } });
  if (prior) return { replayed: true, id: prior.id };
  if (input.type === "INTAKE" && input.negative) throw new AppError(422, "INTAKE_NEGATIVE", "A bevételezés nem lehet negatív; a csökkentés korrekció.");
  return prisma.$transaction(async (tx) => {
    // a dated opening locks the chemical for writing BEFORE toStockUnit's share lock (barracuda on #295): two openings at once would
    // otherwise both pass the "no stock line yet" check under FOR SHARE, and the upgrade below would end in a deadlock's 500. This way the
    // second waits here, then sees the first one's line and is the 409 START_SET.
    if (input.startDay !== undefined) await tx.$queryRaw`SELECT "id" FROM "chemical" WHERE "id" = ${input.chemicalId}::uuid FOR NO KEY UPDATE`;
    const { chem, unit, value, inStock } = await toStockUnit(tx, input.chemicalId, input.quantity, input.unitId);
    // an inactive chemical takes no new stock line either (Lili 2026-10-28 16:06 UTC); its past ones stay
    if (!chem.active) throw new AppError(422, "CHEMICAL_INACTIVE", "Ez a vegyszer nem aktív.");
    const today = businessDayOf(serverNow);
    // the opening stock with its own date (card a824641c): only the first stock line of a chemical whose start nobody set yet
    let startDay: string | null = null;
    if (input.startDay !== undefined) {
      if (input.type !== "INTAKE") throw new AppError(422, "START_NOT_INTAKE", "Kezdődátuma csak a kezdőkészlet bevételezésének lehet.");
      const problem = stockStartProblem(input.startDay, today);
      if (problem) throw new AppError(422, "START_DAY", problem);
      // dosings alone (a timed pad, never stocked) do not make a stock: the first intake may still date it
      const lines = await tx.stockMovement.count({ where: { chemicalId: chem.id, status: "VALID", type: { not: "USAGE" } } });
      if (chem.stockStartDay || lines > 0)
        throw new AppError(409, "START_SET", "Ennek a szernek már van készlete; a kezdés dátumát adminisztrátor a szer szerkesztésénél írhatja át.");
      startDay = input.startDay;
    }
    const row = await tx.stockMovement.create({
      data: {
        chemicalId: chem.id,
        type: input.type,
        quantity: input.negative ? `-${inStock}` : inStock,
        originalQuantity: value,
        originalUnitId: unit.id,
        // a dated opening stock is recorded on its own day (the line's day decides whether it counts, as every movement's)
        at: startDay && startDay !== today ? dayToDate(startDay) : serverNow,
        businessDay: dayToDate(startDay ?? today),
        note: input.note ?? null,
        requestId: input.requestId,
        createdById: actor.id,
        createdAt: serverNow,
      },
    });
    await writeAudit(tx, {
      userId: actor.id,
      action: "CREATE",
      entityType: "StockMovement",
      entityId: row.id,
      changes: {
        type: { before: null, after: input.type },
        quantity: { before: null, after: row.quantity.toString() },
        ...(startDay ? { businessDay: { before: null, after: startDay } } : {}),
      },
      requestId: input.requestId,
    });
    if (startDay) {
      await tx.chemical.update({ where: { id: chem.id }, data: { stockStartDay: dayToDate(startDay) } });
      await writeAudit(tx, {
        userId: actor.id,
        action: "MASTER_CHANGE",
        entityType: "Chemical",
        entityId: chem.id,
        changes: { stockStartDay: { before: null, after: startDay } },
        requestId: input.requestId,
      });
    }
    return { replayed: false, id: row.id };
  });
}

export const chemicalSchema = z.object({
  requestId,
  name: safeText(80),
  stockUnitId: z.uuid(),
  // card 0f0e17d8: a timed chemical (carbon, a nitrate-binding pad), all optional; the interval in days OR in calendar months
  replacementIntervalDays: intervalDaysField.optional(),
  replacementIntervalMonths: intervalMonthsField.optional(),
  noticeDays: z.number().int().min(0, "Az előre-jelzés napjai nem lehetnek negatívak.").max(MAX_NOTICE_DAYS, "Az előre-jelzés legfeljebb 365 nap.").optional(),
}).refine((v) => v.replacementIntervalDays === undefined || v.replacementIntervalMonths === undefined, NOT_BOTH_UNITS);

/** A new chemical with its stock unit (JAV-09); admin. */
export async function createChemical(actor: Actor, raw: z.input<typeof chemicalSchema>, serverNow = new Date()) {
  const input = chemicalSchema.parse(raw);
  await requireDosingAdmin(actor);
  if (await prisma.auditEntry.findFirst({ where: { requestId: input.requestId } })) return { replayed: true };
  return prisma.$transaction(async (tx) => {
    const unit = await tx.unit.findUnique({ where: { id: input.stockUnitId } });
    if (!unit || !["MASS", "VOLUME", "COUNT"].includes(unit.dimension)) throw new AppError(422, "UNIT", "A készlet egysége tömeg, térfogat vagy darab legyen.");
    const names = await tx.chemicalName.findMany({ where: { validTo: null } });
    if (names.some((n) => n.name.toLowerCase() === input.name.toLowerCase())) throw new AppError(409, "NAME_TAKEN", "Ilyen nevű vegyszer már van.");
    // the first name from the beginning of time, as a pool's and a group's (FIRST_NAME_FROM): the chemical is known by it on any day, a dose
    // entered by the minute right after it was added included; a later rename is a new row from its own moment
    const chem = await tx.chemical.create({
      data: {
        stockUnitId: unit.id,
        names: { create: { name: input.name, validFrom: FIRST_NAME_FROM } },
        ...(input.replacementIntervalDays !== undefined ? { replacementIntervalDays: input.replacementIntervalDays } : {}),
        ...(input.replacementIntervalMonths !== undefined ? { replacementIntervalMonths: input.replacementIntervalMonths } : {}),
        ...(input.noticeDays !== undefined ? { noticeDays: input.noticeDays } : {}),
      },
    });
    await writeAudit(tx, {
      userId: actor.id,
      action: "MASTER_CHANGE",
      entityType: "Chemical",
      entityId: chem.id,
      changes: {
        name: { before: null, after: input.name },
        stockUnit: { before: null, after: unit.symbol },
        ...(input.replacementIntervalDays !== undefined ? { replacementIntervalDays: { before: null, after: input.replacementIntervalDays } } : {}),
        ...(input.replacementIntervalMonths !== undefined ? { replacementIntervalMonths: { before: null, after: input.replacementIntervalMonths } } : {}),
        ...(input.noticeDays !== undefined ? { noticeDays: { before: null, after: input.noticeDays } } : {}),
      },
      requestId: input.requestId,
    });
    return { replayed: false, id: chem.id };
  });
}

export const updateChemicalSchema = z.object({
  requestId,
  name: safeText(80).optional(),
  mode: z.enum(["change", "correction"]).optional(),
  active: z.boolean().optional(),
  // only on a chemical nothing was recorded with: a dosing or a stock line is read in its unit
  stockUnitId: z.uuid().optional(),
  // card 0f0e17d8: the replacement interval (days or months; both null = not timed any more) and the notice days of a timed chemical
  replacementIntervalDays: intervalDaysField.nullable().optional(),
  replacementIntervalMonths: intervalMonthsField.nullable().optional(),
  noticeDays: z.number().int().min(0, "Az előre-jelzés napjai nem lehetnek negatívak.").max(MAX_NOTICE_DAYS, "Az előre-jelzés legfeljebb 365 nap.").optional(),
  // card a824641c: the day the chemical's stock begins, "YYYY-MM-DD", set or corrected by an admin (logged); every valid movement on
  // or after it counts
  stockStartDay: z.string().optional(),
  reason: reason.optional(),
}).refine((v) => v.replacementIntervalDays == null || v.replacementIntervalMonths == null, NOT_BOTH_UNITS);

/**
 * A chemical of the list changed (Lili 2026-10-28 16:06 UTC, caparium-vegyszer-inaktival), the feeds' way (feeds.ts
 * updateFeed): its name, its stock unit while nothing was recorded with it, and its activity. An inactive chemical is
 * not offered for a dosing or a stock line and the server refuses both; its history stays. Nothing is ever deleted.
 */
export async function updateChemical(actor: Actor, id: string, raw: z.input<typeof updateChemicalSchema>, serverNow = new Date()) {
  const input = updateChemicalSchema.parse(raw);
  await requireDosingAdmin(actor);
  if (await prisma.auditEntry.findFirst({ where: { requestId: input.requestId } })) return { replayed: true };
  await requireReason(prisma, Boolean(input.name) && input.mode === "correction", input.reason, "A helyesbítés a régi naplókban is átírja a nevet, ezért indoklás kell.");
  return prisma.$transaction(async (tx) => {
    // the row first, FOR NO KEY UPDATE: a dosing or a stock line being saved holds it FOR SHARE (toStockUnit), so the
    // use count below cannot miss one that commits meanwhile, nor can one be saved on the old unit or activity
    await tx.$queryRaw`SELECT "id" FROM "chemical" WHERE "id" = ${id}::uuid FOR NO KEY UPDATE`;
    const c = await tx.chemical.findUnique({ where: { id }, include: { stockUnit: true } });
    if (!c) throw new AppError(404, "NOT_FOUND", "A vegyszer nem található.");
    const before: Record<string, unknown> = { active: c.active, replacementIntervalDays: c.replacementIntervalDays, replacementIntervalMonths: c.replacementIntervalMonths, noticeDays: c.noticeDays };
    const after: Record<string, unknown> = { active: c.active, replacementIntervalDays: c.replacementIntervalDays, replacementIntervalMonths: c.replacementIntervalMonths, noticeDays: c.noticeDays };
    if (input.name) {
      const cur = await tx.chemicalName.findFirst({ where: { chemicalId: id, ...validAt(serverNow) } });
      const taken = await tx.chemicalName.findMany({ where: { validTo: null, chemicalId: { not: id } } });
      if (taken.some((n) => n.name.toLowerCase() === input.name!.toLowerCase())) throw new AppError(409, "NAME_TAKEN", "Ilyen nevű vegyszer már van.");
      before.name = cur?.name ?? null;
      after.name = input.name;
      if (cur && input.mode === "correction") await tx.chemicalName.update({ where: { id: cur.id }, data: { name: input.name } });
      else {
        if (cur) await tx.chemicalName.update({ where: { id: cur.id }, data: { validTo: serverNow } });
        await tx.chemicalName.create({ data: { chemicalId: id, name: input.name, validFrom: serverNow } });
      }
    }
    if (input.stockUnitId !== undefined && input.stockUnitId !== c.stockUnitId) {
      const unit = await tx.unit.findUnique({ where: { id: input.stockUnitId } });
      if (!unit || !["MASS", "VOLUME", "COUNT"].includes(unit.dimension)) throw new AppError(422, "UNIT", "A készlet egysége tömeg, térfogat vagy darab legyen.");
      const uses = (await tx.dosing.count({ where: { chemicalId: id } })) + (await tx.stockMovement.count({ where: { chemicalId: id } }));
      if (uses > 0) throw new AppError(409, "CHEMICAL_IN_USE", `A készlet egysége csak olyan vegyszernél változtatható, amire még nincs tétel; erre ${uses} van.`);
      before.stockUnit = c.stockUnit.symbol;
      after.stockUnit = unit.symbol;
      await tx.chemical.update({ where: { id }, data: { stockUnitId: unit.id } });
    }
    if (input.active !== undefined && input.active !== c.active) {
      await tx.chemical.update({ where: { id }, data: { active: input.active } });
      after.active = input.active;
    }
    // the stock's start (card a824641c): only when it differs from what is stored, so an unchanged form saves nothing new
    if (input.stockStartDay !== undefined) {
      const problem = stockStartProblem(input.stockStartDay, businessDayOf(serverNow));
      if (problem) throw new AppError(422, "START_DAY", problem);
      const was = c.stockStartDay ? dateToDay(c.stockStartDay) : null;
      if (input.stockStartDay !== was) {
        await tx.chemical.update({ where: { id }, data: { stockStartDay: dayToDate(input.stockStartDay) } });
        before.stockStartDay = was;
        after.stockStartDay = input.stockStartDay;
      }
    }
    // the timed values (card 0f0e17d8): a chemical's own interval and notice; a pool's override stays as it is
    const timed: { replacementIntervalDays?: number | null; replacementIntervalMonths?: number | null; noticeDays?: number } = {};
    const interval = intervalChange(input);
    if (interval && (interval.days !== c.replacementIntervalDays || interval.months !== c.replacementIntervalMonths)) {
      // the pair is written as a whole: days or months, never both (the database refuses a row that has both)
      timed.replacementIntervalDays = interval.days;
      timed.replacementIntervalMonths = interval.months;
      after.replacementIntervalDays = interval.days;
      after.replacementIntervalMonths = interval.months;
    }
    if (input.noticeDays !== undefined && input.noticeDays !== c.noticeDays) {
      timed.noticeDays = input.noticeDays;
      after.noticeDays = input.noticeDays;
    }
    if (Object.keys(timed).length > 0) await tx.chemical.update({ where: { id }, data: timed });
    const changes = diffFields(before, after);
    if (Object.keys(changes).length === 0) throw new AppError(422, "NO_CHANGE", "Nincs változás.");
    await writeAudit(tx, {
      userId: actor.id,
      action: input.name && input.mode === "correction" ? "MASTER_CORRECTION" : "MASTER_CHANGE",
      entityType: "Chemical",
      entityId: id,
      changes,
      reason: input.reason ?? null,
      requestId: input.requestId,
    });
    return { replayed: false };
  });
}

/**
 * The day a chemical's stock begins: the business day of its FIRST RECORDED movement (the smallest createdAt), not of its
 * earliest-dated one. Lili keys old data in back to 2018 (2026-11-02; acrobot 40205, A1): a dosing of 2019 recorded today must
 * not take the whole past out of today's stock (measured: 1 l became -4 l, and the "fogy" warning fired). A movement dated
 * before this day is archive; a late entry of an ordinary day after it still counts. No movement: no start. A first movement that
 * is itself a backfill starts the stock on the day it was recorded (stockStartDay).
 */
export function stockStarts(rows: { chemicalId: string; businessDay: Date; createdAt: Date }[]): Map<string, Date> {
  const first = new Map<string, { createdAt: Date; businessDay: Date }>();
  for (const r of rows) {
    const f = first.get(r.chemicalId);
    if (!f || r.createdAt < f.createdAt) first.set(r.chemicalId, { createdAt: r.createdAt, businessDay: r.businessDay });
  }
  return new Map([...first].map(([id, f]) => [id, stockStartDay(f.businessDay, f.createdAt)]));
}

/**
 * ADA-06: the level of each chemical (the sum of its valid movements from its stock's start, stockStarts) and its usage of the
 * last 7 and 30 days, from the same movements: the "fogy" warning (notices.ts runningOut) reads only today's stock.
 */
export async function stockLevels(now = new Date()) {
  const today = businessDayOf(now);
  const chems = await prisma.chemical.findMany({ include: { names: true, stockUnit: true, _count: { select: { dosings: true, movements: true } } } });
  const moves = await prisma.stockMovement.findMany({ where: { status: "VALID" }, select: { chemicalId: true, type: true, quantity: true, businessDay: true, createdAt: true } });
  // a set start (Chemical.stockStartDay, card a824641c) wins; without one the computed start, as before
  const computed = stockStarts(moves);
  // a chemical with an intake or a correction, or a set start, keeps a stock; one only dosed (a timed pad) does not show a start
  const stocked = new Set(moves.filter((m) => m.type !== "USAGE").map((m) => m.chemicalId));
  const starts = new Map(chems.map((c) => [c.id, effectiveStockStart(c.stockStartDay, computed.get(c.id))]));
  const weekFrom = dayToDate(addDays(today, -7));
  const monthFrom = dayToDate(addDays(today, -30));
  const todayDate = dayToDate(today);
  const sum = new Map<string, { level: number; week: number; month: number; opening: number }>();
  for (const m of moves) {
    const start = starts.get(m.chemicalId);
    if (!start || m.businessDay < start) continue;
    const r = sum.get(m.chemicalId) ?? { level: 0, week: 0, month: 0, opening: 0 };
    const q = Number(m.quantity);
    r.level += q;
    // the opening stock shown under the name: the intake recorded on the start day
    if (m.type === "INTAKE" && m.businessDay.getTime() === start.getTime()) r.opening += q;
    if (m.type === "USAGE" && m.businessDay <= todayDate) {
      if (m.businessDay > weekFrom) r.week += q;
      if (m.businessDay > monthFrom) r.month += q;
    }
    sum.set(m.chemicalId, r);
  }
  return chems
    .map((c) => {
      const own = sum.get(c.id) ?? { level: 0, week: 0, month: 0, opening: 0 };
      const start = starts.get(c.id);
      const level = own.level;
      return {
        id: c.id,
        name: pickValid(c.names, now)?.name ?? c.names.at(-1)?.name ?? "?",
        unit: c.stockUnit.symbol,
        unitId: c.stockUnitId,
        dimension: c.stockUnit.dimension,
        active: c.active,
        /** card 0f0e17d8: the chemical's own timed values (null interval = not timed) */
        replacementIntervalDays: c.replacementIntervalDays,
        replacementIntervalMonths: c.replacementIntervalMonths,
        noticeDays: c.noticeDays,
        /** dosings and stock lines recorded with it: the stock unit changes only at zero */
        uses: c._count.dosings + c._count.movements,
        /** card a824641c: the day the stock begins ("YYYY-MM-DD"; null with no movement and no set day), whether someone set it, and
         * the opening stock on that day; stockTracked: the page shows the start (and asks before a dosing dated before it) only then */
        stockStartDay: start ? dateToDay(start) : null,
        stockStartSet: c.stockStartDay !== null,
        stockTracked: c.stockStartDay !== null || stocked.has(c.id),
        openingStock: Math.round(own.opening * 10000) / 10000,
        level: Math.round(level * 10000) / 10000,
        negative: level < 0,
        week: Math.round(-own.week * 10000) / 10000,
        month: Math.round(-own.month * 10000) / 10000,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "hu"));
}

export type DosingFilter = { from: string; to: string; poolId: string | null; chemicalId: string | null };

/** ADA-05: the dosing log of a period, filterable; names and monograms as they were (K3, K4). */
export async function dosingLog(f: DosingFilter) {
  if (f.from > f.to) throw new AppError(422, "BAD_PERIOD", "Az időszak vége nem lehet a kezdete előtt.");
  const rows = await prisma.dosing.findMany({
    where: {
      businessDay: { gte: dayToDate(f.from), lte: dayToDate(f.to) },
      ...(f.poolId ? { poolId: f.poolId } : {}),
      ...(f.chemicalId ? { chemicalId: f.chemicalId } : {}),
    },
    include: { pool: { include: { names: true } }, chemical: { include: { names: true } }, unit: true },
    orderBy: [{ performedAt: "asc" }, { createdAt: "asc" }],
  });
  const mono = await monogramResolver(rows.map((r) => r.performedById));
  return rows.map((r) => ({
    id: r.id,
    version: r.version,
    status: r.status,
    invalidationReason: r.invalidationReason,
    day: dateToDay(r.businessDay),
    at: r.performedAt,
    // the ids the log's "Javítás" starts from (Lili 2026-10-30, card f5f97479, second point)
    poolId: r.poolId,
    chemicalId: r.chemicalId,
    unitId: r.unitId,
    pool: pickValid(r.pool.names, r.performedAt)?.displayName ?? r.pool.code,
    // nameAt, not pickValid: a dose entered by the minute right after the chemical was added is dated BEFORE its first name's instant, and
    // read "?" (Lili 2026-10-30 19:33 UTC, msg 1565810865788166185; the groups had the same, master.ts nameAt)
    chemical: nameAt(r.chemical.names, r.performedAt)?.name ?? "?",
    quantity: canonicalDecimal(r.quantity),
    unit: r.unit.symbol,
    by: mono.monogram(r.performedById, r.performedAt),
    createdById: r.createdById,
  }));
}
