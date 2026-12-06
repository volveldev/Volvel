// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { SideSheet } from "@volvel/ui";
import { afterEach, expect, test } from "vitest";
import { PermissionTo, permissionTo } from "./kit/Can.tsx";
import { inReadingOrder, readableView, roomToFit } from "./screens/CanvasFrame.tsx";
import { pipelineCardName } from "./screens/FlowCanvasParts.tsx";

/** What the runner's walk found (#491), each in its shared piece. */

afterEach(cleanup);

test("the canvas's cards are in reading order, along the way the graph runs, a box before its cards", () => {
  const at = (id: string, x: number, y: number, parentId?: string) => ({
    id,
    position: { x, y },
    ...(parentId ? { parentId } : {}),
  });
  // Given in another order: a table at the right, a box, the models in it, an input at the left.
  const nodes = [
    at("report", 600, 0),
    at("box:sales", 280, 0),
    at("sales/weekly", 16, 160, "box:sales"),
    at("sales/daily", 16, 36, "box:sales"),
    at("orders", 0, 120),
    at("returns", 0, 20),
  ];
  expect(inReadingOrder(nodes).map((one) => one.id)).toEqual([
    "returns",
    "orders",
    "box:sales",
    "sales/daily",
    "sales/weekly",
    "report",
  ]);
  // A graph that runs down is read row by row.
  expect(
    inReadingOrder([at("b", 200, 100), at("a", 0, 100), at("start", 100, 0)], "vertical").map(
      (one) => one.id,
    ),
  ).toEqual(["start", "a", "b"]);
});

test("a card's name for a screen reader says one row and many rows", () => {
  const card = { type: "model", name: "sales/daily", rows: 1 } as never;
  expect(pipelineCardName(card, undefined)).toBe("sales/daily, model, 1 row");
  expect(pipelineCardName({ ...(card as object), rows: 1200 } as never, undefined)).toMatch(
    /1,200 rows$/,
  );
});

test("a permission is said in words, with its name after", () => {
  expect(permissionTo("model_run:write")).toBe("the permission to run models (model_run:write)");
  expect(permissionTo("trigger:write")).toBe(
    "the permission to pause and resume triggers (trigger:write)",
  );
  // A kind without its own words is said by its name for people.
  expect(permissionTo("secret:write")).toBe("the permission to change secrets (secret:write)");
  render(
    <p>
      <PermissionTo permission="resource:write" />
    </p>,
  );
  expect(screen.getByText("resource:write").tagName).toBe("CODE");
});

test("a sheet of details opens on its title, not on a select inside it", async () => {
  render(
    <SideSheet open onClose={() => {}} title="sales/daily" focusOn="title" subject="sales/daily">
      <label>
        Levels up
        <select>
          <option>1</option>
        </select>
      </label>
    </SideSheet>,
  );
  await waitFor(() => expect(document.activeElement?.textContent).toBe("sales/daily"));
});

test("a canvas's fit keeps text readable: a graph too wide opens on its first column, or as wide as the screen when it runs down (#506)", () => {
  const phone = { width: 358, height: 560 };
  // Small enough to show whole: centred, at no more than its own size.
  const small = readableView({ x: 0, y: 0, width: 200, height: 100 }, phone);
  expect(small.zoom).toBe(1);
  expect(small.x).toBeCloseTo(79);
  // Too wide at the least readable zoom: that zoom, from its left edge, where what runs first is.
  const wide = readableView({ x: 40, y: 0, width: 1600, height: 300 }, phone);
  expect(wide.zoom).toBe(0.7);
  expect(wide.x).toBeCloseTo(16 - 40 * 0.7);
  // Drawn downwards: as wide as the screen, from its top.
  const down = readableView({ x: 0, y: 0, width: 600, height: 1200 }, phone, "vertical");
  expect(down.y).toBe(16);
  expect(down.zoom).toBeCloseTo(0.74);
});

test("a fit under a half-open sheet looks into the room above it, and into the whole canvas otherwise (#549)", () => {
  const holder = document.createElement("div");
  const canvas = document.createElement("div");
  holder.appendChild(canvas);
  document.body.appendChild(holder);
  holder.getBoundingClientRect = () => new DOMRect(0, 100, 390, 600);
  canvas.getBoundingClientRect = () => new DOMRect(0, 120, 390, 580);
  // No sheet: the whole canvas.
  expect(roomToFit(canvas)?.height).toBe(580);
  // A half sheet over the holder's foot: its top is at 400, so 280 is left above it.
  holder.dataset.sheetOver = "half";
  expect(roomToFit(canvas)?.height).toBe(280);
  expect(roomToFit(canvas)?.width).toBe(390);
  // A full sheet covers it all: the fit is for when it is put away.
  holder.dataset.sheetOver = "full";
  expect(roomToFit(canvas)?.height).toBe(580);
  holder.remove();
  expect(roomToFit(undefined)).toBeUndefined();
});
