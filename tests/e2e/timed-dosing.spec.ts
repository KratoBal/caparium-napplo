// Lili 2026-12-01 10:22-10:30 UTC (Caparium thread, card 0f0e17d8): the timed dosing (carbon, a nitrate-binding pad: replaced in the same place
// every x weeks). The rules and the stock are measured in tests/integration/timed-dosing.test.ts and tests/unit/dose-schedule.test.ts; here it
// is the real pages: the admin gives a new chemical its timing, a dosing sets the pool's own interval, the home screen counts down, and the
// check-off on the home screen is an ordinary dosing (a second row in the log).
import { expect, test, type Page } from "@playwright/test";
import { gotoAfterSave } from "../support/goto-after-save";
import { daysBetween } from "../../src/lib/dose-schedule";
import { addMonths } from "../../src/lib/time";

const PASSWORD = process.env.SEED_TEST_PASSWORD ?? "";

async function login(page: Page, loginId: string) {
  await page.goto("/belepes");
  await page.getByLabel("Felhasználónév").fill(loginId);
  await page.getByLabel("Jelszó").fill(PASSWORD);
  await page.getByRole("button", { name: "Bejelentkezés" }).click();
  await expect(page.getByRole("heading", { name: "Jó munkát!" })).toBeVisible();
}

test.beforeAll(() => {
  if (!PASSWORD) throw new Error("SEED_TEST_PASSWORD must be set for the e2e run");
});

// The chemicals a test made and has not yet made inactive. A test that fails midway (CI #289: "page.goto ... is interrupted by another
// navigation") would leave its countdown on the home screen, and every later spec of the run failed on that row ("1 nap" where "2 nap" was
// expected). The hook makes them inactive whatever happened, so one flake is one failure and not four.
const toDeactivate: string[] = [];
test.afterEach(async ({ page }) => {
  for (const name of toDeactivate.splice(0)) {
    try {
      await page.goto("/adagolas");
      const off = page.getByRole("button", { name: `${name}: inaktiválás` });
      if ((await off.count()) > 0) {
        await off.click();
        await expect(page.getByText("Inaktiválva.")).toBeVisible();
      }
    } catch {
      // the test's own failure is the one that counts
    }
  }
});

