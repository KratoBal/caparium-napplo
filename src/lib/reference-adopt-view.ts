// The settings page's list for the re-link button: what the CLI's dry run prints, with the names the people know (the pool's name and the
// parameter's name valid now, the unit), read-only.
import { prisma } from "./db";
import { ADOPT_SINCE, adoptableCount } from "./reference-adopt";
import { pickValid } from "./master";
import { formatDateTime } from "./time";

export type AdoptRow = {
  rangeId: string;
  pool: string;
  parameter: string;
  unit: string;
  min: string | null;
  max: string | null;
  savedAt: string;
  toMove: number;
};

export async function adoptRows(now = new Date()): Promise<AdoptRow[]> {
  const ranges = await prisma.referenceRange.findMany({
    where: { poolId: { not: null }, validTo: null, createdAt: { gte: ADOPT_SINCE } },
    include: { pool: { include: { names: true } }, parameter: { include: { names: true } }, unit: true },
    orderBy: [{ parameter: { sortOrder: "asc" } }, { pool: { code: "asc" } }],
  });
  const out: AdoptRow[] = [];
  for (const r of ranges) {
    const toMove = await adoptableCount(prisma, r, ADOPT_SINCE);
    if (toMove === null) continue;
    out.push({
      rangeId: r.id,
      pool: pickValid(r.pool!.names, now)?.displayName ?? r.pool!.code,
      parameter: pickValid(r.parameter.names, now)?.displayName ?? r.parameter.names.at(-1)?.displayName ?? r.parameter.code,
      unit: r.unit.symbol,
      min: r.min?.toString() ?? null,
      max: r.max?.toString() ?? null,
      savedAt: formatDateTime(r.createdAt),
      toMove,
    });
  }
  return out;
}
