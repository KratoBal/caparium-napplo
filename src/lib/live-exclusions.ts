// THE LIVE TRANSFER'S EXCLUSION LIST (card 6bc848a1; Lili 2026-11-10 16:17 UTC, msg 1569747874164641803; acrobot 66001, 66003). The
// test instance becomes the live one in place (Balázs 2026-11-28): before that, what Lili names is taken out of it, everything else
// stays. By type (animals, feeds, pools, groups, species, chemicals), by name or by id; with each one, every row that hangs on it
// (measurements, feedings, dosings ...), leaf first, since every foreign key is RESTRICT. The test outage's leftovers of 2026-10-30
// (Teszt faj A/B/C, Teszt csoport) go in any case, and the test users are switched off (not deleted: their rows stay theirs).
//
// THE AUDIT STAYS: audit_entry is append-only (triggers, K6). Rows about a removed thing keep its id and their change record.
//
// A TRIAL RUNS THE SAME DELETES and rolls them back: its numbers are what a live run would remove, and a delete the database refuses
// shows in the trial, not on the day. A LIVE RUN needs a verified backup taken after the last write (backup_check, written by
// scripts/db-backup.sh after its restore check) and an admin to sign the audit row; it runs in one transaction.
import { Prisma, type PrismaClient } from "@prisma/client";

export type ExclusionList = {
  animals?: string[];
  feeds?: string[];
  pools?: string[];
  groups?: string[];
  species?: string[];
  chemicals?: string[];
  users?: string[];
};

const KINDS = ["animals", "feeds", "pools", "groups", "species", "chemicals", "users"] as const;
type Kind = (typeof KINDS)[number];

/** Always out, whether listed or not; a built-in that is not there is not an error (a fresh database has none). */
export const BUILT_IN: Required<Pick<ExclusionList, "species" | "groups" | "users">> = {
  species: ["Teszt faj A", "Teszt faj B", "Teszt faj C"],
  groups: ["Teszt csoport"],
  users: ["teszt.admin", "teszt.akvarista1", "teszt.akvarista2"],
};

/** A verified backup is at most this old when a live run starts. */
export const BACKUP_MAX_AGE_MINUTES = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ExclusionError extends Error {}

/** The list file: an object of string arrays by the known kinds; anything else is refused before the database is asked. */
export function parseExclusionList(text: string): ExclusionList {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ExclusionError("A lista nem érvényes JSON.");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ExclusionError("A lista egy JSON objektum legyen, típusonként egy névsorral.");
  const out: ExclusionList = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!(KINDS as readonly string[]).includes(key)) throw new ExclusionError(`Ismeretlen típus a listában: ${key} (ismert: ${KINDS.join(", ")}).`);
    if (!Array.isArray(value) || value.some((v) => typeof v !== "string" || !v.trim())) throw new ExclusionError(`A(z) ${key} lista nem üres szövegek tömbje.`);
    out[key as Kind] = value.map((v: string) => v.trim());
  }
  return out;
}

type Db = PrismaClient | Prisma.TransactionClient;
type Found = { id: string; label: string };

/** One name or id to the rows it names: an id that exists, else every row whose name (any of its names) is this. */
async function lookup(db: Db, kind: Kind, key: string): Promise<Found[]> {
  const byId = UUID.test(key);
  switch (kind) {
    case "species": {
      const rows = await db.species.findMany({ where: byId ? { id: key } : { OR: [{ scientificName: key }, { hungarianName: key }] } });
      return rows.map((r) => ({ id: r.id, label: r.scientificName }));
    }
    case "animals": {
      const rows = await db.animal.findMany({ where: byId ? { id: key } : { names: { some: { name: key } } }, include: { names: true } });
      return rows.map((r) => ({ id: r.id, label: r.names.at(-1)?.name ?? r.id }));
    }
    case "feeds": {
      const rows = await db.feed.findMany({ where: byId ? { id: key } : { names: { some: { name: key } } }, include: { names: true } });
      return rows.map((r) => ({ id: r.id, label: r.names.at(-1)?.name ?? r.id }));
    }
    case "pools": {
      const rows = await db.pool.findMany({ where: byId ? { id: key } : { OR: [{ code: key }, { names: { some: { displayName: key } } }] }, include: { names: true } });
      return rows.map((r) => ({ id: r.id, label: r.names.at(-1)?.displayName ?? r.code }));
    }
    case "groups": {
      const rows = await db.animalGroup.findMany({ where: byId ? { id: key } : { names: { some: { name: key } } }, include: { names: true } });
      return rows.map((r) => ({ id: r.id, label: r.names.at(-1)?.name ?? r.id }));
    }
    case "chemicals": {
      const rows = await db.chemical.findMany({ where: byId ? { id: key } : { names: { some: { name: key } } }, include: { names: true } });
      return rows.map((r) => ({ id: r.id, label: r.names.at(-1)?.name ?? r.id }));
    }
    case "users": {
      const rows = await db.user.findMany({ where: byId ? { id: key } : { loginId: key } });
      return rows.map((r) => ({ id: r.id, label: r.loginId }));
    }
  }
}

