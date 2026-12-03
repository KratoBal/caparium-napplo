// "+ Alkalmi medence" under the daily and the weekly table (Lili 2026-11-28, card 15aea8e8, task t-20261130-caparium-alkalmi-meres). A
// pool with no water measurement is picked under the table, gets a marked row with the table's columns, takes a value with the Mentés
// button and is still there after a reload; a picked row can be taken back before a save. Each layout its own table and pool, so the
// two runs do not meet: the tablet the small tanks' daily table with "Kis sózó", the desktop the weekly table with "Sózó". The rules
// themselves (the day only, no membership, the Excel mark, out of the ZIMS) are measured in tests/integration/adhoc-pool.test.ts.
import { expect, test, type Page } from "@playwright/test";
import { gotoAfterSave } from "../support/goto-after-save";

const PASSWORD = process.env.SEED_TEST_PASSWORD ?? "";

async function login(page: Page, loginId: string) {
  await page.goto("/belepes");
  await page.getByLabel("Felhasználónév").fill(loginId);
  await page.getByLabel("Jelszó").fill(PASSWORD);
  await page.getByRole("button", { name: "Bejelentkezés" }).click();
  await expect(page.getByRole("heading", { name: "Jó munkát!" })).toBeVisible();
}

// the markup shows before React has taken the page over (card 51426546): wait for the marker before a click. After a save the goto is
// retried until it lands (the save's refresh is a navigation of its own; tests/support/goto-after-save.ts)
async function gotoReady(page: Page, url: string) {
  await gotoAfterSave(page, url);
  await expect(page.locator("html[data-hydrated]")).toHaveCount(1);
}

test.beforeAll(() => {
  if (!PASSWORD) throw new Error("SEED_TEST_PASSWORD must be set for the e2e run");
});

test("an ad-hoc pool gets a marked row for the day, takes a value and stays after a reload", async ({ page }, info) => {
  const { url, preferred, param, value } =
    info.project.name === "desktop"
      ? { url: "/heti?csoport=HETI", preferred: "Sózó", param: "KH", value: "8,4" }
      : { url: "/vizmeres?csoport=NAPI_KIS", preferred: "Kis sózó", param: "Sűrűség", value: "35" };
  await login(page, "teszt.akvarista1");
  await gotoReady(page, url);
  // THE POOL STILL ON OFFER (#296's CI): a retry finds the first attempt's pool saved for the day, its row there and no longer offered,
  // so it takes the next one the picker offers instead of failing on the leftover (the weekly table offers two: enough for the CI's one retry)
  await expect(page.getByTestId("adhoc-open"), "a pool still on offer today: each attempt uses one").toBeVisible({ timeout: 5_000 });
  await page.getByTestId("adhoc-open").click();
  const offered = (await page.getByTestId("adhoc-pick").locator('option:not([value=""])').allTextContents()).map((t) => t.trim());
  const pool = offered.includes(preferred) ? preferred : offered[0]!;
  expect(pool, "a pool to pick").toBeTruthy();
  await page.getByTestId("adhoc-add").getByRole("button", { name: "Mégse" }).click();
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
  // it was the last pool on offer (a retry took the next one): the picker is gone as a whole, which is the same "no longer offered"
  if (offered.length === 1) {
    await expect(page.getByTestId("adhoc-add")).toHaveCount(0);
    return;
  }
  await page.getByTestId("adhoc-open").click();
  await expect(page.getByTestId("adhoc-pick").getByRole("option", { name: pool, exact: true })).toHaveCount(0);
});
