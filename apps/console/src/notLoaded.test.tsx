// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { lazy, Suspense, useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ErrorBoundary } from "./kit/ErrorBoundary.tsx";
import { useNavigationGuard } from "./router.tsx";
import { show } from "./testing.tsx";

// A tab that was opened before an upgrade asks for a script that is not there any more.
const failure = new TypeError(
  "Failed to fetch dynamically imported module: http://localhost/assets/NewModel-BS4WKk1x.js",
);
const reload = vi.fn();
let page = "";
beforeEach(() => {
  const script = document.createElement("script");
  script.type = "module";
  script.setAttribute("src", "/assets/index-old11111.js");
  // Only its address is read: nothing here loads it.
  vi.spyOn(document, "querySelector").mockImplementation((selector: string) =>
    selector.startsWith("script")
      ? script
      : Document.prototype.querySelector.call(document, selector),
  );
  page = '<script type="module" crossorigin src="/assets/index-new22222.js"></script>';
  vi.stubGlobal("fetch", async () => new Response(page, { status: 200 }));
  vi.spyOn(location, "reload").mockImplementation(reload);
  vi.spyOn(console, "error").mockImplementation(() => {});
  // The build says so as an import fails, before the error reaches a screen.
  dispatchEvent(Object.assign(new Event("vite:preloadError"), { payload: failure }));
});
afterEach(() => {
  cleanup();
  reload.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function Missing(): never {
  throw failure;
}

test("a screen that an upgrade replaced says that Volvel was updated, with Reload and no Try again", async () => {
  show(
    <ErrorBoundary what="This page">
      <Missing />
    </ErrorBoundary>,
  );
  expect(await screen.findByText("Volvel was updated.")).toBeTruthy();
  expect(screen.queryByText(/dynamically imported/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Reload" }));
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
});

test("the same version, or no connection: it does not say that Volvel was updated", async () => {
  page = '<script type="module" crossorigin src="/assets/index-old11111.js"></script>';
  show(
    <ErrorBoundary what="This page">
      <Missing />
    </ErrorBoundary>,
  );
  expect(await screen.findByText("Make sure that you are connected, then reload.")).toBeTruthy();
  expect(screen.getByText("This page could not be loaded.")).toBeTruthy();
  expect(screen.queryByText("Volvel was updated.")).toBeNull();
});

test("a part that does not load leaves the screen around it and what was typed, and Reload asks first", async () => {
  const Part = lazy(() => Promise.reject(failure));
  function Screen() {
    const [title, setTitle] = useState("");
    const [open, setOpen] = useState(false);
    useNavigationGuard(title !== "", "The title is not saved.");
    return (
      <>
        <input
          aria-label="Title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
        <button type="button" onClick={() => setOpen(true)}>
          Open the part
        </button>
        {open ? (
          <ErrorBoundary what="The part" compact>
            <Suspense fallback="Loading">
              <Part />
            </Suspense>
          </ErrorBoundary>
        ) : null}
      </>
    );
  }
  show(
    <ErrorBoundary what="This page">
      <Screen />
    </ErrorBoundary>,
  );
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Typed by hand" } });
  fireEvent.click(screen.getByRole("button", { name: "Open the part" }));
  expect(await screen.findByText("Volvel was updated.")).toBeTruthy();
  expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Typed by hand");

  fireEvent.click(screen.getByRole("button", { name: "Reload" }));
  expect((await screen.findByRole("dialog")).textContent).toContain("The title is not saved.");
  expect(reload).not.toHaveBeenCalled();
});
