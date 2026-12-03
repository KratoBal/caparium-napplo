-- A verified backup, as scripts/db-backup.sh measured it (card 6bc848a1): one row after every backup whose restore check passed, with
-- the row counts it compared. The live transfer's exclusion run (prisma/live-exclusions.ts) starts only after a fresh row whose counts
-- equal today's: then nothing was written since that backup. Written by the owner (the backup runs as it) and read by the owner; the
-- server's role neither writes nor reads it, so the app cannot forge a backup.
-- Rollback: DROP TABLE "backup_check";
CREATE TABLE "backup_check" (
    "id" SERIAL NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "file" TEXT NOT NULL,
    "measurementRows" BIGINT NOT NULL,
    "auditRows" BIGINT NOT NULL,
    "userRows" BIGINT NOT NULL,

    CONSTRAINT "backup_check_pkey" PRIMARY KEY ("id")
);

REVOKE ALL ON "backup_check" FROM caparium_app;
REVOKE ALL ON SEQUENCE "backup_check_id_seq" FROM caparium_app;