export type Resolved = Record<Kind, Found[]> & {
  /** the animals that go because their species goes (named in the report: Lili sees each one) */
  animalsBySpecies: Found[];
  /** built-ins that are not in this database */
  builtInMissing: string[];
};

/**
 * The list (and the built-ins) to rows. AN UNKNOWN OR AMBIGUOUS NAME STOPS EVERYTHING: a typo must not leave a thing in that Lili
 * wanted out, nor a shared name take two things out; an ambiguous one is given by its id instead.
 */
export async function resolveExclusions(db: Db, list: ExclusionList, opts: { builtIns: boolean } = { builtIns: true }): Promise<Resolved> {
  const problems: string[] = [];
  const builtInMissing: string[] = [];
  const out = Object.fromEntries(KINDS.map((k) => [k, [] as Found[]])) as Record<Kind, Found[]>;
  for (const kind of KINDS) {
    const wanted = new Map<string, boolean>();
    for (const key of list[kind] ?? []) wanted.set(key, false);
    if (opts.builtIns) for (const key of (BUILT_IN as Partial<Record<Kind, string[]>>)[kind] ?? []) if (!wanted.has(key)) wanted.set(key, true);
    for (const [key, builtIn] of wanted) {
      const rows = await lookup(db, kind, key);
      if (rows.length === 0) {
        if (builtIn) builtInMissing.push(`${kind}: ${key}`);
        else problems.push(`${kind}: „${key}” nincs ilyen`);
      } else if (rows.length > 1) {
        problems.push(`${kind}: „${key}” több elemet is jelöl (${rows.map((r) => r.id).join(", ")}): azonosítóval add meg`);
      } else if (!out[kind].some((f) => f.id === rows[0]!.id)) {
        out[kind].push(rows[0]!);
      }
    }
  }
  if (problems.length > 0) throw new ExclusionError(`A lista nem egyértelmű, semmi nem történt:\n- ${problems.join("\n- ")}`);
  const named = new Set(out.animals.map((a) => a.id));
  const bySpecies = out.species.length
    ? await db.animal.findMany({ where: { speciesId: { in: out.species.map((s) => s.id) } }, include: { names: true } })
    : [];
  const animalsBySpecies = bySpecies.filter((a) => !named.has(a.id)).map((a) => ({ id: a.id, label: a.names.at(-1)?.name ?? a.id }));
  return { ...out, animalsBySpecies, builtInMissing };
}

export type ExclusionReport = {
  removed: { table: string; rows: number }[];
  /** rows of things that STAY, removed with a thing that goes (another animal's placement in a removed pool ...) */
  crossImpact: { what: string; rows: number }[];
  usersSwitchedOff: number;
  arraysCleaned: { what: string; rows: number }[];
  /** arrays that held only removed ids: left as they are (emptied, they would mean "every pool" or "every feed") */
  arraysLeft: { what: string; rows: number }[];
};

/**
 * Every delete, leaf first, in the given transaction. The numbers are what the database removed; the caller commits or rolls back.
 */
