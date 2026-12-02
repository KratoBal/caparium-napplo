// A pool's FIRST own reference range as a CORRECTION ("Helyesbítés (elírás, visszamenőleg)", Lili 2026-12-02, acrobot 64751): the
// pool's own band judges what was measured in it from the start of the history, not only from the moment of the save.
//
// WHY IT NEEDS MORE THAN A ROW. A measurement binds the range valid at its instant (`referenceRangeId`) and keeps it. A pool that
// had no own range followed the COMMON one, so every earlier measurement of it is bound to the common row. A new own row, even
// corrected afterwards, is a different row: the earlier measurements keep judging against the common band ("ref: ≤ 10" under a
// corrected 100). A correction of a first own range therefore starts the row at the beginning of the history AND moves the
// pool's measurements of that parameter from the common row (or from no row) to it. Nothing else is touched: another pool, and
// a measurement already bound to an earlier OWN row of the pool, keep what they have.
import type { Prisma } from "@prisma/client";
import { diffFields, writeAudit, type FieldChanges } from "./audit";
import type { Tx } from "./db";

/** 2018-12-07 00:00 Europe/Budapest: the start of the water history (migration 20261102100000_water_tables_since_2018). */
export const RANGE_HISTORY_START = new Date("2018-12-06T23:00:00.000Z");

/** The pool's measurements of the parameter that stand on the common range (or on none): what a first own range takes over. */
export function takenOverBy(poolId: string, parameterId: string): Prisma.MeasurementWhereInput {
  return { poolId, parameterId, OR: [{ referenceRangeId: null }, { referenceRange: { is: { poolId: null } } }] };
}

type OwnRange = { id: string; parameterId: string; poolId: string | null; validFrom: Date };

/**
 * Starts the pool's own range at the beginning of the history and binds the pool's measurements of the parameter to it. The
 * caller guarantees the row is the pool's ONLY range of the parameter (a created one, or `adoptCandidates` checked it). One audit
 * entry names the row, the new start and how many measurements moved; `manifest` (when given) gets their previous binding.
 */
export async function adoptFromTheStart(
  tx: Tx,
  input: {
    range: OwnRange;
    actorId: string;
    reason: string | null;
    requestId?: string | null;
    /** what the caller already changes on the row (a fresh row: poolId, min, max) */
    changes?: FieldChanges;
    manifest?: { id: string; previous: string | null }[];
  },
): Promise<{ moved: number }> {
  const { range } = input;
  if (!range.poolId) throw new Error("only a pool's own range starts from the beginning");
  const where = takenOverBy(range.poolId, range.parameterId);
  if (input.manifest) {
    for (const m of await tx.measurement.findMany({ where, select: { id: true, referenceRangeId: true } })) input.manifest.push({ id: m.id, previous: m.referenceRangeId });
  }
  if (range.validFrom.getTime() !== RANGE_HISTORY_START.getTime()) {
    await tx.referenceRange.update({ where: { id: range.id }, data: { validFrom: RANGE_HISTORY_START } });
  }
  const moved = (await tx.measurement.updateMany({ where, data: { referenceRangeId: range.id } })).count;
  await writeAudit(tx, {
    userId: input.actorId,
    action: "MASTER_CORRECTION",
    entityType: "ReferenceRange",
    entityId: range.id,
    changes: {
      ...(input.changes ?? {}),
      ...diffFields({ validFrom: range.validFrom.toISOString() }, { validFrom: RANGE_HISTORY_START.toISOString() }),
      measurementsMoved: { before: null, after: moved },
    },
    reason: input.reason,
    requestId: input.requestId ?? null,
  });
  return { moved };
}

export type AdoptCandidate = {
  rangeId: string;
  poolCode: string;
  parameterCode: string;
  min: string | null;
  max: string | null;
  validFrom: string;
  toMove: number;
};

/**
 * The rows the one-off repair is about: a pool's own range that is the pool's ONLY range of the parameter (so nothing overlaps),
 * still open, made on or after `since`, that carries a MASTER_CORRECTION audit entry (the saver chose "Helyesbítés", the
 * retroactive kind), and that does not yet start at the beginning or still has measurements on the common range. A row that
 * is already adopted is not a candidate again, so a repeated run lists and changes nothing.
 */
export async function adoptCandidates(tx: Tx, since: Date): Promise<AdoptCandidate[]> {
  const rows = await tx.referenceRange.findMany({
    where: { poolId: { not: null }, validTo: null, createdAt: { gte: since } },
    include: { pool: { select: { code: true } }, parameter: { select: { code: true } } },
    orderBy: [{ parameter: { code: "asc" } }, { pool: { code: "asc" } }],
  });
  const out: AdoptCandidate[] = [];
  for (const r of rows) {
    if (!r.poolId) continue;
    const siblings = await tx.referenceRange.count({ where: { parameterId: r.parameterId, poolId: r.poolId, id: { not: r.id } } });
    if (siblings > 0) continue;
    const corrected = await tx.auditEntry.count({ where: { entityType: "ReferenceRange", entityId: r.id, action: "MASTER_CORRECTION" } });
    if (corrected === 0) continue;
    const toMove = await tx.measurement.count({ where: takenOverBy(r.poolId, r.parameterId) });
    if (r.validFrom.getTime() <= RANGE_HISTORY_START.getTime() && toMove === 0) continue;
    out.push({
      rangeId: r.id,
      poolCode: r.pool!.code,
      parameterCode: r.parameter.code,
      min: r.min?.toString() ?? null,
      max: r.max?.toString() ?? null,
      validFrom: r.validFrom.toISOString(),
      toMove,
    });
  }
  return out;
}
