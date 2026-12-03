// The data of tests/integration/live-exclusions.test.ts, made through the app's own functions (so its rows are the rows the app makes),
// in that test's own database: run with `npx tsx` and that database's DATABASE_URL. Prints the ids it made as one JSON line.
// Synthetic only: no real animal, pool or person.
import { createPool } from "../../src/lib/admin";
import { createLifecycleEvent, createSpecies } from "../../src/lib/animals";
import { prisma } from "../../src/lib/db";
import { saveDosing } from "../../src/lib/dosing";
import { createMeasurement } from "../../src/lib/measurements";
import { businessDayOf, localTimeOf } from "../../src/lib/time";

async function main() {
  const user = await prisma.user.findUniqueOrThrow({ where: { loginId: "teszt.admin" } });
  const admin = { id: user.id, role: user.role };
  const rid = () => `kizaras-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  const now = new Date();
  const local = `${businessDayOf(now)}T${localTimeOf(new Date(now.getTime() - 60_000))}`;
  const group = async (code: string) => (await prisma.measurementGroup.findFirstOrThrow({ where: { code } })).id;
  const pool = async (code: string) => (await prisma.pool.findUniqueOrThrow({ where: { code } })).id;
  const param = async (code: string) => (await prisma.parameter.findFirstOrThrow({ where: { code } })).id;
  const chem = async (name: string) => (await prisma.chemicalName.findFirstOrThrow({ where: { name } })).chemicalId;
  const unit = async (symbol: string) => (await prisma.unit.findFirstOrThrow({ where: { symbol } })).id;

  // the pool Lili leaves out, with a measurement and a dosing of a chemical that stays
  const out = ((await createPool(admin, { requestId: rid(), name: "Kizart medence", code: "KIZART", volumeLiters: "100", groupIds: [], noWaterMeasurement: true }, new Date(now.getTime() - 3600_000))) as { id: string }).id;
  await createMeasurement(admin, { requestId: rid(), groupId: await group("NAPI_KIS"), poolId: out, parameterId: await param("SAL"), value: "35", measuredAtLocal: local, adhoc: true } as Parameters<typeof createMeasurement>[1], now);
  await saveDosing(admin, { requestId: rid(), performedAtLocal: local, poolId: out, chemicalId: await chem("Teszt só"), quantity: "100", unitId: await unit("g") }, now);
  // a dosing of the same chemical in a pool that stays: it must stay
  await saveDosing(admin, { requestId: rid(), performedAtLocal: local, poolId: await pool("NAGY"), chemicalId: await chem("Teszt só"), quantity: "200", unitId: await unit("g") }, now);

  // a species and an animal that STAY, the animal arriving in the pool that goes (the cross impact a live run needs --kereszt-ok for)
  const species = ((await createSpecies(admin, { requestId: rid(), scientificName: "Marado faj" })) as { id: string }).id;
  const arrival = await createLifecycleEvent(admin, { requestId: rid(), type: "ARRIVAL", newAnimal: { speciesId: species, name: "Marado Allat", sex: "MALE" }, toPoolId: out } as Parameters<typeof createLifecycleEvent>[1], now);

  console.log(JSON.stringify({ pool: out, species, animal: arrival.animalId }));
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
