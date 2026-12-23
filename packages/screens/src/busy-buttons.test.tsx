// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ActOutcome, RowsData } from "@volvel/widgets";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ActionsView } from "../../widgets-core/views/actions.tsx";
import { DetailView } from "../../widgets-core/views/detail.tsx";
import { TableView } from "../../widgets-core/views/table.tsx";

// A button that is really disabled gives up the focus, so a window that its action opens has
// nothing to give the focus back to. Each place that runs an action is held to the same.
afterEach(cleanup);

const size = { width: 900, height: 500, w: 12, h: 6, narrow: false };
const columns = [
  { name: "id", type: "uuid", label: "Id" },
  { name: "number", type: "text", label: "Number" },
];
const row = { id: "a", number: "INV-1" };
const rows = { shape: "rows", columns, rows: [row] } as RowsData;
const two = [
  { id: "one", label: "Reorder", action: {} },
  { id: "two", label: "Count stock", action: {} },
];
type Act = (where: string) => Promise<ActOutcome>;
const common = { size, emit: () => {}, building: false, can: () => true };

const PLACES: Record<string, (run: Act) => void> = {
  "the buttons of a table's heading": (run) =>
    void render(
      <TableView {...common} act={run} config={{ buttons: two } as never} data={{ rows }} />,
    ),
  "the actions of a row": (run) =>
    void render(
      <TableView {...common} act={run} config={{ rowActions: two } as never} data={{ rows }} />,
    ),
  "the actions of the rows that are selected": (run) => {
    render(
      <TableView
        {...common}
        act={run}
        config={{ rowActions: two, select: true } as never}
        data={{ rows }}
      />,
    );
    fireEvent.click(screen.getByRole("checkbox", { name: /INV-1/ }));
  },
  "the Actions widget": (run) =>
    void render(<ActionsView {...common} act={run} config={{ actions: two } as never} data={{}} />),
  "the actions of a record": (run) =>
    void render(
      <DetailView
        {...common}
        act={run}
        config={{ actions: two } as never}
        data={{ record: { shape: "record", columns, record: row } as never }}
      />,
    ),
};

describe.each(Object.entries(PLACES))("%s", (name, draw) => {
  const button = (label: string) => {
    const found = screen.getAllByRole("button", { name: label });
    // The bar of the selected rows is drawn above the rows, which have the same actions.
    return (name.includes("selected") ? found[0] : found.at(-1)) as HTMLButtonElement;
  };

  test("while its action runs, the button is busy and keeps the focus, and a second press does nothing", async () => {
    let finish: (outcome: ActOutcome) => void = () => {};
    const run = vi.fn<Act>(() => new Promise((done) => (finish = done)));
    draw(run);
    const pressed = button("Reorder");
    pressed.focus();
    // Twice before anything is drawn, as a quick double click is.
    act(() => {
      pressed.click();
      pressed.click();
    });
    expect(pressed.disabled).toBe(false);
    expect(pressed.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(pressed);
    expect(run).toHaveBeenCalledTimes(1);
    expect(button("Count stock").disabled).toBe(true);
    fireEvent.click(pressed);
    expect(run).toHaveBeenCalledTimes(1);

    await act(async () => finish({ ok: false, message: "No." }));
    expect(pressed.hasAttribute("aria-busy")).toBe(false);
    expect(button("Count stock").disabled).toBe(false);
    fireEvent.click(pressed);
    expect(run).toHaveBeenCalledTimes(2);
    await act(async () => finish({ ok: false, message: "No." }));
  });
});
