// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { show } from "../../testing.tsx";
import { StepOptionsEditor, StepOptionsRow } from "./StepOptions.tsx";
import { optionsSummary, runLimitsWords, type StepOptionsSettings } from "./stepOptionsWords.ts";

afterEach(cleanup);

const script = { retries: 0, timeoutSeconds: 300 };
/** The words with their non-breaking spaces read as spaces. */
const plain = (text: string) => text.replace(/\u00a0/g, " ");
const summary = (...args: Parameters<typeof optionsSummary>) => plain(optionsSummary(...args));
const limitsWords = (...args: Parameters<typeof runLimitsWords>) => plain(runLimitsWords(...args));

describe("the Options row's words", () => {
  test("with nothing set, it says the defaults: the script's own retries and limit", () => {
    expect(summary("script", {}, script)).toBe("Defaults · no retries, 5 min limit");
    expect(summary("script", {}, { retries: 2, timeoutSeconds: 45 })).toBe(
      "Defaults · 2 retries, 45 s limit",
    );
    expect(summary("script", {}, undefined)).toBe("Defaults · the script's own retries and limit");
    // A For each says how its items go, as board 10 does, and nothing of the script's own.
    expect(summary("foreach", {}, script)).toBe("One at a time · stops at the first failure");
    expect(summary("foreach", {}, undefined, false)).toBe(
      "One at a time · stops at the first failure",
    );
  });

  test("with something set, it names only what differs", () => {
    expect(summary("script", { retries: { limit: 2 }, timeoutSeconds: 600 }, script)).toBe(
      "2 retries · 10 min limit",
    );
    expect(summary("script", { retries: { limit: 3 }, timeoutSeconds: 120 }, script)).toBe(
      "3 retries · 2 min limit",
    );
    expect(summary("foreach", { concurrency: 4, continueOnError: true }, script)).toBe(
      "4 at once · keeps going past a failed item",
    );
    expect(summary("foreach", { concurrency: 4, retries: { limit: 2 } }, script)).toBe(
      "4 at once · stops at the first failure · 2 retries",
    );
    // A For each that runs a flow has no retries or limit of its own.
    expect(summary("foreach", { retries: { limit: 2 } }, undefined, false)).toBe(
      "One at a time · stops at the first failure",
    );
    // Setting no retries on the step, where the script has some, is a difference too.
    expect(summary("script", { retries: { limit: 0 } }, { ...script, retries: 3 })).toBe(
      "No retries",
    );
  });

  test("a step's run says what it was held to, and where that came from", () => {
    const from = { retriesFrom: "step", timeoutFrom: "step" } as const;
    expect(limitsWords({ retries: 3, timeoutSeconds: 120, ...from })).toBe(
      "3 retries, 120 s (set on the step)",
    );
    expect(
      limitsWords({
        retries: 0,
        timeoutSeconds: 60,
        retriesFrom: "script",
        timeoutFrom: "script",
      }),
    ).toBe("No retries, 60 s (the script's own)");
    expect(
      limitsWords({
        retries: 1,
        timeoutSeconds: 60,
        retriesFrom: "step",
        timeoutFrom: "script",
      }),
    ).toBe("1 retry (set on the step), 60 s (the script's own)");
  });
});

/** The editor over a step that keeps what it is told, as the flow editor does. */
function Editing({
  kind,
  start = {},
  changes,
  runsScript = true,
}: {
  kind: "script" | "foreach";
  start?: StepOptionsSettings;
  changes: (node: StepOptionsSettings) => void;
  runsScript?: boolean;
}) {
  const [node, setNode] = useState<StepOptionsSettings>(start);
  return (
    <StepOptionsEditor
      kind={kind}
      name="each"
      node={node}
      script={script}
      runsScript={runsScript}
      onChange={(change) => {
        const next = { ...node, ...change } as Record<string, unknown>;
        for (const [key, value] of Object.entries(next)) if (value === undefined) delete next[key];
        setNode(next);
        changes(next);
      }}
    />
  );
}