test("a timed chemical: the dosing's own interval, the home countdown and the check-off as a dosing", async ({ page }, info) => {
  // a name of its own per project and attempt: the chemical stays in the database, and is made inactive at the end so the home screen of the
  // specs after this one carries no countdown
  const name = `Idozitett szen ${info.project.name} ${info.retry} ${Date.now() % 100000}`;
  toDeactivate.push(name);
  await login(page, "teszt.admin");
  await page.goto("/adagolas");

  // 1. the admin gives the new chemical its timing: every 30 days, the notice at the default 5 (left empty)
  const fresh = page.getByTestId("new-chemical");
  await fresh.getByLabel("Új vegyszer neve").fill(name);
  await fresh.getByLabel("Készlet egysége").selectOption({ label: "g" });
  await fresh.getByLabel("Új vegyszer csereideje", { exact: true }).fill("30");
  await fresh.getByLabel("Új vegyszer csereidejének egysége").selectOption({ label: "nap" });
  await fresh.getByRole("button", { name: "Felvétel" }).click();
  await expect(fresh.getByRole("status")).toHaveText("Vegyszer felvéve.");
  await expect(page.getByTestId("stock").getByRole("row").filter({ hasText: name })).toContainText("30 naponta cserélendő");

  // 2. a dosing in the Sózó pool with the pool's own interval of 1 day: due tomorrow, inside the 5 notice days, so the count shows today
  const form = page.getByTestId("dosing-form");
  await form.getByLabel("Medence", { exact: true }).selectOption({ label: "Sózó" });
  await form.getByLabel("Szer", { exact: true }).selectOption({ label: name });
  await form.getByLabel("Mennyiség", { exact: true }).fill("7");
  await form.getByLabel("Egység", { exact: true }).selectOption({ label: "g" });
  // the section opens by itself for a chemical that is timed (this one is: 30 days); a click on its heading would close it
  const schedule = form.getByTestId("dosing-schedule");
  if (!(await schedule.evaluate((el) => (el as HTMLDetailsElement).open))) await schedule.locator("summary").click();
  await form.getByLabel("Csereidő ennél a medencénél").fill("1");
  await form.getByLabel("Csereidő egysége", { exact: true }).selectOption({ label: "nap" });
  await form.getByRole("button", { name: "+ Adagolás mentése" }).click();
  await expect(form.getByRole("status").first()).toHaveText("Adagolás mentve.");
  const log = page.getByTestId("dosing-log");
  await expect(log.getByRole("row").filter({ hasText: name })).toHaveCount(1);

  // 3. the timed list counts down for this chemical in this pool, and offers the check-off with the last amount (the dosing page's list holds
  // only the timed rows; the home list is the merged one and capped at three rows)
  await page.goto("/adagolas");
  const item = page.locator('[data-testid^="due-"]').filter({ hasText: name });
  await expect(item).toContainText("Sózó");
  await expect(item.getByTestId("due-state")).toHaveText("1 nap");
  await expect(item.getByTestId("due-checkoff")).toHaveText("Kész 7 g");

  // 4. the check-off is a dosing: who, when, how much, in the log as a second row
  await item.getByTestId("due-checkoff").click();
  await expect(page.getByTestId("notice-timed").getByRole("status")).toHaveText("Kipipálva: az adagolás rögzítve, a készletből levonva.");
  // the check-off refreshes the page by itself: a goto while that refresh runs is "interrupted by another navigation" (CI #289, 2026-12-02)
  await page.waitForLoadState("networkidle");
  await gotoAfterSave(page, "/adagolas");
  await expect(log.getByRole("row").filter({ hasText: name })).toHaveCount(2);
  await expect(log.getByRole("row").filter({ hasText: name }).first()).toContainText("7 g");

  // 5. the pool's own value is kept: the form shows it for this pair
  const again = page.getByTestId("dosing-form");
  await again.getByLabel("Medence", { exact: true }).selectOption({ label: "Sózó" });
  await again.getByLabel("Szer", { exact: true }).selectOption({ label: name });
  await expect(again.getByLabel("Csereidő ennél a medencénél")).toHaveValue("1");

  // 6. "Itt már nem használjuk" straight from the home row (review of #284): the pair leaves the list, the dosing page offers the way back
  await expect(again.getByTestId("dosing-not-in-use")).toContainText("Ennél a medencénél a csere jelzése él.");
  await page.goto("/adagolas");
  const row = page.locator('[data-testid^="due-"]').filter({ hasText: name });
  await expect(row).toHaveCount(1);
  page.once("dialog", (d) => void d.accept());
  // "Itt már nem használjuk" sits in the row menu (⋯)
  await row.getByTestId("due-menu").click();
  await row.getByTestId("due-not-in-use").click();
  await expect(page.getByTestId("notice-timed").getByRole("status")).toHaveText("Rendben: erre a párra nem jelzünk több cserét.");
  await expect(page.locator('[data-testid^="due-"]').filter({ hasText: name })).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  await gotoAfterSave(page, "/adagolas");
  const back = page.getByTestId("dosing-form");
  await back.getByLabel("Medence", { exact: true }).selectOption({ label: "Sózó" });
  await back.getByLabel("Szer", { exact: true }).selectOption({ label: name });
  await expect(back.getByTestId("dosing-not-in-use")).toContainText("Itt már nem használjuk: erre a párra nem jelzünk cserét.");
  await back.getByTestId("not-in-use-toggle").click();
  await expect(back.getByTestId("dosing-not-in-use")).toContainText("Ennél a medencénél a csere jelzése él.");
  await page.waitForLoadState("networkidle");
  await gotoAfterSave(page, "/adagolas");
  await expect(page.locator('[data-testid^="due-"]').filter({ hasText: name })).toHaveCount(1);
  await page.goto("/adagolas");

  // cleanup: inactive, so the later specs' home screen has no countdown
  await page.getByRole("button", { name: `${name}: inaktiválás` }).click();
  // wait for the save: a navigation right after the click can cancel it, and the chemical stays active for the specs after this one
  await expect(page.getByText("Inaktiválva.")).toBeVisible();
  await page.goto("/adagolas");
  await expect(page.locator('[data-testid^="due-"]').filter({ hasText: name })).toHaveCount(0);
});

