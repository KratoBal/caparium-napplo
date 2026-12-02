-- Lili 2026-12-02 16:13 UTC (Caparium channel; acrobot 64875, 64876): in the big pools' group the daily water measurement's "Rátöltés" is two ticks,
-- SW and RO (the water the pool was topped up with), like the Visszamosás is three. Two new tick kinds; the old TOPUP rows stay as they are
-- (nobody can tell afterwards which water it was), and the Excel keeps their "volt". Nothing existing changes.
-- ROLLBACK: none for an enum value in use; unused, they can stay.
ALTER TYPE "PoolTickKind" ADD VALUE 'TOPUP_SW';
ALTER TYPE "PoolTickKind" ADD VALUE 'TOPUP_RO';