export async function applyExclusions(tx: Prisma.TransactionClient, r: Resolved, now: Date): Promise<ExclusionReport> {
  const ids = (list: Found[]) => list.map((f) => f.id);
  const A = [...ids(r.animals), ...ids(r.animalsBySpecies)];
  const F = ids(r.feeds);
  const P = ids(r.pools);
  const G = ids(r.groups);
  const S = ids(r.species);
  const C = ids(r.chemicals);
  const U = ids(r.users);

  // what STAYS and is touched: counted before anything goes (raw SQL: a NOT IN over a nullable column must keep its NULL rows)
  const count = async (sql: Prisma.Sql) => Number((await tx.$queryRaw<{ n: bigint }[]>(sql))[0]!.n);
  const crossImpact = [
    {
      what: "megmaradó állat elhelyezése törölt medencében",
      rows: await count(Prisma.sql`SELECT count(*) AS n FROM "placement" WHERE "poolId" = ANY(${P}::uuid[]) AND NOT ("animalId" = ANY(${A}::uuid[]))`),
    },
    {
      what: "megmaradó állat életút-eseménye törölt medencébe vagy csoportba",
      rows: await count(Prisma.sql`SELECT count(*) AS n FROM "lifecycle_event" WHERE ("toPoolId" = ANY(${P}::uuid[]) OR "toGroupId" = ANY(${G}::uuid[])) AND NOT ("animalId" = ANY(${A}::uuid[]))`),
    },
    {
      what: "megmaradó állat tagsága törölt csoportban",
      rows: await count(Prisma.sql`SELECT count(*) AS n FROM "animal_group_membership" WHERE "groupId" = ANY(${G}::uuid[]) AND NOT ("animalId" = ANY(${A}::uuid[]))`),
    },
    {
      what: "megmaradó állat vagy csoport etetési tétele törölt takarmánnyal",
      rows: await count(
        Prisma.sql`SELECT count(*) AS n FROM "feeding_item" WHERE "feedId" = ANY(${F}::uuid[]) AND NOT COALESCE("animalId" = ANY(${A}::uuid[]), false) AND NOT COALESCE("groupId" = ANY(${G}::uuid[]), false)`,
      ),
    },
    {
      what: "megmaradó állat részvétele törölt takarmány vagy csoport etetési tételén",
      rows: await count(
        Prisma.sql`SELECT count(*) AS n FROM "feeding_participant" WHERE "itemId" IN (SELECT "id" FROM "feeding_item" WHERE "animalId" = ANY(${A}::uuid[]) OR "feedId" = ANY(${F}::uuid[]) OR "groupId" = ANY(${G}::uuid[])) AND NOT ("animalId" = ANY(${A}::uuid[]))`,
      ),
    },
    {
      what: "megmaradó szer adagolása törölt medencében",
      rows: await count(Prisma.sql`SELECT count(*) AS n FROM "dosing" WHERE "poolId" = ANY(${P}::uuid[]) AND NOT ("chemicalId" = ANY(${C}::uuid[]))`),
    },
    {
      what: "megmaradó szer készletmozgása törölt medence adagolásával (a szer aktuális készlete ennyi tétellel NŐ, mert a felhasználás eltűnik)",
      rows: await count(
        Prisma.sql`SELECT count(*) AS n FROM "stock_movement" WHERE "dosingId" IN (SELECT "id" FROM "dosing" WHERE "poolId" = ANY(${P}::uuid[])) AND NOT ("chemicalId" = ANY(${C}::uuid[]))`,
      ),
    },
    {
      what: "export-fájl, ami törölt medencét nevez (a fájl és a tartalma marad)",
      rows: await count(Prisma.sql`SELECT count(*) AS n FROM "export_file" WHERE "poolId" = ANY(${P}::uuid[])`),
    },
  ].filter((c) => c.rows > 0);

  const removed: { table: string; rows: number }[] = [];
  const del = async (table: string, run: Promise<number>) => removed.push({ table, rows: await run });
  const items = Prisma.sql`SELECT "id" FROM "feeding_item" WHERE "animalId" = ANY(${A}::uuid[]) OR "feedId" = ANY(${F}::uuid[]) OR "groupId" = ANY(${G}::uuid[])`;
  const runs = Prisma.sql`SELECT "id" FROM "calculator_run" WHERE "animalId" = ANY(${A}::uuid[])`;
  const dosings = Prisma.sql`SELECT "id" FROM "dosing" WHERE "chemicalId" = ANY(${C}::uuid[]) OR "poolId" = ANY(${P}::uuid[])`;
  const measurements = Prisma.sql`SELECT "id" FROM "measurement" WHERE "poolId" = ANY(${P}::uuid[])`;

  // the animals' feeding side
  await del("feeding_reference", tx.$executeRaw`DELETE FROM "feeding_reference" WHERE "animalId" = ANY(${A}::uuid[]) OR "groupId" = ANY(${G}::uuid[]) OR "calculatorRunId" IN (${runs})`);
  await del("calculator_run", tx.$executeRaw`DELETE FROM "calculator_run" WHERE "animalId" = ANY(${A}::uuid[])`);
  await del("feeding_quantity", tx.$executeRaw`DELETE FROM "feeding_quantity" WHERE "itemId" IN (${items})`);
  await del("feeding_participant", tx.$executeRaw`DELETE FROM "feeding_participant" WHERE "itemId" IN (${items}) OR "animalId" = ANY(${A}::uuid[])`);
  await del("feeding_item", tx.$executeRaw`DELETE FROM "feeding_item" WHERE "id" IN (${items})`);
  await del("feeding_selection", tx.$executeRaw`DELETE FROM "feeding_selection" WHERE "animalId" = ANY(${A}::uuid[])`);
  await del("eating_status", tx.$executeRaw`DELETE FROM "eating_status" WHERE "animalId" = ANY(${A}::uuid[])`);
  await del("body_weight", tx.$executeRaw`DELETE FROM "body_weight" WHERE "animalId" = ANY(${A}::uuid[])`);
  await del("feeding_plan", tx.$executeRaw`DELETE FROM "feeding_plan" WHERE "animalId" = ANY(${A}::uuid[])`);
  await del("feeding_list_animal", tx.$executeRaw`DELETE FROM "feeding_list_animal" WHERE "animalId" = ANY(${A}::uuid[])`);
  await del("feeding_list_feed", tx.$executeRaw`DELETE FROM "feeding_list_feed" WHERE "feedId" = ANY(${F}::uuid[])`);
  // the animals' life and place
  await del("animal_group_membership", tx.$executeRaw`DELETE FROM "animal_group_membership" WHERE "animalId" = ANY(${A}::uuid[]) OR "groupId" = ANY(${G}::uuid[])`);
  await del("placement", tx.$executeRaw`DELETE FROM "placement" WHERE "animalId" = ANY(${A}::uuid[]) OR "poolId" = ANY(${P}::uuid[])`);
  await del("lifecycle_event", tx.$executeRaw`DELETE FROM "lifecycle_event" WHERE "animalId" = ANY(${A}::uuid[]) OR "toPoolId" = ANY(${P}::uuid[]) OR "toGroupId" = ANY(${G}::uuid[])`);
  await del("animal_name", tx.$executeRaw`DELETE FROM "animal_name" WHERE "animalId" = ANY(${A}::uuid[])`);
  await del("animal", tx.$executeRaw`DELETE FROM "animal" WHERE "id" = ANY(${A}::uuid[])`);
  await del("animal_group_name", tx.$executeRaw`DELETE FROM "animal_group_name" WHERE "groupId" = ANY(${G}::uuid[])`);
  await del("animal_group", tx.$executeRaw`DELETE FROM "animal_group" WHERE "id" = ANY(${G}::uuid[])`);
  await del("species", tx.$executeRaw`DELETE FROM "species" WHERE "id" = ANY(${S}::uuid[])`);
  // the feeds
  await del("withdrawal_quantity", tx.$executeRaw`DELETE FROM "withdrawal_quantity" WHERE "itemId" IN (SELECT "id" FROM "withdrawal_item" WHERE "feedId" = ANY(${F}::uuid[]))`);
  await del("withdrawal_item", tx.$executeRaw`DELETE FROM "withdrawal_item" WHERE "feedId" = ANY(${F}::uuid[])`);
  await del("feed_intake_quantity", tx.$executeRaw`DELETE FROM "feed_intake_quantity" WHERE "itemId" IN (SELECT "id" FROM "feed_intake_item" WHERE "feedId" = ANY(${F}::uuid[]))`);
  await del("feed_intake_item", tx.$executeRaw`DELETE FROM "feed_intake_item" WHERE "feedId" = ANY(${F}::uuid[])`);
  await del("coral_feed_dose", tx.$executeRaw`DELETE FROM "coral_feed_dose" WHERE "feedId" = ANY(${F}::uuid[])`);
  await del("feed_period", tx.$executeRaw`DELETE FROM "feed_period" WHERE "feedId" = ANY(${F}::uuid[])`);
  await del("feed_name", tx.$executeRaw`DELETE FROM "feed_name" WHERE "feedId" = ANY(${F}::uuid[])`);
  await del("feed", tx.$executeRaw`DELETE FROM "feed" WHERE "id" = ANY(${F}::uuid[])`);
  // the chemicals, and the dosings of a removed pool
  await del("stock_movement", tx.$executeRaw`DELETE FROM "stock_movement" WHERE "chemicalId" = ANY(${C}::uuid[]) OR "dosingId" IN (${dosings})`);
  await del("dosing", tx.$executeRaw`DELETE FROM "dosing" WHERE "id" IN (${dosings})`);
  await del("chemical_pool_schedule", tx.$executeRaw`DELETE FROM "chemical_pool_schedule" WHERE "chemicalId" = ANY(${C}::uuid[]) OR "poolId" = ANY(${P}::uuid[])`);
  await del("chemical_name", tx.$executeRaw`DELETE FROM "chemical_name" WHERE "chemicalId" = ANY(${C}::uuid[])`);
  await del("chemical", tx.$executeRaw`DELETE FROM "chemical" WHERE "id" = ANY(${C}::uuid[])`);
  // the pools
  await del("export_item", tx.$executeRaw`DELETE FROM "export_item" WHERE "measurementId" IN (${measurements})`);
  await del("measurement", tx.$executeRaw`DELETE FROM "measurement" WHERE "poolId" = ANY(${P}::uuid[])`);
  await del("reference_range", tx.$executeRaw`DELETE FROM "reference_range" WHERE "poolId" = ANY(${P}::uuid[])`);
  await del("pool_tick", tx.$executeRaw`DELETE FROM "pool_tick" WHERE "poolId" = ANY(${P}::uuid[])`);
  await del("group_membership", tx.$executeRaw`DELETE FROM "group_membership" WHERE "poolId" = ANY(${P}::uuid[])`);
  await del("pool_period", tx.$executeRaw`DELETE FROM "pool_period" WHERE "poolId" = ANY(${P}::uuid[])`);
  await del("pool_name", tx.$executeRaw`DELETE FROM "pool_name" WHERE "poolId" = ANY(${P}::uuid[])`);
  await del("pool", tx.$executeRaw`DELETE FROM "pool" WHERE "id" = ANY(${P}::uuid[])`);

  // ids kept in arrays, without a foreign key: the removed ones are taken out of them. AN EMPTY ARRAY MEANS "EVERY POOL" (a column of
  // every pool) or "EVERY FEED" (no day's choice yet), so an array that held only removed ids is left as it is: its leftover ids match
  // nothing, which keeps its meaning ("no pool that exists"), where emptying it would turn the column on for every pool
  const keepsOne = (column: "poolIds" | "feedIds", removedIds: string[]) =>
    Prisma.sql`EXISTS (SELECT 1 FROM unnest(${Prisma.raw(`"${column}"`)}) x WHERE x <> ALL(${removedIds}::uuid[]))`;
  const arraysCleaned = [
    {
      what: "group_parameter.poolIds",
      rows: P.length
        ? await tx.$executeRaw`UPDATE "group_parameter" SET "poolIds" = ARRAY(SELECT x FROM unnest("poolIds") WITH ORDINALITY AS u(x, i) WHERE x <> ALL(${P}::uuid[]) ORDER BY i) WHERE "poolIds" && ${P}::uuid[] AND ${keepsOne("poolIds", P)}`
        : 0,
    },
    {
      what: "feeding_day.feedIds",
      rows: F.length
        ? await tx.$executeRaw`UPDATE "feeding_day" SET "feedIds" = ARRAY(SELECT x FROM unnest("feedIds") WITH ORDINALITY AS u(x, i) WHERE x <> ALL(${F}::uuid[]) ORDER BY i) WHERE "feedIds" && ${F}::uuid[] AND ${keepsOne("feedIds", F)}`
        : 0,
    },
  ].filter((a) => a.rows > 0);
  const arraysLeft = [
    { what: "group_parameter.poolIds (csak törölt medence volt benne, változatlan)", rows: P.length ? await count(Prisma.sql`SELECT count(*) AS n FROM "group_parameter" WHERE "poolIds" && ${P}::uuid[]`) : 0 },
    { what: "feeding_day.feedIds (csak törölt takarmány volt benne, változatlan)", rows: F.length ? await count(Prisma.sql`SELECT count(*) AS n FROM "feeding_day" WHERE "feedIds" && ${F}::uuid[]`) : 0 },
  ].filter((a) => a.rows > 0);

  // the test users are switched off, not deleted: what they recorded stays theirs, and none of them can sign in
  let usersSwitchedOff = 0;
  if (U.length) {
    await del("session", tx.$executeRaw`DELETE FROM "session" WHERE "userId" = ANY(${U}::uuid[])`);
    await del("password_reset", tx.$executeRaw`DELETE FROM "password_reset" WHERE "userId" = ANY(${U}::uuid[])`);
    usersSwitchedOff = await tx.$executeRaw`UPDATE "app_user" SET "active" = false, "passwordHash" = NULL, "deactivatedAt" = COALESCE("deactivatedAt", ${now}) WHERE "id" = ANY(${U}::uuid[])`;
  }
  return { removed: removed.filter((x) => x.rows > 0), crossImpact, usersSwitchedOff, arraysCleaned, arraysLeft };
}

