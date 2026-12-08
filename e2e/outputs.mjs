// Where each go of `run.mjs` writes its traces, pictures and error context: a folder of its own,
// beside `e2e/` (relative paths are read from playwright.config.ts's folder). Playwright empties
// its output folder when a go starts, so the two goes sharing one folder left only the second's:
// `alone`, which runs last, emptied what a failing `main` had written before CI could upload it
// (#646). Outside `e2e/`, too, because the goes can run side by side (E2E_ALONE_URL), and a go
// still listing its specs would find a folder emptied from under it.
//
// CI uploads RESULTS, every go's folder in one artifact (`scripts/browser-groups.test.mjs`
// keeps the workflow's `path:` in step with this).

/** The folder of every go, from the repository's root. */
export const RESULTS = "e2e-results";

/** Each go's E2E_OUTPUT, read from playwright.config.ts's folder (`e2e/`). */
export const OUTPUT = { main: `../${RESULTS}/main`, alone: `../${RESULTS}/alone` };
