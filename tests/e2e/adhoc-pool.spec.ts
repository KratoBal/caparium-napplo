// "+ Alkalmi medence" under the daily and the weekly table (Lili 2026-11-28, card 15aea8e8, task t-20261130-caparium-alkalmi-meres). A
// pool with no water measurement is picked under the table, gets a marked row with the table's columns, takes a value with the Mentés
// button and is still there after a reload; a picked row can be taken back before a save. Each layout its own table and pool, so the
// two runs do not meet: the tablet the small tanks' daily table with "Kis sózó", the desktop the weekly table with "Sózó". The rules
// themselves (the day only, no membership, the Excel mark, out of the ZIMS) are measured in tests/integration/adhoc-pool.test.ts.
import { expect, test, type Page } from "@playwright/test";

const PASSWORD = process.env.SEED_TEST_PASSWORD ?? "";

async function login(page: Page, loginId: string) {
  await page.goto("/belepes");
  await page.getByLabel("Felhasználónév").fill(loginId);
  await page.getByLabel("Jelszó").fill(PASSWORD);
  await page.getByRole("button", { name: "Bejelentkezés" }).click();
  await expect(page.getByRole("heading", { name: "Jó munkát!" })).toBeVisible();
}

// the markup shows before React has taken the page over (card 51426546): wait for the marker before a click
async function gotoReady(page: Page, url: string) {
  await page.goto(url);
  await expect(page.locator("html[data-hydrated]")).toHaveCount(1);
}

test.beforeAll(() => {
  if (!PASSWORD) throw new Error("SEED_TEST_PASSWORD must be set for the e2e run");
});

test("an ad-hoc pool gets a marked row for the day, takes a value and stays after a reload", async ({ page }, info) => {
  const { url, pool, param, value } =
    info.project.name === "desktop"
      ? { url: "/heti?csoport=HETI", pool: "Sózó", param: "KH", value: "8,4" }
      : { url: "/vizmeres?csoport=NAPI_KIS", pool: "Kis sózó", param: "Sűrűség", value: "35" };
  await login(page, "teszt.akvarista1");
  await gotoReady(page, url);
  await expect(page.getByTestId(`row-${pool}`)).toHaveCount(0);

  // picked and taken back: the row goes, nothing was saved
  await page.getByTestId("adhoc-open").click();
  await page.getByTestId("adhoc-pick").selectOption({ label: pool });
  await expect(page.getByTestId(`adhoc-${pool}`)).toHaveText("(alkalmi)");
  await page.getByTestId(`adhoc-drop-${pool}`).click();
  await expect(page.getByTestId(`row-${pool}`)).toHaveCount(0);

  // picked again: its row is the active one, the value goes with Mentés
  await page.getByTestId("adhoc-open").click();
  await page.getByTestId("adhoc-pick").selectOption({ label: pool });
  await page.getByTestId(`cell-${pool}-${param}`).fill(value);
  await page.getByTestId("save-all").click();
  await expect(page.getByTestId("banner")).toHaveText("Minden érték mentve.");
  await expect(page.getByTestId(`adhoc-drop-${pool}`)).toHaveCount(0);

  // after a reload the row is the server's: marked, with the value, and the pool is no longer offered
  await gotoReady(page, url);
  const row = page.getByTestId(`row-${pool}`);
  await expect(row.getByTestId(`adhoc-${pool}`)).toHaveText("(alkalmi)");
  await expect(row.getByTestId(`value-${pool}-${param}`)).toContainText(value);
  await page.getByTestId("adhoc-open").click();
  await expect(page.getByTestId("adhoc-pick").getByRole("option", { name: pool, exact: true })).toHaveCount(0);
});
