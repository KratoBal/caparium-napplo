-- Lili 2026-12-03 15:05 UTC (common channel; card [caparium] Vegyszer csereidő hónapban): the replacement interval of a timed chemical can
-- also be given in calendar months, next to days (a week is seven days). A new, empty column on the chemical and on its per-pool override;
-- the existing rows are untouched (their days count as before), and a row holds EITHER days OR months, never both. The due day of a
-- month interval is computed in the application (last valid dosing + N calendar months; a day the target month lacks becomes its last day); nothing is stored.
-- ROLLBACK: ALTER TABLE "chemical" DROP CONSTRAINT "chemical_interval_unit", DROP COLUMN "replacementIntervalMonths";
--           ALTER TABLE "chemical_pool_schedule" DROP CONSTRAINT "chemical_pool_schedule_interval_unit", DROP COLUMN "replacementIntervalMonths";
--           (the months set meanwhile are lost; check them first: SELECT count(*) FROM "chemical" WHERE "replacementIntervalMonths" IS NOT NULL)

-- AlterTable
ALTER TABLE "chemical" ADD COLUMN     "replacementIntervalMonths" INTEGER;
ALTER TABLE "chemical_pool_schedule" ADD COLUMN     "replacementIntervalMonths" INTEGER;

-- The bound holds in the database too: 1 month to ten years (120 months), and days and months exclude each other.
ALTER TABLE "chemical" ADD CONSTRAINT "chemical_interval_unit" CHECK (
  ("replacementIntervalMonths" IS NULL OR ("replacementIntervalMonths" BETWEEN 1 AND 120 AND "replacementIntervalDays" IS NULL))
);
ALTER TABLE "chemical_pool_schedule" ADD CONSTRAINT "chemical_pool_schedule_interval_unit" CHECK (
  ("replacementIntervalMonths" IS NULL OR ("replacementIntervalMonths" BETWEEN 1 AND 120 AND "replacementIntervalDays" IS NULL))
);
