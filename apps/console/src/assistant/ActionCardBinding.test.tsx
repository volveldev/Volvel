// @vitest-environment happy-dom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { show } from "../testing.tsx";
import { ActionCard, Made } from "./ActionCard.tsx";
import type { Action } from "./chat.ts";

/**
 * A card that binds a data source or connection has a secure field (#379): what the person types
 * there goes with Do it, and the card keeps nothing of it.
 */

afterEach(cleanup);

const action = (binding: Record<string, unknown>): Action => ({
  id: "a1",
  messageId: "m1",
  tool: "set_up_binding",
  summary: "Bind the data source `erp` in `dev` to `db.example:5432/erp` as `reader`.",
  status: "pending",
  diff: { binding },
  inputs: [{ name: "kind", value: "data_source" }],
  workspace: { id: "w1", slug: "dev", name: "Dev", type: "dev" },
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
});
const source = {
  kind: "data_source",
  path: "erp",
  connector: "postgres",
  stored: false,
  keepsStored: false,
};

describe("the binding card", () => {
  test("types the password in a password field, and sends it with Do it only", () => {
    const onDecide = vi.fn();
    show(<ActionCard tenantId="t1" action={action(source)} onDecide={onDecide} />);
    const field = screen.getByLabelText("Password") as HTMLInputElement;
    expect(field.type).toBe("password");
    expect(screen.getByText(/never to the assistant/)).toBeTruthy();
    // The path is the row; the inputs are not listed.
    expect(screen.getByTitle("erp").textContent).toBe("erp");
    expect(screen.queryByText("data_source")).toBeNull();
    fireEvent.change(field, { target: { value: "s3cret-typed-here" } });
    // Enter in the field presses nothing (POLISH-010).
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onDecide).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Do it" }));
    expect(onDecide).toHaveBeenCalledWith("do", "s3cret-typed-here");
    // Forgotten once pressed.
    expect(field.value).toBe("");
  });

  test("Don't sends no password", () => {
    const onDecide = vi.fn();
    show(<ActionCard tenantId="t1" action={action(source)} onDecide={onDecide} />);
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "typed" } });
    fireEvent.click(screen.getByRole("button", { name: "Don't" }));
    expect(onDecide).toHaveBeenCalledWith("decline");
  });

  test("a stored password that still holds is kept unless replaced", () => {
    show(
      <ActionCard
        tenantId="t1"
        action={action({ ...source, stored: true, keepsStored: true })}
        onDecide={vi.fn()}
      />,
    );
    expect(screen.getByText("Stored")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Replace the password" })).toBeTruthy();
  });

  test("a SQL Server's secret is named by how it signs in, as on Data sources (#598)", () => {
    const sqlserver = { ...source, connector: "sqlserver" };
    const { unmount } = show(
      <ActionCard
        tenantId="t1"
        action={action({ ...sqlserver, signIn: "entra-secret" })}
        onDecide={vi.fn()}
      />,
    );
    expect((screen.getByLabelText("Client secret") as HTMLInputElement).type).toBe("password");
    unmount();
    // A certificate is a file, its line breaks kept.
    const second = show(
      <ActionCard
        tenantId="t1"
        action={action({ ...sqlserver, signIn: "entra-certificate" })}
        onDecide={vi.fn()}
      />,
    );
    expect((screen.getByLabelText("Certificate") as HTMLInputElement).type).toBe("file");
    second.unmount();
    // The worker's Azure identity keeps no secret: there is no field.
    show(
      <ActionCard
        tenantId="t1"
        action={action({ ...sqlserver, signIn: "azure-identity" })}
        onDecide={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(document.querySelector("[data-binding-secret]")).toBeNull();
  });

  test("a connection's field is named as on the Connections screen", () => {
    show(
      <ActionCard
        tenantId="t1"
        action={action({ ...source, kind: "connection", path: "suppliers", connector: "http" })}
        onDecide={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Token or key")).toBeTruthy();
  });

  test("once done, it says what the check found and links to the data source", () => {
    show(
      <Made
        tenantId="t1"
        action={{ ...action(source), status: "done" }}
        result={{
          content: { kind: "data_source", path: "erp", bound: true, check: "failed: no route" },
          isError: false,
        }}
      />,
    );
    expect(screen.getByText(/Bound, but the check failed: no route/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /Open the data source/ }).getAttribute("href")).toBe(
      "/t/t1/workspaces/w1/sources/erp",
    );
  });

  test("bound for a pool with no worker online, it says not checked, and leads to the workers (#600)", () => {
    const words =
      'No worker of the "clinic" pool is online to read "erp" (none has ever connected). Start one, then try again.';
    show(
      <Made
        tenantId="t1"
        action={{ ...action(source), status: "done" }}
        result={{
          content: {
            kind: "data_source",
            path: "erp",
            bound: true,
            check: `not checked: ${words}`,
          },
          isError: false,
        }}
      />,
    );
    expect(screen.getByText(`Bound, and not checked: ${words}`)).toBeTruthy();
    expect(screen.getByRole("link", { name: "See the workers" }).getAttribute("href")).toBe(
      "/t/t1/workers",
    );
  });
});
