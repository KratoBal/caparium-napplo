// One-off repair (Lili 2026-12-02, acrobot 64751/64753): the pool's own reference ranges that were saved as a "change" and
// then corrected ("Helyesbítés"), so the pool's EARLIER measurements still stand on the common range ("ref: ≤ 10" under a
// corrected 100). The rule is `adoptCandidates` / `adoptFromTheStart` (src/lib/reference-adopt.ts): the same code the settings
// page runs when "Helyesbítés" is chosen on a pool's first own range.
//
//   node dist/reference-adopt.cjs                       DRY RUN: lists the rows and how many measurements would move; writes nothing
//   node dist/reference-adopt.cjs --since 2026-12-02    which rows (made on or after this day; default 2026-12-02)
//   node dist/reference-adopt.cjs --only NAGY:NO3,KARANTEN:NO3
//                                                       only these POOL:PARAMETER pairs (codes as the dry run prints them)
//   node dist/reference-adopt.cjs --apply [--manifest <file>]
//                                                       does it; --manifest writes every moved measurement with its previous binding
//
// Idempotent: an adopted row is no candidate again. Run as the app's own role (DATABASE_URL): it writes the audit trail.
import { PrismaClient } from "@prisma/client";
import { writeFileSync } from "node:fs";
import { adoptCandidates, adoptFromTheStart } from "../src/lib/reference-adopt";

const SYSTEM_USER_ID = "00000000-0000-0000-0000-000000000001";

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? (process.argv[i + 1] ?? null) : null;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const sinceText = arg("since") ?? "2026-12-02";
  const since = new Date(`${sinceText}T00:00:00.000Z`);
  if (Number.isNaN(since.getTime())) throw new Error(`--since is not a date: ${sinceText}`);
  const manifestPath = arg("manifest");
  const prisma = new PrismaClient();
  try {
    const only = arg("only")?.split(",").map((x) => x.trim().toUpperCase());
    const found = (await adoptCandidates(prisma, since)).filter((c) => !only || only.includes(`${c.poolCode}:${c.parameterCode}`.toUpperCase()));
    console.log(`${apply ? "APPLY" : "DRY RUN"}: ${found.length} own range(s) made since ${sinceText} that were corrected and still leave the pool's measurements on the common range`);
    for (const c of found) {
      console.log(`  ${c.poolCode} ${c.parameterCode}: min ${c.min ?? "-"} max ${c.max ?? "-"}, valid from ${c.validFrom}, measurements to move: ${c.toMove}`);
    }
    console.log(`  measurements to move in all: ${found.reduce((n, c) => n + c.toMove, 0)}`);
    if (!apply) {
      console.log("nothing written (add --apply)");
      return;
    }
    const manifest: { id: string; previous: string | null; to: string }[] = [];
    for (const c of found) {
      await prisma.$transaction(async (tx) => {
        const range = await tx.referenceRange.findUniqueOrThrow({ where: { id: c.rangeId } });
        const moved: { id: string; previous: string | null }[] = [];
        const { moved: n } = await adoptFromTheStart(tx, {
          range,
          actorId: SYSTEM_USER_ID,
          reason: "Helyesbítés visszamenőleg: a medence saját referenciája az első mentéskor változásként indult (Lili 2026-12-02)",
          manifest: moved,
        });
        for (const m of moved) manifest.push({ ...m, to: c.rangeId });
        console.log(`  done ${c.poolCode} ${c.parameterCode}: ${n} measurement(s) moved`);
      });
    }
    if (manifestPath) {
      writeFileSync(manifestPath, manifest.map((m) => JSON.stringify(m)).join("\n") + "\n");
      console.log(`manifest: ${manifest.length} line(s) -> ${manifestPath}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
