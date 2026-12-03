// Lili 2026-12-03 (card a824641c, acrobot 65898): a chemical added today whose opening stock is dated 2026-11-01 counts its dosing of
// 2026-11-03; a dosing dated before the start asks once more ("Dátum javítása" / "Így mentem") and, saved, leaves the stock as it was.
// The column says "Aktuális készlet", and the name has the opening stock under it. The server rule is measured in
// tests/integration/stock-start-date.test.ts; here it is the real page.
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

test.beforeAll(() => {
  if (!PASSWORD) throw new Error("SEED_TEST_PASSWORD must be set for the e2e run");
});

test("an opening stock dated back counts the dosings after its day; one before it is asked about and leaves the stock", async ({ page }, info) => {
  const name = `Kezdo szer ${info.project.name} ${info.retry} ${Date.now() % 100000}`;
  await login(page, "teszt.admin");
  await page.goto("/adagolas");
  const fresh = page.getByTestId("new-chemical");
  await fresh.getByLabel("Új vegyszer neve").fill(name);
  await fresh.getByLabel("Készlet egysége").selectOption({ label: "l" });
  await fresh.getByRole("button", { name: "Felvétel" }).click();
  await expect(fresh.getByRole("status")).toHaveText("Vegyszer felvéve.");

  // the opening stock, dated 2026-11-01 (the field is there because the chemical has no stock yet)
  const move = page.getByTestId("movement-form");
  await move.getByLabel("Vegyszer (készlet)").selectOption({ label: name });
  await move.getByLabel("Készlet mennyiség").fill("10");
  await move.getByLabel("Készlet egység").selectOption({ label: "l" });
  await move.getByLabel("Kezdőkészlet dátuma").fill("2026-11-01");
  await move.getByRole("button", { name: "Rögzítés" }).click();
  await expect(move.getByRole("status")).toHaveText("Készlet rögzítve.");

  const stock = page.getByTestId("stock");
  await expect(stock.getByRole("columnheader", { name: "Aktuális készlet" })).toBeVisible();
  const row = stock.getByRole("row").filter({ hasText: name });
  await expect(row.locator('[data-testid^="start-"]')).toHaveText("kezdőkészlet 2026.11.01.: 10 l");
  await expect(row.getByRole("cell").nth(1)).toHaveText("10 l");
  // the chemical has a start now: a second intake has no date field
  await move.getByLabel("Vegyszer (készlet)").selectOption({ label: name });
  await expect(move.getByLabel("Kezdőkészlet dátuma")).toHaveCount(0);

  // Lili's dosing of 2026-11-03: after the start, no question, the stock goes down
  const form = page.getByTestId("dosing-form");
  const dose = async (stamp: string, q: string) => {
    await form.getByLabel("Időpont").fill(stamp);
    await form.getByLabel("Medence", { exact: true }).selectOption({ label: "Sózó" });
    await form.getByLabel("Szer", { exact: true }).selectOption({ label: name });
    await form.getByLabel("Mennyiség", { exact: true }).fill(q);
    await form.getByLabel("Egység", { exact: true }).selectOption({ label: "l" });
    await form.getByRole("button", { name: "+ Adagolás mentése" }).click();
  };
  await dose("2026-11-03T09:00", "2");
  await expect(form.getByRole("status").first()).toHaveText("Adagolás mentve.");
  await expect(page.getByTestId("before-start-warning")).toHaveCount(0);
  await expect(row.getByRole("cell").nth(1)).toHaveText("8 l");

  // a day before the start: the question first; "Dátum javítása" saves nothing, "Így mentem" saves, the stock stays
  await dose("2026-10-30T09:00", "3");
  const warning = page.getByTestId("before-start-warning");
  await expect(warning).toContainText("Ez a nap a készlet kezdete (2026.11.01.) előtti. A fogyás bekerül a naplóba, de a készletet nem csökkenti. Jó a dátum?");
  await warning.getByRole("button", { name: "Dátum javítása" }).click();
  await expect(warning).toHaveCount(0);
  await expect(form.getByLabel("Időpont")).toBeFocused();
  await form.getByRole("button", { name: "+ Adagolás mentése" }).click();
  await warning.getByRole("button", { name: "Így mentem" }).click();
  await expect(form.getByRole("status").first()).toHaveText("Adagolás mentve.");
  await expect(warning).toHaveCount(0);
  await expect(row.getByRole("cell").nth(1)).toHaveText("8 l");
  // in the log: the filter set to the start's week shows the row of 10-30
  await gotoAfterSave(page, `/adagolas?tol=2026-10-30&ig=2026-10-30`);
  await expect(page.getByTestId("dosing-log").getByRole("row").filter({ hasText: name })).toHaveCount(1);

  // cleanup: inactive, so the later specs' lists do not carry it
  await page.getByRole("button", { name: `${name}: inaktiválás` }).click();
  await expect(page.getByText("Inaktiválva.")).toBeVisible();
});
