// @vitest-environment happy-dom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { answer, show } from "../testing.tsx";
import { DraftClash } from "./DraftClash.tsx";

const root = "/tenants/t1/workspaces/w1";
const at = { root, path: "orders/handle" };

/** What the server holds: the draft, its history (newest first) and what is deployed. */
function server(held: {
  draft?: object;
  history?: { reason: string; keptAt: string }[];
  deployed?: { updatedAt: string };
}) {
  vi.stubGlobal("fetch", async (address: string) => {
    const path = new URL(address, "http://console.test").pathname.replace(`/api/v1${root}/`, "");
    if (path === "drafts")
      return Response.json({
        items: held.draft ? [{ path: "orders/handle", change: "change" }] : [],
      });
    if (path === "drafts/orders/handle" && held.draft) return Response.json(held.draft);
    if (path === "draft-history/orders/handle") return Response.json({ items: held.history ?? [] });
    if (path === "resources/orders/handle" && held.deployed) return Response.json(held.deployed);
    return Response.json({ status: 404, code: "not_found", detail: "Not found." }, { status: 404 });
  });
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const early = "2026-12-01T10:00:00.000Z";
const late = "2026-12-02T10:00:00.000Z";

test("a draft that someone saved is said, with their version to load", async () => {
  server({ draft: { revision: 5 } });
  show(<DraftClash what="flow" at={at} onTake={() => {}} />);
  await screen.findByText(/^Someone else saved this flow after you opened it/);
  expect(screen.getByRole("button", { name: "Load their version" })).toBeTruthy();
});

test.each([
  ["with no history", []],
  ["and a draft deleted before that", [{ reason: "set_aside", keptAt: early }]],
])("a draft that someone deployed is said, %s", async (_name, history) => {
  server({ history, deployed: { updatedAt: late } });
  const take = vi.fn();
  show(<DraftClash what="flow" at={at} onTake={take} />);
  await screen.findByText(/^Someone else deployed this flow after you opened it/);
  expect(screen.queryByText(/Someone else saved/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Load what is deployed" }));
  expect(await answer("Load it")).toContain("is replaced by what is deployed");
  await vi.waitFor(() => expect(take).toHaveBeenCalled());
});

test("a draft that someone deleted is said, with what is deployed to load", async () => {
  server({ history: [{ reason: "set_aside", keptAt: late }], deployed: { updatedAt: early } });
  show(<DraftClash what="flow" at={at} onTake={() => {}} />);
  await screen.findByText(/^Someone else deleted the draft of this flow after you opened it/);
  expect(screen.getByRole("button", { name: "Load what is deployed" })).toBeTruthy();
});

test("a draft never deployed that someone deleted has nothing to load, and can be copied", async () => {
  server({ history: [{ reason: "set_aside", keptAt: late }] });
  show(<DraftClash what="flow" at={at} mine={() => "mine"} onTake={() => {}} />);
  await screen.findByText(/^Someone else deleted the draft of this flow/);
  expect(screen.queryByRole("button", { name: /^Load/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Copy what I wrote" })).toBeTruthy();
});

test("a draft that went another way, such as to another path, is not called deleted or deployed", async () => {
  server({ history: [{ reason: "replaced", keptAt: late }], deployed: { updatedAt: early } });
  show(<DraftClash what="flow" at={at} onTake={() => {}} />);
  await screen.findByText(/Someone else deployed, moved or deleted it after you opened it/);
});

test("someone who may not read what is deployed is told that the draft is gone, and can load the page", async () => {
  vi.stubGlobal("fetch", async (address: string) =>
    address.includes("/resources/")
      ? Response.json({ status: 403, code: "forbidden", detail: "No." }, { status: 403 })
      : address.includes("/draft-history/")
        ? Response.json({ items: [] })
        : Response.json({ status: 404, code: "not_found", detail: "No." }, { status: 404 }),
  );
  show(<DraftClash what="page" at={at} onTake={() => {}} />);
  await screen.findByText(/Someone else deployed, moved or deleted it after you opened it/);
  expect(screen.getByRole("button", { name: "Load what is deployed" })).toBeTruthy();
});

test("a slow answer is not waited for: the notice comes, and says more when it is known", async () => {
  let go: () => void = () => {};
  const answered = new Promise<void>((done) => {
    go = done;
  });
  vi.stubGlobal("fetch", async (address: string) => {
    await answered;
    return Response.json(
      address.includes("/drafts?")
        ? { items: [{ path: "orders/handle", change: "change" }] }
        : { revision: 5 },
    );
  });
  show(<DraftClash what="flow" at={at} onTake={() => {}} />);
  await screen.findByText(/^Someone else saved, deployed or deleted the draft/, undefined, {
    timeout: 3000,
  });
  expect(screen.getByRole("button", { name: "Load their version" })).toBeTruthy();
  go();
  await screen.findByText(/^Someone else saved this flow after you opened it/);
});