/**
 * THE BACKUP A LIVE RUN NEEDS: the newest backup_check row (written by scripts/db-backup.sh after its restore check), at most
 * BACKUP_MAX_AGE_MINUTES old, and its counts equal to today's. measurement, audit_entry and app_user only grow, and every save writes
 * an audit row (a sign-in too), so equal counts mean nothing was written since that backup. null when it holds, else why not.
 */
export async function backupProblem(db: Db, now: Date): Promise<string | null> {
  const last = await db.backupCheck.findFirst({ orderBy: { id: "desc" } });
  if (!last) return "Nincs ellenőrzött mentés: előbb a caparium-backup fusson le a db konténerben (a visszatöltési ellenőrzéssel).";
  const ageMinutes = (now.getTime() - last.at.getTime()) / 60_000;
  if (ageMinutes > BACKUP_MAX_AGE_MINUTES)
    return `A legutolsó ellenőrzött mentés (${last.file}) ${Math.floor(ageMinutes)} perces, legfeljebb ${BACKUP_MAX_AGE_MINUTES} lehet: új mentés kell.`;
  const [row] = await db.$queryRaw<{ m: bigint; a: bigint; u: bigint }[]>`SELECT (SELECT count(*) FROM "measurement") AS m, (SELECT count(*) FROM "audit_entry") AS a, (SELECT count(*) FROM "app_user") AS u`;
  const now3 = [row!.m, row!.a, row!.u];
  const then3 = [last.measurementRows, last.auditRows, last.userRows];
  if (now3.some((v, i) => v !== then3[i]))
    return `A mentés (${last.file}) óta írás történt (mérés, napló, felhasználó: akkor ${then3.join("/")}, most ${now3.join("/")}): új mentés kell, és közben senki ne dolgozzon a rendszerben.`;
  return null;
}

