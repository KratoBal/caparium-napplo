-- Lili 2026-12-03 15:12-15:19 UTC (Caparium channel; card a824641c, murena's description, acrobot 65898): the opening stock has its own
-- date, and the stock begins on it. A nullable column: every existing chemical keeps a computed start (no number changes) until
-- someone sets a date (the first stock line's date, or an admin's correction, logged).
-- ROLLBACK: ALTER TABLE "chemical" DROP COLUMN "stockStartDay"; (the set dates are lost; the stocks fall back to the computed start)
ALTER TABLE "chemical" ADD COLUMN "stockStartDay" DATE;
