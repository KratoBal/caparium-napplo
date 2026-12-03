// The live transfer's exclusion run (card 6bc848a1; src/lib/live-exclusions.ts). Bundled to dist/live-exclusions.cjs; runs in the app
// container as the table owner (MIGRATE_DATABASE_URL), with the list on its standard input:
//
//   docker compose exec -T app node dist/live-exclusions.cjs < kizaro-lista.json                          (trial: changes nothing)
//   docker compose exec -T db caparium-backup                                                             (the verified backup)
//   docker compose exec -T app node dist/live-exclusions.cjs --eles --admin <login> < kizaro-lista.json   (live)
//
// The list: {"animals": [...], "feeds": [...], "pools": [...], "groups": [...], "species": [...], "chemicals": [...], "users": [...]},
// each a name or an id. A live run that would also touch things that stay (another animal's placement in a removed pool ...) needs
// --kereszt-ok on top, after Lili saw that part of the trial. Exit 0 done, 1 refused or failed, 2 a usage error.
import { PrismaClient } from "@prisma/client";
import { applyExclusions, backupProblem, ExclusionError, formatReport, parseExclusionList, resolveExclusions } from "../src/lib/live-exclusions";

class TrialRollback extends Error {}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const live = args.includes("--eles");
  const crossOk = args.includes("--kereszt-ok");
  const adminAt = args.indexOf("--admin");
  const adminLogin = adminAt >= 0 ? args[adminAt + 1] : undefined;
  const known = new Set(["--eles", "--kereszt-ok", "--admin", adminLogin]);
  const unknown = args.filter((a) => !known.has(a));
  if (unknown.length || (adminAt >= 0 && !adminLogin) || (live && !adminLogin)) {
    console.error("Használat: live-exclusions [--eles --admin <bejelentkezési név> [--kereszt-ok]] < lista.json");
    return 2;
  }
  const url = process.env.MIGRATE_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) {
    console.error("Nincs adatbázis-cím (MIGRATE_DATABASE_URL vagy DATABASE_URL).");
    return 2;
  }
  const list = parseExclusionList(await readStdin());
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    const now = new Date();
    let admin: { id: string } | null = null;
    if (live) {
      admin = await db.user.findFirst({ where: { loginId: adminLogin!, active: true, role: "ADMIN" }, select: { id: true } });
      if (!admin) throw new ExclusionError(`Az --admin „${adminLogin}” nem aktív adminisztrátor: a napló sorát ő írja alá.`);
      // a first look before the transaction, so a missing backup says so at once; the binding check is the one inside it
      const problem = await backupProblem(db, now);
      if (problem) throw new ExclusionError(problem);
    }
    let text = "";
    try {
      await db.$transaction(
        async (tx) => {
          // THE BINDING BACKUP CHECK, in the transaction before any delete (barracuda on #298): a write between a check outside and
          // the transaction's start would not show otherwise
          if (live) {
            const problem = await backupProblem(tx, now);
            if (problem) throw new ExclusionError(problem);
          }
          const resolved = await resolveExclusions(tx, list);
          if (admin && resolved.users.some((u) => u.id === admin!.id)) throw new ExclusionError("Az aláíró adminisztrátor maga is a kikapcsolandók között van.");
          const report = await applyExclusions(tx, resolved, now);
          text = formatReport(resolved, report, live);
          if (!live) throw new TrialRollback();
          if (report.crossImpact.length && !crossOk) throw new ExclusionError(`${text}\n\nMegmaradó elemeket is érint: --kereszt-ok nélkül nem fut. Semmi nem változott.`);
          await tx.auditEntry.create({
            data: {
              userId: admin!.id,
              action: "MASTER_CHANGE",
              entityType: "LiveExclusion",
              entityId: now.toISOString(),
              changes: {
                list: list as object,
                removed: report.removed,
                usersSwitchedOff: report.usersSwitchedOff,
                crossImpact: report.crossImpact,
              } as object,
              reason: "Éles átvitel: Lili kizáró listája (kártya 6bc848a1)",
            },
          });
        },
        { timeout: 600_000, maxWait: 60_000 },
      );
    } catch (e) {
      if (!(e instanceof TrialRollback)) throw e;
    }
    console.log(text);
    return 0;
  } finally {
    await db.$disconnect();
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (e) => {
    console.error(e instanceof ExclusionError ? e.message : e);
    process.exitCode = 1;
  },
);