// Lili 2026-12-01 "túl zsúfolt a főképernyőn" (acrobot's sample): one row per task, the most urgent first, at most three rows, the rest under
// "+N további". Four pairs of one chemical, dosed 12, 7, 5 and 4 days ago with a 7 day interval: late by 5 days, today, due in 2 days, due in 3 days.
test("the home list shows the three most urgent rows and the rest under + N további", async ({ page }, info) => {
  const name = `Soros szen ${info.project.name} ${info.retry} ${Date.now() % 100000}`;
  toDeactivate.push(name);
  await login(page, "teszt.admin");
  await page.goto("/adagolas");
  const fresh = page.getByTestId("new-chemical");
  await fresh.getByLabel("Új vegyszer neve").fill(name);
  await fresh.getByLabel("Készlet egysége").selectOption({ label: "g" });
  await fresh.getByLabel("Új vegyszer csereideje", { exact: true }).fill("7");
  await fresh.getByLabel("Új vegyszer csereidejének egysége").selectOption({ label: "nap" });
  await fresh.getByRole("button", { name: "Felvétel" }).click();
  await expect(fresh.getByRole("status")).toHaveText("Vegyszer felvéve.");

  // Budapest's calendar day, n days back, as the datetime-local field takes it
  const dayBack = (n: number) => {
    const d = new Date(Date.now() - n * 86_400_000);
    const p = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Budapest", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
    return `${p}T09:00`;
  };
  const form = page.getByTestId("dosing-form");
  // the seed's own pools, by name: the option list also holds pools other specs add (one taken into use today is not in use 12 days back)
  const pools = ["Karantén", "Kismedence", "Korallos", "Nagymedence"];
  for (const [i, back] of [12, 7, 5, 4].entries()) {
    await form.getByLabel("Medence", { exact: true }).selectOption({ label: pools[i] });
    await form.getByLabel("Szer", { exact: true }).selectOption({ label: name });
    await form.getByLabel("Mennyiség", { exact: true }).fill("120");
    await form.getByLabel("Egység", { exact: true }).selectOption({ label: "g" });
    await form.getByLabel("Időpont").fill(dayBack(back));
    await form.getByRole("button", { name: "+ Adagolás mentése" }).click();
    await expect(form.getByRole("status").first()).toHaveText("Adagolás mentve.");
  }

  await gotoAfterSave(page, "/adagolas");
  const box = page.getByTestId("notice-timed");
  const rows = box.locator('[data-testid^="due-"][data-late]');
  // three rows, the most urgent first: late by 5 days, today, then the nearest (due in 2 days); the fourth is behind the link
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0).getByTestId("due-state")).toHaveText("Késik 5 napja");
  await expect(rows.nth(0)).toContainText(pools[0]);
  await expect(rows.nth(0).getByTestId("due-checkoff")).toHaveText("Kész 120 g");
  await expect(rows.nth(1).getByTestId("due-state")).toHaveText("Ma");
  await expect(rows.nth(2).getByTestId("due-state")).toHaveText("2 nap");
  const more = box.getByTestId("due-more-rows");
  await expect(more).toHaveText("+ 1 további (1 csere) ▾");
  await more.click();
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(3).getByTestId("due-state")).toHaveText("3 nap");
  await expect(more).toHaveText("Kevesebb ▴");
  await more.click();
  await expect(rows).toHaveCount(3);

  // the row menu holds the two secondary actions, and closes on Escape
  await rows.nth(0).getByTestId("due-menu").click();
  await expect(rows.nth(0).getByRole("menuitem", { name: "Más mennyiség" })).toBeVisible();
  await expect(rows.nth(0).getByTestId("due-not-in-use")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(rows.nth(0).getByTestId("due-not-in-use")).toHaveCount(0);

  // cleanup: inactive, so the later specs' home screen has no countdown
  await page.goto("/adagolas");
  await page.getByRole("button", { name: `${name}: inaktiválás` }).click();
  await expect(page.getByText("Inaktiválva.")).toBeVisible();
});

// Lili 2026-12-02 ("a felette levő figyelmeztető ablakra is"): the home list is ONE list of what waits today: a chemical at zero stands in it as a "Fogyóban"
// row with its own "Készlet" link, beside the timed replacements and the missed measurement (the order is measured in tests/unit/todo-list.test.ts).
test("the home list is one box: a chemical at zero is a row with the Készlet link", async ({ page }, info) => {
  const name = `Aaa fogyo ${info.project.name} ${info.retry} ${Date.now() % 100000}`;
  await login(page, "teszt.admin");
  await page.goto("/adagolas");
  const fresh = page.getByTestId("new-chemical");
  await fresh.getByLabel("Új vegyszer neve").fill(name);
  await fresh.getByLabel("Készlet egysége").selectOption({ label: "g" });
  await fresh.getByRole("button", { name: "Felvétel" }).click();
  await expect(fresh.getByRole("status")).toHaveText("Vegyszer felvéve.");

  await gotoAfterSave(page, "/");
  const box = page.getByTestId("notice-timed");
  await expect(box.getByText("Mai teendők", { exact: true })).toBeVisible();
  // the cap is three rows: open the rest when there is one
  const more = box.getByTestId("due-more-rows");
  if (await more.count()) await more.click();
  const row = box.getByTestId("todo-stock").filter({ hasText: name });
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAttribute("data-out", "1");
  await expect(row).toContainText("Elfogyott");
  await expect(row.getByRole("link", { name: "Készlet" })).toHaveAttribute("href", "/adagolas");

  // cleanup: inactive, so the later specs' home list has no row of it
  await page.goto("/adagolas");
  await page.getByRole("button", { name: `${name}: inaktiválás` }).click();
  await expect(page.getByText("Inaktiválva.")).toBeVisible();
});

