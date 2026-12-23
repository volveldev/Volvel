// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { roughlyCounted } from "./format.ts";
import {
  DerivedNote,
  derivedLeftOut,
  derivedNote,
  historyWritten,
  ImpactPreview,
  type ImpactTable,
  impactSummary,
  MODEL_STATUSES,
  ModelStatusPill,
  modelRunState,
  modelStatusOf,
  modelStatusSentence,
  NextRead,
  partitionsCovered,
  readersCounted,
  rebuiltFromScratch,
  sourceDeletesSentence,
  WriteModeSentence,
  writableTables,
  writeModeSentence,
} from "./pipelines.tsx";
import { DraftMark, lookUp, OwnershipTag, stateStroke } from "./status.tsx";

afterEach(cleanup);

describe("a model's status", () => {
  test.each([
    ["fresh", "Fresh", "CircleCheck", "text-success"],
    ["stale", "Stale", "ClockExclamationPoint", "text-attention"],
    ["queued", "Queued", "Clock", "text-ink-muted"],
    ["running", "Running", "LoaderCircle", "text-action"],
    ["failed", "Failed", "CircleX", "text-danger"],
    ["tests_failing", "Tests failing", "ShieldX", "text-danger"],
    ["blocked", "Blocked", "OctagonMinus", "text-attention"],
    ["never_built", "Never built", "CircleDashed", "text-ink-subtle"],
    ["paused", "Paused", "CirclePause", "text-attention"],
  ])("%s reads %s, with %s, in %s", (status, word, icon, tone) => {
    const [label, Icon, toneClass] = lookUp(status);
    expect(label).toBe(word);
    expect((Icon as { displayName?: string }).displayName).toBe(icon);
    expect(toneClass).toBe(tone);
  });

  test("every status has a word, a colour and a sentence about what readers see", () => {
    for (const status of MODEL_STATUSES) {
      expect(lookUp(status)[0]).not.toBe(status);
      expect(stateStroke(status)).toMatch(/^var\(--vx-/);
      expect(modelStatusSentence(status)).toMatch(/Readers see/);
    }
  });

  test("the sentence says the table is empty when no run ever kept its rows", () => {
    expect(modelStatusSentence("failed", false)).toBe(
      "Its last run failed and changed nothing. Readers see an empty table.",
    );
    expect(modelStatusSentence("failed")).toBe(
      "Its last run failed and changed nothing. Readers see the rows of its last good run.",
    );
    expect(modelStatusSentence("never_built")).toMatch(/empty table/);
  });

  test("what happens now comes first, then what went wrong, then a pause, then the inputs", () => {
    expect(modelStatusOf({})).toBe("never_built");
    expect(modelStatusOf({ paused: true })).toBe("paused");
    // Its rows came with a copy of the workspace: it was built, though not here (#1182).
    expect(modelStatusOf({ last: null, copied: true })).toBe("fresh");
    expect(modelStatusOf({ last: null, copied: true, inputsChanged: true })).toBe("stale");
    expect(modelStatusOf({ last: { status: "succeeded" } })).toBe("fresh");
    expect(modelStatusOf({ last: { status: "succeeded" }, inputsChanged: true })).toBe("stale");
    expect(
      modelStatusOf({ last: { status: "succeeded" }, paused: true, inputsChanged: true }),
    ).toBe("paused");
    expect(modelStatusOf({ last: { status: "failed" }, paused: true })).toBe("failed");
    expect(modelStatusOf({ last: { status: "tests_failed" } })).toBe("tests_failing");
    expect(modelStatusOf({ last: { status: "blocked" } })).toBe("blocked");
    expect(modelStatusOf({ last: { status: "failed" }, current: { status: "waiting" } })).toBe(
      "queued",
    );
    expect(modelStatusOf({ last: { status: "failed" }, current: { status: "running" } })).toBe(
      "running",
    );
  });

  test("a run's own statuses are shown in the console's words", () => {
    expect(modelRunState("waiting")).toBe("queued");
    expect(modelRunState("tests_failed")).toBe("tests_failing");
    expect(modelRunState("cancelled")).toBe("canceled");
    expect(modelRunState("succeeded")).toBe("succeeded");
    expect(lookUp(String(modelRunState("blocked")))[0]).toBe("Blocked");
  });

  test("the pill says what readers see only where it is asked to", () => {
    const { container } = render(<ModelStatusPill status="stale" />);
    expect(container.textContent).toBe("Stale");
    cleanup();
    render(<ModelStatusPill status="stale" explain />);
    expect(screen.getByText(/An input changed after its last run/)).toBeTruthy();
  });
});

describe("derived tables", () => {
  test("the read-only sentence is the server's", () => {
    expect(derivedNote("sales/daily")).toBe(
      "Built by sales/daily. Change the model, not the rows.",
    );
    render(<DerivedNote builtBy="sales/daily" />);
    expect(screen.getByText("sales/daily").tagName).toBe("CODE");
  });

  test("pickers that write leave them out, and say so", () => {
    const tables = [
      { name: "orders" },
      { name: "daily", builtBy: "daily" },
      { name: "x", builtBy: null },
    ];
    expect(writableTables(tables).map((one) => one.name)).toEqual(["orders", "x"]);
    expect(derivedLeftOut(tables)).toBe(
      "1 derived table is left out: a model builds its rows, and only the model changes them.",
    );
    expect(derivedLeftOut([...tables, { name: "weekly", builtBy: "weekly" }])).toMatch(
      /^2 derived tables are left out: a model builds their rows/,
    );
    expect(derivedLeftOut([{ builtBy: null }])).toBeUndefined();
  });
});

describe("the write-mode sentence", () => {
  test("as the issue words it", () => {
    expect(writeModeSentence("replace", { last: { inserted: 1204, deleted: 1100 } })).toBe(
      "Rebuilds the whole table. Last run: 1,204 rows.",
    );
    expect(writeModeSentence("merge", { key: ["day"], last: { inserted: 32, updated: 118 } })).toBe(
      "Updates rows by day. Last run: 32 new, 118 changed.",
    );
    expect(writeModeSentence("append", { last: { inserted: 40 } })).toBe(
      "Adds rows. Last run: 40 added.",
    );
    // A history's closes are for a change and for a key no longer given (decision 0020 §8).
    expect(
      writeModeSentence("history", {
        key: ["code"],
        last: { inserted: 11, updated: 2, closed: 10, gone: 1 },
      }),
    ).toBe("Keeps every version by code. Last run: 11 opened, 11 closed.");
  });

  test("a history's run, as its page says it (decision 0020 §8)", () => {
    expect(
      historyWritten({
        given: 1_000_000,
        inserted: 11_000,
        updated: 0,
        closed: 10_000,
        gone: 1_000,
      }),
    ).toBe(
      "Opened 11,000 versions (1,000 new keys). Closed 10,000 that changed and 1,000 no longer given. 989,000 unchanged.",
    );
    expect(historyWritten({ given: 3, inserted: 0, updated: 1, closed: 0, gone: 0 })).toBe(
      "Changed 1 in place. 2 unchanged.",
    );
    expect(historyWritten({ given: 3, inserted: 0, closed: 0, gone: 0 })).toBe("3 unchanged.");
    expect(historyWritten({ inserted: 0, closed: 0, gone: 0 })).toBe("No version changed.");
  });

  test("before a first run, with a key of several columns, and with none", () => {
    expect(writeModeSentence("append", { ran: false })).toBe("Adds rows. Not run yet.");
    // Whose runs are not known: nothing is said of them (#494).
    expect(writeModeSentence("append")).toBe("Adds rows.");
    expect(writeModeSentence("merge", { key: ["day", "region"], last: null, ran: false })).toBe(
      "Updates rows by day + region. Not run yet.",
    );
    expect(writeModeSentence("replace", { last: { inserted: 1 } })).toBe(
      "Rebuilds the whole table. Last run: 1 row.",
    );
  });

  test("drawn, the key's columns are code", () => {
    const { container } = render(
      <WriteModeSentence
        mode="merge"
        keys={["day", "region"]}
        last={{ inserted: 0, updated: 3 }}
      />,
    );
    expect(container.textContent).toBe("Updates rows by day + region. Last run: 0 new, 3 changed.");
    expect([...container.querySelectorAll("code")].map((one) => one.textContent)).toEqual([
      "day",
      "region",
    ]);
  });

  test("every mode that reads only new rows says by what, and how far back (#528)", () => {
    const reads = { by: "changed_at" };
    expect(writeModeSentence("merge", { key: ["order_id"], reads })).toBe(
      "Updates rows by order_id. Reads rows newer than its newest changed_at, less 1 day.",
    );
    expect(writeModeSentence("history", { key: ["code"], reads, ran: false })).toBe(
      "Keeps every version by code. Reads rows newer than its newest changed_at, less 1 day. Not run yet.",
    );
    expect(
      writeModeSentence("replace", {
        reads: { by: "day", lookback: "2 days" },
        last: { inserted: 32 },
      }),
    ).toBe("Rewrites the last 2 days, by day. Last run: 32 rows.");
    // Stored by a grain, said after (decision 0021; #680).
    expect(
      writeModeSentence("replace", { reads: { by: "day", lookback: "2 days" }, stored: "month" }),
    ).toBe("Rewrites the last 2 days, by day, stored by month.");
    expect(writeModeSentence("replace", { reads: { by: "seen_at" } })).toBe(
      "Rewrites the last day, by seen_at.",
    );
    // Brief, as the rail says it: no second sentence, nothing of its runs.
    expect(
      writeModeSentence("merge", {
        key: ["day", "clinic"],
        reads: { by: "day" },
        last: { inserted: 1 },
        brief: true,
      }),
    ).toBe("Updates rows by day + clinic.");
    expect(writeModeSentence("merge", { key: ["id"], reads: { by: "seq", lookback: 1000 } })).toBe(
      "Updates rows by id. Reads rows newer than its newest seq, less 1,000.",
    );
    // Append never reads only new rows: the check refuses it, and the sentence says none.
    expect(writeModeSentence("append", { reads })).toBe("Adds rows.");
    const { container } = render(
      <WriteModeSentence mode="merge" keys={["order_id"]} reads={reads} />,
    );
    expect([...container.querySelectorAll("code")].map((one) => one.textContent)).toEqual([
      "order_id",
      "changed_at",
    ]);
  });

  test("what is rebuilt from scratch: a replace of every row, and any full refresh but a history's", () => {
    expect(rebuiltFromScratch("replace", undefined).fromScratch).toBe(true);
    expect(rebuiltFromScratch("replace", { by: "day" }).fromScratch).toBe(false);
    expect(rebuiltFromScratch("merge", { by: "day" }, true).fromScratch).toBe(true);
    expect(rebuiltFromScratch("history", { by: "day" }, true).fromScratch).toBe(false);
  });

  test("before a run, the window it will read or that it reads every row", () => {
    const reads = { by: "changed_at" };
    const text = (node: Parameters<typeof render>[0]) => {
      const { container } = render(node);
      const said = container.textContent;
      cleanup();
      return said;
    };
    expect(text(<NextRead reads={reads} rows={0} />)).toBe(
      "Its table holds no rows, so this run reads every row. Each run after it reads only new rows by changed_at.",
    );
    expect(text(<NextRead reads={reads} rows={10} />)).toContain(
      "from the highest value its table holds, less 1 day,",
    );
    expect(
      text(
        <NextRead reads={reads} rows={10} kept={{ by: "changed_at", watermark: "2026-12-05" }} />,
      ),
    ).toContain("2026-12-05 (the highest kept) less 1 day, to when it starts.");
  });
});

describe("the impact preview", () => {
  const tables: ImpactTable[] = [
    {
      path: "sales/daily",
      builtBy: "sales/daily",
      rows: 1204,
      fromScratch: true,
      readers: [
        { kind: "model", path: "sales/weekly" },
        { kind: "dashboard", path: "sales/overview" },
        { kind: "dashboard", path: "sales/overview" },
        { kind: "app", path: "back-office", draft: true },
      ],
    },
    {
      path: "sales/weekly",
      builtBy: "sales/weekly",
      rows: 1_240_512,
      readers: [{ kind: "query", path: "sales/last_30_days" }],
    },
  ];

  test("its first sentence counts the tables, their rows, what is rebuilt and what reads them", () => {
    expect(impactSummary("run_downstream", tables)).toBe(
      "This run and the models after it change 2 tables, about 1.2 million rows. 1 of them is rebuilt from scratch. Read by 1 model, 1 app, 1 dashboard, and 1 query.",
    );
    expect(impactSummary("deploy", [])).toBe("No table changes.");
    expect(impactSummary("run", [{ path: "a", fromScratch: true, readers: [] }])).toBe(
      "This run changes 1 table. It is rebuilt from scratch. Nothing reads it.",
    );
    expect(
      impactSummary("save", [
        { path: "a", rows: 5, readers: [] },
        { path: "b", readers: [] },
      ]),
    ).toMatch(/^Once deployed, this draft changes 2 tables, at least 5 rows\./);
    // A rounded count after "at least" drops its "about" (#572).
    expect(
      impactSummary("backfill", [
        { path: "a", rows: 2_312, readers: [] },
        { path: "b", rows: null, readers: [] },
      ]),
    ).toMatch(/^This backfill changes 2 tables, at least 2,300 rows\./);
  });

  test("readers are counted by kind, each once", () => {
    expect(readersCounted(tables[0]?.readers ?? [])).toBe("1 model, 1 app, and 1 dashboard");
  });

  test("each table lists what reads it, with links, and says what is rebuilt", () => {
    render(<ImpactPreview action="run_downstream" tables={tables} link="/t/acme/w/dev" />);
    const region = screen.getByRole("region", { name: "What this changes" });
    expect(within(region).getAllByText("Derived")).toHaveLength(2);
    expect(within(region).getByText(/Rebuilt from scratch/)).toBeTruthy();
    const readers = screen.getByRole("list", { name: "What reads sales/daily" });
    expect(within(readers).getByText("in a draft")).toBeTruthy();
    expect(within(readers).getByRole("link", { name: "sales/overview" }).getAttribute("href")).toBe(
      "/t/acme/w/dev/dashboards/at/sales/overview",
    );
    expect(screen.getByText(roughlyCounted(1_240_512, "row"))).toBeTruthy();
  });

  test("each fact is said once: a row leaves out what the first sentence says of every table (#565)", () => {
    const region = () => screen.getByRole("region", { name: "What this changes" });
    const said = (words: string) => (region().textContent ?? "").split(words).length - 1;
    // A new model: rebuilt from scratch, and nothing reads it.
    render(
      <ImpactPreview
        action="save"
        tables={[
          {
            path: "assistant/old_visits",
            builtBy: "assistant/old_visits",
            fromScratch: true,
            why: "A replace model writes every row again at each run.",
            readers: [],
          },
        ]}
      />,
    );
    expect(said("Nothing reads it.")).toBe(1);
    expect(said("rebuilt from scratch")).toBe(1);
    expect(said("A replace model writes every row again at each run.")).toBe(1);
    cleanup();
    // A changed one that merges, read by a model.
    render(
      <ImpactPreview
        action="save"
        tables={[
          {
            path: "sales/daily",
            builtBy: "sales/daily",
            fromScratch: false,
            readers: [{ kind: "model", path: "sales/weekly" }],
          },
        ]}
      />,
    );
    expect(said("Nothing reads")).toBe(0);
    expect(said("from scratch")).toBe(0);
    expect(said("Read by 1 model.")).toBe(1);
    expect(said("sales/weekly")).toBe(1);
    cleanup();
    // Two tables, one read and one not: the row says which is not read, and which is rebuilt.
    render(
      <ImpactPreview action="run_downstream" tables={[...tables, { path: "x", readers: [] }]} />,
    );
    expect(said("Nothing reads it.")).toBe(1);
    expect(said("Rebuilt from scratch.")).toBe(1);
  });

  test("it says when it is being worked out, and when it could not be, with a way to try again", () => {
    const retry = vi.fn();
    render(<ImpactPreview action="deploy" tables={undefined} error="No answer." onRetry={retry} />);
    expect(screen.getByText(/What this changes could not be worked out: No answer\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalled();
    cleanup();
    const { container } = render(<ImpactPreview action="deploy" tables={undefined} />);
    expect(container.querySelector("[aria-busy='true']")).toBeTruthy();
  });
});

describe("rough counts", () => {
  test("exact below a thousand, then rounded", () => {
    expect(roughlyCounted(1, "row")).toBe("1 row");
    expect(roughlyCounted(999, "row")).toBe("999 rows");
    expect(roughlyCounted(1204, "row")).toBe("about 1,200 rows");
    expect(roughlyCounted(48_612, "row")).toBe("about 49,000 rows");
    expect(roughlyCounted(1_240_512, "row")).toBe("about 1.2 million rows");
  });
});

describe("the draft mark and where a thing is kept", () => {
  test("one mark for each thing a draft does, and none without one", () => {
    const { container, rerender } = render(<DraftMark draft="new" />);
    expect(container.textContent).toBe("Draft, never deployed");
    rerender(<DraftMark draft="changed" />);
    expect(container.textContent).toBe("Draft");
    rerender(<DraftMark draft="removed" />);
    expect(container.textContent).toBe("Removing");
    rerender(<DraftMark draft={true}>Not published</DraftMark>);
    expect(container.textContent).toBe("Not published");
    rerender(<DraftMark draft={null} />);
    expect(container.textContent).toBe("");
  });

  test("the repository and the console in the owner's words", () => {
    const { container, rerender } = render(<OwnershipTag place="repository" />);
    expect(container.textContent).toBe("In the repository");
    rerender(<OwnershipTag place="console" />);
    expect(container.textContent).toBe("In the console");
    expect(lookUp("repository")[0]).toBe("In the repository");
  });
});

describe("an extract's sentence (#527)", () => {
  test("says what it copies, and how, in text and with its names as code", () => {
    expect(writeModeSentence("replace", { copies: true })).toBe("Copies the whole table.");
    expect(writeModeSentence("merge", { copies: true, key: ["id"] })).toBe(
      "Copies the whole table, updating rows by id.",
    );
    expect(
      writeModeSentence("merge", {
        copies: true,
        key: ["id"],
        reads: { by: "updated_at", lookback: "2 days" },
        last: { inserted: 3, updated: 1 },
      }),
    ).toBe(
      "Copies changed rows, by updated_at, updating rows by id. Looks back 2 days. Last run: 3 new, 1 changed.",
    );
    expect(writeModeSentence("append", { copies: true, ran: false })).toBe(
      "Copies the whole table, added to the rows it has. Not run yet.",
    );
    const { container } = render(
      <WriteModeSentence mode="history" keys={["code"]} reads={{ by: "changed_at" }} copies />,
    );
    expect(container.textContent).toBe(
      "Copies changed rows, by changed_at, keeping every version by code. Looks back 1 day.",
    );
    expect([...container.querySelectorAll("code")].map((one) => one.textContent)).toEqual([
      "changed_at",
      "code",
    ]);
  });

  test("says what becomes of a row deleted at the source", () => {
    expect(sourceDeletesSentence("replace", undefined)).toBeUndefined();
    expect(sourceDeletesSentence("merge", { by: "updated_at" })).toBe(
      "A row deleted at the source is not seen by a copy of only new rows: it stays here until a full refresh reads the whole table.",
    );
    expect(sourceDeletesSentence("merge", undefined)).toMatch(/removes none/);
  });
});

describe("a run's sentence, as the run read (#625)", () => {
  const visits = { key: ["visit_no"], by: "changed_at", lookback: "1 day", partition: null };
  const window = {
    by: "changed_at",
    from: "2026-12-04 02:00:00+00",
    to: "2026-12-05 02:00:00+00",
  };

  test("an incremental extract's run says it copied its window, not the whole table", () => {
    expect(writeModeSentence("merge", { copies: true, run: { reads: visits, window } })).toBe(
      "Copies changed rows, by changed_at, updating rows by visit_no. Looks back 1 day.",
    );
    // Its first run, or a full refresh, read every row: this time, not each run.
    expect(
      writeModeSentence("merge", {
        copies: true,
        run: { reads: visits, window: { ...window, from: null, to: null } },
      }),
    ).toBe("Copies the whole table, updating rows by visit_no.");
    expect(
      writeModeSentence("replace", { copies: true, run: { reads: visits, window: null } }),
    ).toBe("Copies the whole table.");
    expect(
      writeModeSentence("merge", { copies: true, run: { reads: visits, window, slice: true } }),
    ).toBe("Copies the rows of its slice, updating rows by visit_no.");
  });

  test("a full extract keeps its sentence", () => {
    expect(
      writeModeSentence("merge", {
        copies: true,
        run: { reads: { key: ["id"], by: null, lookback: null, partition: null }, window: null },
      }),
    ).toBe("Copies the whole table, updating rows by id.");
  });

  test("a run made before 0.12 says no more than it kept", () => {
    expect(writeModeSentence("merge", { copies: true, run: { reads: null, window } })).toBe(
      "Copies changed rows, by changed_at, updating rows by its key.",
    );
    expect(writeModeSentence("replace", { run: { reads: null, window } })).toBe(
      "Rewrites the rows of its window. Reads rows newer than its newest changed_at.",
    );
  });

  test("an incremental replace replaces its window, and a partitioned one names its partitions", () => {
    const daily = { key: [], by: "day", lookback: "2 days", partition: null };
    const days = { by: "day", from: "2026-12-05", to: "2026-12-08" };
    expect(writeModeSentence("replace", { run: { reads: daily, window: days } })).toBe(
      "Rewrites the rows of its window. Reads rows newer than its newest day, less 2 days.",
    );
    const monthly = { ...daily, partition: "month" as const };
    expect(
      writeModeSentence("replace", {
        run: { reads: monthly, window: { ...days, from: "2026-11-01" } },
      }),
    ).toBe(
      "Rewrites whole months: November and December 2026. Reads rows newer than its newest day, less 2 days.",
    );
    expect(
      writeModeSentence("replace", {
        run: {
          reads: monthly,
          window: { by: "day", from: "2026-03-01", to: "2026-04-01" },
          slice: true,
        },
      }),
    ).toBe("Rewrites a whole month: March 2026.");
    expect(
      writeModeSentence("merge", {
        run: {
          reads: { ...monthly, key: ["day", "clinic"] },
          window: { ...days, from: "2026-12-01" },
        },
      }),
    ).toBe(
      "Updates rows by day + clinic. Reads rows newer than its newest day, less 2 days, in a whole month: December 2026.",
    );
    // A full refresh replaces every row.
    expect(
      writeModeSentence("replace", { run: { reads: monthly, window: { ...days, from: null } } }),
    ).toBe("Rebuilds the whole table.");
    const { container } = render(
      <WriteModeSentence mode="replace" run={{ reads: daily, window: days }} />,
    );
    expect([...container.querySelectorAll("code")].map((one) => one.textContent)).toEqual(["day"]);
  });

  test("the partitions a window covers", () => {
    expect(partitionsCovered("2026-10-01", "2026-12-08", "month")).toEqual({
      words: "October to December 2026",
      count: 3,
    });
    expect(
      partitionsCovered("2026-12-01 00:00:00+00", "2027-01-02 10:00:00+00", "month").words,
    ).toBe("December 2026 and January 2027");
    expect(partitionsCovered("2026-12-01", "2026-12-08", "day")).toEqual({
      words: "1 to 7 December 2026",
      count: 7,
    });
    expect(partitionsCovered("2026-11-23", "2026-12-07", "week")).toEqual({
      words: "the weeks of 23 and 30 November 2026",
      count: 2,
    });
    expect(partitionsCovered("2026-12-07 00:00:00+00", "2026-12-08 00:00:00+00", "day").words).toBe(
      "7 December 2026",
    );
  });
});
