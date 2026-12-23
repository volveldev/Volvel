/**
 * The errors of parts of the console that did not load. A part is a file whose name changes with
 * each version, so a tab that was opened before an upgrade asks for one that is not there any more.
 * Asking again does not help: the browser and React both keep the failure. Only a reload does.
 */
const errors = new WeakSet<object>();

// The build wraps each import that is made later, and says here that one failed.
if (typeof addEventListener === "function") {
  addEventListener("vite:preloadError", (event) => {
    const { payload } = event as Event & { payload?: unknown };
    if (payload instanceof Error) errors.add(payload);
  });
}

export const isNotLoaded = (error: Error): boolean => errors.has(error);

/**
 * Whether the server now has another version of the console than this tab: its page names another
 * first script. False too when the server cannot be asked, as with no connection.
 */
export async function wasUpdated(): Promise<boolean> {
  const mine = document.querySelector('script[type="module"][src]')?.getAttribute("src");
  if (!mine) return false;
  try {
    const response = await fetch("/", { cache: "no-store", credentials: "same-origin" });
    return response.ok && !(await response.text()).includes(`src="${mine}"`);
  } catch {
    return false;
  }
}
