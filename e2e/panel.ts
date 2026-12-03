import type { Page } from "@playwright/test";

/**
 * The tab keeps the Help and Assistant panel for each tenant, and a page load puts it back (#386).
 * A spec that visits screens one after another in the same tab, each to be measured or pictured as
 * its address opens it, forgets the panel the last one opened (`?assistant=`, `?help=`) first.
 */
export async function forgetPanel(page: Page) {
  await page
    .evaluate(() => {
      for (const name of Object.keys(sessionStorage)) {
        if (name.startsWith("vx.slot:")) sessionStorage.removeItem(name);
      }
    })
    .catch(() => {
      // A page not yet on the console (about:blank) has nothing kept.
    });
}
