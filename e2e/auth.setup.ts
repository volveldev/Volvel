import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { authFile, PEOPLE, type Who } from "./as.ts";
import { signInToPortal, signInWithPassword } from "./sign-in.ts";
import { test } from "./test.ts";

/**
 * The `setup` project: signs in each person the specs use, once, and saves their session to
 * `e2e/.auth/<who>.json` (not in git). Fernhill's people are signed in only when the instance
 * has Fernhill: a CI group with no Fernhill spec does not seed it, and says so (E2E_FERNHILL=0).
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
    }
    await context.storageState({ path: authFile(who, "fernhill") });
    await context.close();
  });
}