describe("the Options editor", () => {
  test("For each: how many at once and what a failed item does", () => {
    const changes = vi.fn();
    show(<Editing kind="foreach" changes={changes} />);
    fireEvent.click(screen.getByRole("radio", { name: "4" }));
    expect(changes).toHaveBeenLastCalledWith({ concurrency: 4 });
    fireEvent.click(screen.getByRole("radio", { name: /Skip it and keep going/ }));
    expect(changes).toHaveBeenLastCalledWith({ concurrency: 4, continueOnError: true });
    // One at a time and stopping are the defaults, and are not written.
    fireEvent.click(screen.getByRole("radio", { name: "1" }));
    fireEvent.click(screen.getByRole("radio", { name: /Stop the step/ }));
    expect(changes).toHaveBeenLastCalledWith({});
    // Any other number is typed.
    fireEvent.click(screen.getByRole("radio", { name: "Other" }));
    fireEvent.change(screen.getByLabelText(/Items at once/), { target: { value: "30" } });
    expect(screen.getByText("From 1 to 20.", { selector: "[role=alert]" })).toBeTruthy();
    expect(
      screen.getByText("The Options row names only what differs from these defaults."),
    ).toBeTruthy();
  });

  test("retries and a time limit, with their bounds, and the line a retry earns", () => {
    const changes = vi.fn();
    show(<Editing kind="script" changes={changes} />);
    expect(screen.queryByText(/may repeat what it did/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Retries/ }));
    fireEvent.change(screen.getByLabelText(/^How many retries/), { target: { value: "3" } });
    expect(changes).toHaveBeenLastCalledWith({ retries: { limit: 3 } });
    expect(
      screen.getByText("A retried step may repeat what it did, such as sending an email twice."),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^How many retries/), { target: { value: "11" } });
    expect(screen.getByText("From 0 to 10 retries.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Time limit/ }));
    fireEvent.change(screen.getByLabelText(/^Time limit, in seconds/), {
      target: { value: "4000" },
    });
    expect(screen.getByText("From 1 to 3600 seconds (an hour).")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Time limit, in seconds/), {
      target: { value: "120" },
    });
    // A count past the limit is said, and not handed to the step: it keeps the last that fits.
    expect(changes).toHaveBeenLastCalledWith({ retries: { limit: 3 }, timeoutSeconds: 120 });
    // Emptied, the script's own holds again.
    fireEvent.change(screen.getByLabelText(/^How many retries/), { target: { value: "" } });
    expect(changes).toHaveBeenLastCalledWith({ timeoutSeconds: 120 });
  });

  test("a For each that runs a flow offers no retries or time limit", () => {
    show(<Editing kind="foreach" changes={vi.fn()} runsScript={false} />);
    expect(screen.queryByRole("button", { name: /Retries/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Time limit/ })).toBeNull();
  });
});

describe("the Options row", () => {
  test("opens the editor, and Escape closes it back to the row without reaching the panel", async () => {
    const panel = vi.fn();
    show(
      // biome-ignore lint/a11y/noStaticElementInteractions: the panel the row sits in, listening for Escape
      <div onKeyDown={(event) => event.key === "Escape" && panel()}>
        <StepOptionsRow kind="script" name="quote" node={{}} script={script} onChange={vi.fn()} />
      </div>,
    );
    const row = screen.getByRole("button", { name: /Options/ });
    expect(plain(row.textContent ?? "")).toContain("Defaults · no retries, 5 min limit");
    fireEvent.click(row);
    await waitFor(() => expect(row.getAttribute("aria-expanded")).toBe("true"));
    const retries = await screen.findByRole("button", { name: /Retries/ });
    fireEvent.keyDown(retries, { key: "Escape" });
    await waitFor(() => expect(row.getAttribute("aria-expanded")).toBe("false"));
    expect(panel).not.toHaveBeenCalled();
  });
});