/** The trial's and the live run's report, in the words Lili reads. */
export function formatReport(r: Resolved, report: ExclusionReport, live: boolean): string {
  const lines: string[] = [];
  lines.push(live ? "ÉLES FUTÁS: ezek törlődtek." : "PRÓBA: ezek törlődnének (semmi nem változott).");
  const names: Record<Kind, string> = { animals: "Állatok", feeds: "Takarmányok", pools: "Medencék", groups: "Csoportok", species: "Fajok", chemicals: "Vegyszerek", users: "Kikapcsolt felhasználók" };
  for (const kind of KINDS) {
    const list = r[kind];
    if (list.length) lines.push(`${names[kind]} (${list.length}): ${list.map((f) => `${f.label} [${f.id}]`).join(", ")}`);
  }
  if (r.animalsBySpecies.length) lines.push(`Állatok a törölt fajjal együtt (${r.animalsBySpecies.length}): ${r.animalsBySpecies.map((f) => `${f.label} [${f.id}]`).join(", ")}`);
  if (r.builtInMissing.length) lines.push(`Beépített kizárás, ami ebben az adatbázisban nincs (rendben): ${r.builtInMissing.join("; ")}`);
  lines.push("Sorok táblánként:");
  for (const x of report.removed) lines.push(`  ${x.table}: ${x.rows}`);
  if (report.removed.length === 0) lines.push("  (egy sor sem)");
  if (report.arraysCleaned.length) lines.push(`Tömbökből kivett azonosítók: ${report.arraysCleaned.map((a) => `${a.what} ${a.rows} sorban`).join(", ")}`);
  if (report.arraysLeft.length) lines.push(`Tömbök, amelyekben csak törölt azonosító volt (változatlanok, mert az üres tömb „mindet” jelentené): ${report.arraysLeft.map((a) => `${a.what} ${a.rows} sorban`).join(", ")}`);
  if (report.usersSwitchedOff) lines.push(`Kikapcsolt felhasználó: ${report.usersSwitchedOff} (a rögzítéseik maradnak)`);
  if (report.crossImpact.length) {
    lines.push("FIGYELEM, MEGMARADÓ ELEMEKET IS ÉRINT:");
    for (const c of report.crossImpact) lines.push(`  ${c.what}: ${c.rows}`);
  }
  lines.push("A napló (audit) sorai maradnak.");
  return lines.join("\n");
}
