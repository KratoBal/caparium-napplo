// The live transfer's exclusion run (card 6bc848a1; src/lib/live-exclusions.ts, prisma/live-exclusions.ts), the command itself, on
// ITS OWN database: the built-in exclusions take out the synthetic species, animals and group the other test files use by name.
// The stage's shape: migrations, the seed with the synthetic data, then tests/integration/live-exclusions-fixture.ts (a pool Lili
// leaves out, with a measurement and a dosing; an animal that stays, arriving in that pool). Synthetic data only.
// WHAT TURNS IT RED: a trial that changes something; an unknown or ambiguous name that does not stop the run; a live run without a
// verified, fresh, unchanged backup, without an admin, or touching what stays without --kereszt-ok; a live run that leaves a dependent
// row, removes what stays, deletes a test user instead of switching it off, or writes no audit row.
import { execFileSync, spawnSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma as appRole } from "@/lib/db";

const owner = new URL(process.env.OWNER_DATABASE_URL!);
const name = `${owner.pathname.slice(1)}_kizaras`;
const target = new URL(owner.toString());
target.pathname = `/${name}`;
const server = new URL(owner.toString());
server.pathname = "/postgres";
const besideTestDatabase = owner.pathname.slice(1).endsWith("_test");

const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: target.toString(), SEED_TEST_PASSWORD: "kizaras-proba-jelszo", CAPARIUM_SEED_SZINTETIKUS: "1" };
delete (env as Record<string, string | undefined>).CI;
delete (env as Record<string, string | undefined>).MIGRATE_DATABASE_URL;

let db: PrismaClient;
let made: { pool: string; species: string; animal: string };
/** the arrays of ids without a foreign key: one that keeps another id, one that held only the removed one */
const arrays = { paramBoth: "", paramOnly: "", dayBoth: "", dayOnly: "", nagy: "", plankton: "", tintahal: "" };

