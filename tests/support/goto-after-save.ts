import { expect, type Page } from "@playwright/test";

/**
 * A GOTO RIGHT AFTER A SAVE. A save's `router.refresh()` runs after its response and is itself a navigation of the open page; a goto
 * sent while it is on the way is cut off with "interrupted by another navigation to <the same address>". Waiting for network quiet
 * is not enough on a loaded runner, because the refresh can start after the quiet already held. Measured three times: daily-flow
 * (card 7fdbf78f, #235), timed-dosing (#289) and adhoc-pool (tablet WebKit, #296). The goto is retried until it lands; a goto that
 * fails for another reason still fails, after the timeout.
 */
export async function gotoAfterSave(page: Page, url: string): Promise<void> {
  await expect(async () => {
    await page.goto(url);
  }).toPass({ timeout: 15_000 });
}
