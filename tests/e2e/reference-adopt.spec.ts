// The settings page's re-link of the corrected pool references (acrobot 64836, 2026-12-02): a pool's own reference saved as a change and then
// corrected is listed on the Vízmérések card, and its button re-links the pool's earlier measurements, shows the result under the table, and the
// row leaves the list. HOW MANY measurements move is not fixed here: other specs of the run measure magnesium in these pools (CI #290: Kismedence
// had one, Ragadozós none), so the count is a number, and the moved measurements are measured in tests/integration/pool-range-retro.test.ts.
import { expect, test, type Page } from "@playwright/test";
import { openMeasurement } from "../support/settings-folds";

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

test("a pool's own reference saved as a change and corrected is offered for re-link, and the button does it", async ({ page }, info) => {
  // a pool and a magnesium range of its own per project: the two projects share one database
  const pool = info.project.name === "tablet" ? "Ragadozós" : "Kismedence";
  await login(page, "teszt.admin");
  await page.getByRole("link", { name: "Beállítások", exact: true }).click();
  const editor = await openMeasurement(page, "Mg (ppm)");
  const row = editor.getByTestId(`ref-${pool}-Mg`);

  // Lili's way: the first save of a pool with no own range is a change (from now on) ...
  await row.getByLabel(`${pool} Mg minimum`).fill("1250");
  await row.getByLabel(`${pool} Mg maximum`).fill("1290");
  await row.getByRole("button", { name: "Mentés" }).click();
  await expect(row.getByRole("status")).toHaveText("Mentve.");
  await page.waitForLoadState("networkidle");

  // ... and the second a correction of that new row ("Helyesbítés")
  const again = (await openMeasurement(page, "Mg (ppm)")).getByTestId(`ref-${pool}-Mg`);
  await again.getByLabel("A módosítás fajtája").selectOption("correction");
  await again.getByLabel(`${pool} Mg maximum`).fill("1291");
  const reason = again.getByLabel(`${pool} Mg indoklás`);
  if ((await reason.count()) > 0) await reason.fill("elírás");
  await again.getByRole("button", { name: "Mentés" }).click();
  await expect(again.getByRole("status")).toHaveText("Mentve.");
  await page.waitForLoadState("networkidle");

  // the card lists it, with what would move; the button asks first, does it, and the result stays under the table
  await openMeasurement(page, "Mg (ppm)");
  const adopt = page.getByTestId("reference-adopt");
  const listed = adopt.getByTestId(`reference-adopt-${pool}-Mg`);
  await expect(listed).toBeVisible();
  await expect(listed).toContainText("1250 – 1291 ppm");
  const count = Number(/(\d+) mérés/.exec((await listed.innerText()).replace(/\s+/g, " "))?.[1]);
  expect(Number.isInteger(count)).toBe(true);
  page.once("dialog", (d) => void d.accept());
  await listed.getByRole("button", { name: `${pool} Mg átsorolása` }).click();
  await expect(adopt.getByTestId("reference-adopt-result").first()).toContainText(`${pool} Mg: ${count} mérés átkötve.`);
  await page.waitForLoadState("networkidle");
  await expect(adopt.getByTestId(`reference-adopt-${pool}-Mg`)).toHaveCount(0);
  // a second look at the page: still not offered
  await page.reload();
  await openMeasurement(page, "Mg (ppm)");
  await expect(page.getByTestId("reference-adopt").getByTestId(`reference-adopt-${pool}-Mg`)).toHaveCount(0);
});
