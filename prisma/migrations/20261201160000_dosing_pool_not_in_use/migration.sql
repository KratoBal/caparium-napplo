-- "Itt már nem használjuk" (review of #284, acrobot 2026-12-01 12:52 UTC): a pool can switch the timed replacement of one chemical off. A
-- chemical dosed once, occasionally, in one pool (carbon, say) would otherwise stand late on the home page every day, and the pool's
-- override could not say "no replacement here" (null falls back to the chemical's own value). Additive: one column, default false, so
-- every existing pair keeps counting exactly as before.
-- ROLLBACK: ALTER TABLE "chemical_pool_schedule" DROP COLUMN "notInUse";

-- AlterTable
ALTER TABLE "chemical_pool_schedule" ADD COLUMN     "notInUse" BOOLEAN NOT NULL DEFAULT false;
