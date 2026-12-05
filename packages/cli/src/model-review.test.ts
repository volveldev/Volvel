import { expect, test } from "vitest";
import { modelReviewLines } from "./cli.js";

/** `deploy --preview` says what the console's release screen says about each model (#407). */
test("each model's table, warnings, what to check and readers are printed under the deploy's lines", () => {
  expect(
    modelReviewLines([
      {
        path: "sales/daily",
        change: "updated",
        changed: ["SQL", "merge key"],
        fromScratch: false,
        why: "It carries on: the 2 rows it holds are kept, and its next run merges into them on `region`.",
        table: [
          "Column `top` is added. The 2 rows already there have no value in it until a run merges into them.",
        ],
        warnings: ["Everyone with `data:read` sees every row of `sales/daily`."],
        notes: ["`sales/daily`: its row rules differ from those of `orders`."],
        readers: [
          { kind: "model", path: "sales/weekly", how: "reads it in its SELECT" },
          { kind: "interface", path: "back-office", how: "shows it" },
        ],
      },
      {
        path: "sales/top",
        from: "sales/best",
        change: "renamed",
        changed: [],
        fromScratch: true,
        why: "A replace model writes every row again at its next run.",
        table: [],
        warnings: [],
        readers: [],
      },
    ]),
  ).toEqual([
    "  Model sales/daily (changed: SQL, merge key)",
    "    It carries on: the 2 rows it holds are kept, and its next run merges into them on `region`.",
    "    Column `top` is added. The 2 rows already there have no value in it until a run merges into them.",
    "    Warning: Everyone with `data:read` sees every row of `sales/daily`.",
    "    Check: `sales/daily`: its row rules differ from those of `orders`.",
    "    Read by model sales/weekly, app back-office.",
    "  Model sales/top (renamed from sales/best)",
    "    Rebuilt from scratch. A replace model writes every row again at its next run.",
    "    Nothing reads it.",
  ]);
});
