// @vitest-environment happy-dom
import { render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { resetHelp, setSectionTopic } from "../help/store.ts";
import { Current } from "../kit/current.ts";
import { assistantContext, contextOf } from "./context.ts";

const T = "01a2b3c4-0000-4000-8000-000000000001";
const W = "01a2b3c4-0000-4000-8000-000000000002";
const RUN = "01a2b3c4-0000-4000-8000-000000000003";
const at = `/t/${T}/workspaces/${W}`;

afterEach(() => {
  resetHelp();
  window.history.replaceState(null, "", "/");
});

describe("assistantContext", () => {
  test("Fernhill's inventory/reorder in the flow editor, with ?step=quote", () => {
    expect(
      contextOf({
        path: `${at}/flows/edit/inventory/reorder`,
        search: "?step=quote&zoom=2",
        workspaceSlug: "fernhill",
      }),
    ).toEqual({
      path: `${at}/flows/edit/inventory/reorder`,
      area: "build",
      section: "flows",
      sectionLabel: "Flows",
      editor: true,
      workspaceId: W,
      workspaceSlug: "fernhill",
      topic: "build-flows-editor",
      object: { kind: "flow", ref: "inventory/reorder" },
      step: "quote",
    });
  });

  test("the model editor's address gives the model object (#409)", () => {
    expect(contextOf({ path: `${at}/pipelines/edit/sales/daily`, search: "" }).object).toEqual({
      kind: "model",
      ref: "sales/daily",
    });
  });

  test("a pipeline's page gives the pipeline object (#686)", () => {
    expect(contextOf({ path: `${at}/pipelines/p/revenue`, search: "" }).object).toEqual({
      kind: "pipeline",
      ref: "revenue",
    });
  });

  test("on a run page it gives the run the page registered", () => {
    window.history.replaceState(null, "", `${at}/runs/${RUN}?tab=logs`);
    setSectionTopic("operate-runs");
    render(
      <Current
        object={{
          heading: "This run",
          commands: [],
          pin: { kind: "run", ref: RUN, id: RUN, workspaceId: W, title: "orders/sync" },
        }}
      />,
    );
    const context = assistantContext();
    expect(context).toMatchObject({
      path: `${at}/runs/${RUN}`,
      area: "operate",
      section: "runs",
      editor: false,
      workspaceId: W,
      topic: "operate-runs",
      object: { kind: "run", ref: RUN, title: "orders/sync" },
    });
    // The address's query is not sent, and a step is only the flow editor's.
    expect(JSON.stringify(context)).not.toContain("logs");
    expect(context.step).toBeUndefined();
  });

  test("the flows list's own ?step= is not the editor's", () => {
    expect(contextOf({ path: `${at}/flows/inventory/reorder`, search: "?step=quote" }).step).toBe(
      undefined,
    );
  });

  test("every string is cut to 300 characters, and nothing else from the page is sent", () => {
    const long = "a".repeat(400);
    const context = contextOf({
      path: `${at}/scripts/edit/${long}`,
      search: `?q=${long}`,
    });
    expect(context.path.length).toBe(300);
    expect(context.object?.ref.length).toBe(300);
    expect(Object.keys(context).sort()).toEqual(
      [
        "area",
        "editor",
        "object",
        "path",
        "section",
        "sectionLabel",
        "topic",
        "workspaceId",
      ].sort(),
    );
  });

  test("outside a workspace it names the area and the screen, and no workspace", () => {
    expect(contextOf({ path: `/t/${T}/members` })).toMatchObject({
      area: "tenant",
      section: "members",
      editor: false,
    });
    expect(contextOf({ path: `/t/${T}/members` }).workspaceId).toBeUndefined();
    expect(contextOf({ path: "/instance/health", operator: true })).toMatchObject({
      area: "instance",
      sectionLabel: "Health",
    });
  });
});
