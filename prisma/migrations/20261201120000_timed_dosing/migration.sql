-- Lili 2026-12-01 10:22-10:30 UTC (Caparium thread, msg 1577268559086620804 .. 1577270737884946494; card 0f0e17d8): the timed dosing
-- (carbon, a nitrate-binding pad: replaced in the same place every x weeks). A chemical gets an optional replacement interval (days) and
-- its notice days (default 5); one pool can override both for one chemical (chemical_pool_schedule). Nothing else changes: the dosing and
-- its stock movement are written exactly as before, and the countdown is computed from the last valid dosing, never stored.
-- ROLLBACK: DROP TABLE "chemical_pool_schedule"; ALTER TABLE "chemical" DROP COLUMN "replacementIntervalDays", DROP COLUMN "noticeDays";

-- AlterTable
ALTER TABLE "chemical" ADD COLUMN     "noticeDays" INTEGER NOT NULL DEFAULT 5,
ADD COLUMN     "replacementIntervalDays" INTEGER;

-- CreateTable
CREATE TABLE "chemical_pool_schedule" (
    "id" UUID NOT NULL,
    "chemicalId" UUID NOT NULL,
    "poolId" UUID NOT NULL,
    "replacementIntervalDays" INTEGER,
    "noticeDays" INTEGER,
    "updatedById" UUID NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chemical_pool_schedule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "chemical_pool_schedule_chemicalId_poolId_key" ON "chemical_pool_schedule"("chemicalId", "poolId");

-- AddForeignKey
ALTER TABLE "chemical_pool_schedule" ADD CONSTRAINT "chemical_pool_schedule_chemicalId_fkey" FOREIGN KEY ("chemicalId") REFERENCES "chemical"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chemical_pool_schedule" ADD CONSTRAINT "chemical_pool_schedule_poolId_fkey" FOREIGN KEY ("poolId") REFERENCES "pool"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chemical_pool_schedule" ADD CONSTRAINT "chemical_pool_schedule_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The bounds hold in the database too, not only in the form: an interval is 1 day to ten years, the notice 0 to 365 days (0 = only on the day).
ALTER TABLE "chemical" ADD CONSTRAINT "chemical_timed_bounds" CHECK (
  ("replacementIntervalDays" IS NULL OR "replacementIntervalDays" BETWEEN 1 AND 3650) AND "noticeDays" BETWEEN 0 AND 365
);
ALTER TABLE "chemical_pool_schedule" ADD CONSTRAINT "chemical_pool_schedule_bounds" CHECK (
  ("replacementIntervalDays" IS NULL OR "replacementIntervalDays" BETWEEN 1 AND 3650) AND ("noticeDays" IS NULL OR "noticeDays" BETWEEN 0 AND 365)
);