/** The command, as it runs in the container: the list on its standard input. */
function run(list: unknown, args: string[] = []) {
  const r = spawnSync("npx", ["tsx", "prisma/live-exclusions.ts", ...args], { input: typeof list === "string" ? list : JSON.stringify(list), env, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/** Every table's row count: a trial and a refused run must leave all of them as they were. */
async function snapshot(): Promise<Record<string, number>> {
  const tables = await db.$queryRaw<{ t: string }[]>`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY 1`;
  const out: Record<string, number> = {};
  for (const { t } of tables) out[t] = Number((await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${t}"`))[0]!.n);
  return out;
}

/** What db-backup.sh writes after its restore check: today's counts, now. */
async function verifiedBackup(at = new Date()) {
  const [c] = await db.$queryRaw<{ m: bigint; a: bigint; u: bigint }[]>`SELECT (SELECT count(*) FROM "measurement") AS m, (SELECT count(*) FROM "audit_entry") AS a, (SELECT count(*) FROM "app_user") AS u`;
  await db.backupCheck.create({ data: { at, file: "caparium-proba.dump", measurementRows: c!.m, auditRows: c!.a, userRows: c!.u } });
}

beforeAll(async () => {
  if (!besideTestDatabase) throw new Error(`this test needs a *_test owner database (got "${owner.pathname.slice(1)}")`);
  const admin = new PrismaClient({ datasourceUrl: server.toString() });
  try {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.$disconnect();
  }
  execFileSync("npx", ["prisma", "migrate", "deploy"], { stdio: "pipe", env });
  execFileSync("npx", ["tsx", "prisma/seed.ts"], { stdio: "pipe", env });
  made = JSON.parse(execFileSync("npx", ["tsx", "tests/integration/live-exclusions-fixture.ts"], { env, encoding: "utf8" }).trim().split("\n").at(-1)!);
  db = new PrismaClient({ datasourceUrl: target.toString() });
  // a real admin who stays (the seed's only admin is a test user, switched off by the run)
  await db.user.create({ data: { loginId: "valodi.admin", fullName: "Valodi Admin", role: "ADMIN" } });
  arrays.nagy = (await db.pool.findUniqueOrThrow({ where: { code: "NAGY" } })).id;
  arrays.plankton = (await db.feedName.findFirstOrThrow({ where: { name: "Teszt plankton" } })).feedId;
  arrays.tintahal = (await db.feedName.findFirstOrThrow({ where: { name: "Teszt tintahal" } })).feedId;
  const [p1, p2] = await db.groupParameter.findMany({ take: 2, orderBy: { id: "asc" } });
  await db.groupParameter.update({ where: { id: p1!.id }, data: { poolIds: [arrays.nagy, made.pool] } });
  await db.groupParameter.update({ where: { id: p2!.id }, data: { poolIds: [made.pool] } });
  arrays.paramBoth = p1!.id;
  arrays.paramOnly = p2!.id;
  const day = async (d: string, feedIds: string[]) => {
    const j = await db.journalDay.create({ data: { kind: "FEEDING", businessDay: new Date(`${d}T00:00:00Z`) } });
    return (await db.feedingDay.create({ data: { businessDay: new Date(`${d}T00:00:00Z`), journalDayId: j.id, feedIds } })).id;
  };
  arrays.dayBoth = await day("2030-01-01", [arrays.plankton, arrays.tintahal]);
  arrays.dayOnly = await day("2030-01-02", [arrays.plankton]);
  // a feeding of the group that goes (Teszt csoport), the animal that stays among its participants (barracuda on #298, point c)
  const groupId = (await db.animalGroupName.findFirstOrThrow({ where: { name: "Teszt csoport" } })).groupId;
  const by = (await db.user.findUniqueOrThrow({ where: { loginId: "teszt.admin" } })).id;
  const item = await db.feedingItem.create({
    data: { feedingDayId: arrays.dayBoth, groupId, feedId: arrays.tintahal, requestId: "kizaras-csoport-etetes", createdById: by, updatedById: by },
  });
  await db.feedingParticipant.create({ data: { itemId: item.id, animalId: made.animal } });
}, 300_000);

afterAll(async () => {
  await db?.$disconnect();
  if (!besideTestDatabase) return;
  const admin = new PrismaClient({ datasourceUrl: server.toString() });
  try {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  } finally {
    await admin.$disconnect();
  }
});

const LIST = { pools: ["Kizart medence"], feeds: ["Teszt plankton"] };

describe("the live transfer's exclusion run", () => {
  it("a trial names what would go, by table, with the built-ins and the cross impact, and changes nothing", async () => {
    const before = await snapshot();
    const r = run(LIST);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain("PRÓBA");
    expect(r.out).toMatch(/Fajok \(3\): Teszt faj A/);
    expect(r.out).toMatch(/Állatok a törölt fajjal együtt \(4\)/);
    expect(r.out).toMatch(/Csoportok \(1\): Teszt csoport/);
    expect(r.out).toMatch(/Medencék \(1\): Kizart medence/);
    expect(r.out).toMatch(/Kikapcsolt felhasználók \(3\)/);
    expect(r.out).toMatch(/  measurement: 1\n/);
    expect(r.out).toMatch(/  dosing: 1\n/);
    expect(r.out).toMatch(/  animal: 4\n/);
    expect(r.out).toContain("megmaradó állat elhelyezése törölt medencében: 1");
    expect(r.out).toContain("megmaradó állat részvétele törölt takarmány vagy csoport etetési tételén: 1");
    expect(r.out).toMatch(/megmaradó szer készletmozgása törölt medence adagolásával \(.*\): 1\n/);
    expect(r.out).toContain("Tömbökből kivett azonosítók: group_parameter.poolIds 1 sorban, feeding_day.feedIds 1 sorban");
    expect(r.out).toMatch(/csak törölt medence volt benne, változatlan\) 1 sorban, .*csak törölt takarmány volt benne, változatlan\) 1 sorban/);
    expect(await snapshot()).toEqual(before);
  });

  it("an unknown name stops the run and names it; nothing changes", async () => {
    const before = await snapshot();
    const r = run({ ...LIST, animals: ["Nincs Ilyen Allat"] });
    expect(r.code).toBe(1);
    expect(r.err).toContain("animals: „Nincs Ilyen Allat” nincs ilyen");
    expect(run({ kutyak: ["x"] }).err).toContain("Ismeretlen típus");
    expect(run("nem json").err).toContain("nem érvényes JSON");
    expect(await snapshot()).toEqual(before);
  });

  it("a live run needs an admin, then a verified backup that is fresh and has nothing written after it", async () => {
    const before = await snapshot();
    expect(run(LIST, ["--eles"]).code).toBe(2);
    expect(run(LIST, ["--eles", "--admin", "nincs.ilyen"]).err).toContain("nem aktív adminisztrátor");
    expect(run(LIST, ["--eles", "--admin", "valodi.admin"]).err).toContain("Nincs ellenőrzött mentés");
    await verifiedBackup(new Date(Date.now() - 61 * 60_000));
    expect(run(LIST, ["--eles", "--admin", "valodi.admin"]).err).toContain("perces, legfeljebb 60");
    await verifiedBackup();
    // a write after the backup: one audit row more than the backup counted
    await db.auditEntry.create({ data: { userId: (await db.user.findUniqueOrThrow({ where: { loginId: "valodi.admin" } })).id, action: "LOGIN", entityType: "User", entityId: "proba" } });
    expect(run(LIST, ["--eles", "--admin", "valodi.admin"]).err).toContain("óta írás történt");
    const after = await snapshot();
    // only the backup rows and the one audit row of this test itself
    expect({ ...after, backup_check: 0, audit_entry: 0 }).toEqual({ ...before, backup_check: 0, audit_entry: 0 });
  });

  it("a live run that touches what stays needs --kereszt-ok, and is rolled back without it", async () => {
    await verifiedBackup();
    const before = await snapshot();
    const r = run(LIST, ["--eles", "--admin", "valodi.admin"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("--kereszt-ok nélkül nem fut");
    expect(await snapshot()).toEqual(before);
  });

  it("the live run removes what goes with every dependent row, keeps what stays, switches the test users off and signs the audit", async () => {
    await verifiedBackup();
    const keptDosings = await db.dosing.count({ where: { poolId: { not: made.pool } } });
    const r = run(LIST, ["--eles", "--admin", "valodi.admin", "--kereszt-ok"]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain("ÉLES FUTÁS");
    // gone, with what hung on them
    expect(await db.species.count({ where: { scientificName: { startsWith: "Teszt faj" } } })).toBe(0);
    expect(await db.animalName.count({ where: { name: { startsWith: "Teszt " } } })).toBe(0);
    expect(await db.animalGroupName.count({ where: { name: "Teszt csoport" } })).toBe(0);
    expect(await db.pool.count({ where: { id: made.pool } })).toBe(0);
    expect(await db.measurement.count({ where: { poolId: made.pool } })).toBe(0);
    expect(await db.dosing.count({ where: { poolId: made.pool } })).toBe(0);
    expect(await db.feedName.count({ where: { name: "Teszt plankton" } })).toBe(0);
    // stays: the other species and animal (its placement in the removed pool went), the other pool's dosing, the other feeds
    expect(await db.species.count({ where: { id: made.species } })).toBe(1);
    expect(await db.animal.count({ where: { id: made.animal } })).toBe(1);
    expect(await db.placement.count({ where: { animalId: made.animal } })).toBe(0);
    expect(await db.feedingParticipant.count({ where: { animalId: made.animal } })).toBe(0);
    expect(await db.dosing.count()).toBe(keptDosings);
    expect(await db.feedName.count({ where: { name: "Teszt tintahal" } })).toBe(1);
    // the arrays: the removed id out where another stays; an array of only the removed one left as it was (empty would mean "all")
    expect((await db.groupParameter.findUniqueOrThrow({ where: { id: arrays.paramBoth } })).poolIds).toEqual([arrays.nagy]);
    expect((await db.groupParameter.findUniqueOrThrow({ where: { id: arrays.paramOnly } })).poolIds).toEqual([made.pool]);
    expect((await db.feedingDay.findUniqueOrThrow({ where: { id: arrays.dayBoth } })).feedIds).toEqual([arrays.tintahal]);
    expect((await db.feedingDay.findUniqueOrThrow({ where: { id: arrays.dayOnly } })).feedIds).toEqual([arrays.plankton]);
    // the test users: still there, off, no password, no session
    const users = await db.user.findMany({ where: { loginId: { startsWith: "teszt." } } });
    expect(users).toHaveLength(3);
    expect(users.every((u) => !u.active && u.passwordHash === null && u.deactivatedAt)).toBe(true);
    expect(await db.session.count({ where: { userId: { in: users.map((u) => u.id) } } })).toBe(0);
    // signed in the audit, by the admin who ran it
    const audit = await db.auditEntry.findFirstOrThrow({ where: { entityType: "LiveExclusion" } });
    expect(audit.userId).toBe((await db.user.findUniqueOrThrow({ where: { loginId: "valodi.admin" } })).id);
    expect(audit.changes).toMatchObject({ list: LIST });
    // a second trial finds nothing left of the list: the built-ins are absent (not an error), the named pool is now unknown
    expect(run({}).out).toContain("Beépített kizárás, ami ebben az adatbázisban nincs");
    expect(run(LIST).err).toContain("pools: „Kizart medence” nincs ilyen");
  });
});

describe("the backup proof is the owner's", () => {
  it("the application role can neither write a backup_check row (a forged backup) nor read the table", async () => {
    // the shared test database, as the server's role (tests/integration/env.ts)
    await expect(appRole.$executeRaw`INSERT INTO "backup_check" ("file", "measurementRows", "auditRows", "userRows") VALUES ('hamis.dump', 0, 0, 0)`).rejects.toThrow(/permission denied/);
    await expect(appRole.$queryRaw`SELECT * FROM "backup_check"`).rejects.toThrow(/permission denied/);
  });
});
