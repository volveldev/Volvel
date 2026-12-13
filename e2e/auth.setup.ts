import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { authFile, forgetColumnWidths, PEOPLE, type Who } from "./as.ts";
import { signInToPortal, signInWithPassword } from "./sign-in.ts";
import { test } from "./test.ts";

/**
 * The `setup` project: signs in each person the specs use, once, and saves their session to
 * `e2e/.auth/<who>.json` (not in git). Fernhill's people are signed in only when the instance
 * has Fernhill: a CI group with no Fernhill spec does not seed it, and says so (E2E_FERNHILL=0).
 * A console person's kept column widths are forgotten here, so no run starts with the widths an
 * earlier run kept.
 */
const withoutFernhill = process.env.E2E_FERNHILL === "0";

for (const who of Object.keys(PEOPLE) as Who[]) {
  const one = PEOPLE[who];
  test(`sign in ${who}`, async ({ browser }) => {
    test.skip(one.fernhill && withoutFernhill, "This group does not seed Fernhill.");
    mkdirSync(dirname(authFile(who, "fernhill")), { recursive: true });
    const context = await browser.newContext();
    const page = await context.newPage();
    if (one.portal) {
      await signInToPortal(page, "fernhill", one.email, one.password);
    } else {
      await signInWithPassword(page, one.email, one.password);
      // Column widths are kept per person: each run starts from the console's own (#781).
      await forgetColumnWidths(page);
    }
    await context.storageState({ path: authFile(who, "fernhill") });
    await context.close();
  });
}
