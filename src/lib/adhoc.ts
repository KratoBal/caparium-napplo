// THE AD-HOC POOL (Lili 2026-11-28, Caparium channel msg 1576161113614057503 and 1576161143674634323; card 15aea8e8, task
// t-20261130-caparium-alkalmi-meres): once a month the small salt tank is measured too, and it is no member of the daily or
// weekly group. The "+ Alkalmi medence" button under the table gives such a pool a row for that day only, with the table's
// columns; the group's membership is not touched (a one-day membership was turned down: the group's history would fill up
// with them, acrobot on the card, comment 7706). Nothing is stored for the row itself: a measurement already belongs to its
// pool and its day (poolId, round), so an ad-hoc measurement is one whose pool is no member of its round's group at the
// measurement time. The daily and weekly Excel export marks it; the ZIMS export and the monthly ZIMS package leave it out
// (Lili: "the ZIMS is not touched", acrobot 2026-11-30, msg 63687).

import type { Tx } from "./db";
import { prisma } from "./db";

export type MembershipSpan = { groupId: string; poolId: string; validFrom: Date; validTo: Date | null };

/** The memberships, past and present, of the given pools. */
export async function membershipSpans(tx: Tx | typeof prisma, poolIds: string[]): Promise<MembershipSpan[]> {
  if (poolIds.length === 0) return [];
  return tx.groupMembership.findMany({
    where: { poolId: { in: [...new Set(poolIds)] } },
    select: { groupId: true, poolId: true, validFrom: true, validTo: true },
  });
}

/** The pool is a member of the group at the instant (the same rule as master.ts validAt). */
export function memberAt(spans: readonly MembershipSpan[], groupId: string, poolId: string, at: Date): boolean {
  return spans.some(
    (s) => s.groupId === groupId && s.poolId === poolId && s.validFrom <= at && (s.validTo === null || s.validTo > at),
  );
}

type Row = { id: string; poolId: string; measuredAt: Date; round: { groupId: string } };

/** The ids of the ad-hoc measurements among the rows. */
export async function adhocIds(rows: readonly Row[], tx: Tx | typeof prisma = prisma): Promise<Set<string>> {
  const spans = await membershipSpans(tx, rows.map((r) => r.poolId));
  return new Set(rows.filter((r) => !memberAt(spans, r.round.groupId, r.poolId, r.measuredAt)).map((r) => r.id));
}
