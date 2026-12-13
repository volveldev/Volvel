import { describe, expect, test } from "vitest";
import { folderMoveOf, groupFolderMoves } from "./folderMoves.ts";

describe("folder moves", () => {
  test("a rename is a folder's move when the paths end alike", () => {
    expect(folderMoveOf("inventory/quote", "stock/quote")).toEqual({
      from: "inventory",
      to: "stock",
    });
    expect(folderMoveOf("inventory/sub/quote", "stock/sub/quote")).toEqual({
      from: "inventory",
      to: "stock",
    });
    expect(folderMoveOf("a/b/c", "x/c")).toEqual({ from: "a/b", to: "x" });
    expect(folderMoveOf("inventory/quote", "inventory/price")).toBeUndefined();
    expect(folderMoveOf("quote", "price")).toBeUndefined();
  });

  test("two renames or more from one folder are one move; one rename stays a rename", () => {
    const rows = [
      { path: "stock/quote", from: "inventory/quote" },
      { path: "pets", from: undefined },
      { path: "stock/check", from: "inventory/check" },
      { path: "lab/new", from: "lab/old" },
      { path: "reports/a", from: "old/a" },
    ];
    const { moves, rest } = groupFolderMoves(rows, (row) =>
      row.from ? { from: row.from, to: row.path } : undefined,
    );
    expect(moves).toEqual([{ from: "inventory", to: "stock", rows: [rows[0], rows[2]] }]);
    expect(rest).toEqual([rows[1], rows[3], rows[4]]);
  });
});