// Lili 2026-12-03 15:05 UTC: the replacement interval in calendar months. The rules (31 January + 1 month, the pair of columns, the bounds) are
// measured in tests/unit/dose-schedule.test.ts, tests/unit/time.test.ts and tests/integration/timed-dosing.test.ts; here it is the real pages: a
// new chemical is given a month interval, the dosing page lists it, the home countdown counts to the calendar month's due day, and the admin
// changes it to weeks (the months are cleared, not kept beside the weeks).
test("a chemical timed in months: the list, the home countdown to the calendar month, and the change to weeks", async ({ page }, info) => {
  const name = `Havi szen ${info.project.name} ${info.retry} ${Date.now() % 100000}`;
  toDeactivate.push(name);
  await login(page, "teszt.admin");
  await page.goto("/adagolas");

  // 1. a new chemical: every 1 month, the notice 31 days (so a month's countdown is on the screen from the first day)
  const fresh = page.getByTestId("new-chemical");
  await fresh.getByLabel("Új vegyszer neve").fill(name);
  await fresh.getByLabel("Készlet egysége").selectOption({ label: "g" });
  await fresh.getByLabel("Új vegyszer csereideje", { exact: true }).fill("1");
  await fresh.getByLabel("Új vegyszer csereidejének egysége").selectOption({ label: "hónap" });
  await fresh.getByLabel("Új vegyszer előre-jelzése").fill("31");
  await fresh.getByRole("button", { name: "Felvétel" }).click();
  await expect(fresh.getByRole("status")).toHaveText("Vegyszer felvéve.");
  const stockRow = page.getByTestId("stock").getByRole("row").filter({ hasText: name });
  await expect(stockRow).toContainText("1 havonta cserélendő");

  // 2. a dosing ten days back: the due day is that day plus one CALENDAR month (not 30 days)
  const budapestDay = (back: number) =>
    new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Budapest", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() - back * 86_400_000));
  const form = page.getByTestId("dosing-form");
  await form.getByLabel("Medence", { exact: true }).selectOption({ label: "Nagymedence" });
  await form.getByLabel("Szer", { exact: true }).selectOption({ label: name });
  await form.getByLabel("Mennyiség", { exact: true }).fill("9");
  await form.getByLabel("Egység", { exact: true }).selectOption({ label: "g" });
  await form.getByLabel("Időpont").fill(`${budapestDay(10)}T09:00`);
  await form.getByRole("button", { name: "+ Adagolás mentése" }).click();
  await expect(form.getByRole("status").first()).toHaveText("Adagolás mentve.");

  // 3. the home countdown: the days to the due day, by the same calendar rule
  await gotoAfterSave(page, "/adagolas");
  const item = page.locator('[data-testid^="due-"]').filter({ hasText: name });
  await expect(item).toContainText("Nagymedence");
  const left = daysBetween(budapestDay(0), addMonths(budapestDay(10), 1));
  await expect(item.getByTestId("due-state")).toHaveText(left === 1 ? "1 nap" : `${left} nap`);

  // 4. the dosing form shows the chemical's own interval as the pool's placeholder: 1, and the unit is chosen by the pool's own value
  await page.goto("/adagolas");
  const again = page.getByTestId("dosing-form");
  await again.getByLabel("Medence", { exact: true }).selectOption({ label: "Nagymedence" });
  await again.getByLabel("Szer", { exact: true }).selectOption({ label: name });
  await expect(again.getByLabel("Csereidő ennél a medencénél")).toHaveAttribute("placeholder", "1");

  // 5. the admin changes the chemical to every 2 weeks: the months are gone, the list says weeks
  await page.getByRole("button", { name: `${name}: módosítás` }).click();
  // the one open editor of the page (its id is the chemical's)
  const edit = page.locator('[data-testid^="chemical-edit-"]');
  await expect(edit.getByLabel("Csereidő egysége (szer)")).toHaveValue("month");
  await edit.getByLabel("Csereidő (szer)").fill("2");
  await edit.getByLabel("Csereidő egysége (szer)").selectOption({ label: "hét" });
  await edit.getByRole("button", { name: "Mentés" }).click();
  // the editor closes on a saved change
  await expect(edit).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  await gotoAfterSave(page, "/adagolas");
  await expect(page.getByTestId("stock").getByRole("row").filter({ hasText: name })).toContainText("2 hetente cserélendő");
  await expect(page.getByTestId("stock").getByRole("row").filter({ hasText: name })).not.toContainText("havonta");

  // cleanup: inactive, so the later specs' home screen has no countdown
  await page.getByRole("button", { name: `${name}: inaktiválás` }).click();
  await expect(page.getByText("Inaktiválva.")).toBeVisible();
});
