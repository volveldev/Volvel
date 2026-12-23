// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { SignIn } from "./screens/SignIn.tsx";
import { show } from "./testing.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const PROVIDER = { id: "p1", name: "Acme", url: "/api/v1/sso/p1/start" };

/** The sign-in screen after Continue, for an address that signs in these ways. */
async function continueWith(ways: { providers: (typeof PROVIDER)[]; password: boolean }) {
  vi.stubGlobal("fetch", async (url: string) =>
    url.includes("/sso/providers")
      ? new Response(JSON.stringify(ways))
      : new Response("{}", { status: 404 }),
  );
  show(<SignIn onSignedIn={() => {}} />);
  const email = await screen.findByLabelText("Email");
  email.focus();
  fireEvent.input(email, { target: { value: "ann@acme.example" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByRole("button", { name: "Change" });
}
const focused = (element: () => HTMLElement) =>
  waitFor(() => expect(document.activeElement).toBe(element()));

test("Continue puts the focus on the password, and Change puts it back on the email", async () => {
  await continueWith({ providers: [], password: true });
  await focused(() => screen.getByLabelText("Password"));
  fireEvent.click(screen.getByRole("button", { name: "Change" }));
  await focused(() => screen.getByLabelText("Email"));
});

test("Continue puts the focus on the organization's sign-in where there is one", async () => {
  await continueWith({ providers: [PROVIDER], password: false });
  await focused(() => screen.getByRole("link", { name: "Sign in with Acme" }));
});
