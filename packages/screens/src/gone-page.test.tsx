// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Page } from "@volvel/manifest";
import { ToastProvider } from "@volvel/ui";
import { afterEach, expect, test } from "vitest";
import { AppView } from "./AppView.tsx";
import { useAddress } from "./navigation.tsx";
import { type PageDataClient, viewRegistry } from "./types.ts";

afterEach(() => {
  cleanup();
  history.replaceState(null, "", "/");
});

const pages: Page[] = [
  { id: "today", title: "Today", widgets: [] },
  { id: "stock", title: "Stock", widgets: [] },
];
const registry = viewRegistry();
const client = { read: async () => ({ inputs: {} }) } as unknown as PageDataClient;

function App() {
  const nav = useAddress("/apps/acme/main/shop/");
  return (
    <ToastProvider>
      <AppView
        nav={nav}
        pages={pages}
        user={undefined}
        registry={registry}
        clientFor={() => client}
        appKey="shop"
      />
    </ToastProvider>
  );
}
const open = (rest: string) => {
  history.replaceState(null, "", `/apps/acme/main/shop/${rest}`);
  render(<App />);
};
const gone = () => screen.queryByText(/The page that this link opens is not in the app any more/);

test("a link to a page that was removed opens the first page and says so, until another page is opened", () => {
  open("orders");
  expect(screen.getByRole("tab", { name: "Today" }).getAttribute("aria-selected")).toBe("true");
  expect(gone()?.textContent).toContain("This is the first page of the app.");
  fireEvent.click(screen.getByRole("tab", { name: "Stock" }));
  expect(gone()).toBeNull();
});

test("a link to a side sheet that was removed opens its page and says so", () => {
  open("stock?sheet=order&record=a");
  expect(screen.getByRole("tab", { name: "Stock" }).getAttribute("aria-selected")).toBe("true");
  expect(gone()?.textContent).not.toContain("first page");
  expect(gone()).not.toBeNull();
});

test("an address that names a page of the app, or none, says nothing", () => {
  open("stock");
  expect(gone()).toBeNull();
  cleanup();
  open("");
  expect(gone()).toBeNull();
});
