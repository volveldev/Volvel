/**
 * What a tool the assistant used did, in plain words, for its quiet line (#269, POLISH-009):
 * "Searched the docs for 'approval'", "Read 20 rows of `orders`", "Read run `01J…`". From the
 * call's name and input as the conversation keeps them, and what came back, as the server masked
 * it. A tool these words do not know says its name.
 */

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

/** A name as code, or the plain words for one when it is not known yet. */
const named = (value: unknown, otherwise: string) => {
  const one = text(value);
  return one ? `\`${one}\`` : otherwise;
};

/** A run's id, shortened to its start, as the runs list shows it. */
export const shortId = (id: string) => (id.length > 12 ? `${id.slice(0, 10)}…` : id);

const counted = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** How many things a list a tool answered holds, when it is one. */
function countOf(result: unknown, key: string): number | undefined {
  const list = (result as Record<string, unknown> | null | undefined)?.[key];
  return Array.isArray(list) ? list.length : undefined;
}

/** " in the data source `erp`", for a table tool that read one; nothing for the workspace's own. */
const inSource = (given: Record<string, unknown>) => {
  const source = text(given.source);
  return source ? ` in the data source \`${source}\`` : "";
};

export function toolWords(name: string, input: unknown, result?: unknown): string {
  const given = (input ?? {}) as Record<string, unknown>;
  switch (name) {
    case "search_docs": {
      const query = text(given.query);
      return query ? `Searched the docs for '${query}'` : "Searched the docs";
    }
    case "read_doc_page":
      return `Read the help page ${text(given.path) ?? ""}`.trim();
    case "where_am_i":
      return "Looked at the screen you are on";
    case "list_resources": {
      const kind = text(given.kind);
      return kind ? `Listed the workspace's ${kind}s` : "Listed what the workspace holds";
    }
    case "read_resource":
      return `Read ${named(given.path, "a resource")}`;
    // One run, start and describe for every script and flow, by path (#371). A run or start that
    // was carried out is its card; its line is one the instance refused before a card was drawn.
    case "describe":
      return `Read what ${named(given.path, "a script or flow")} takes`;
    // Whether the person may do something to a path, asked before proposing it (#390).
    case "can_i": {
      const action = text(given.action);
      const path = named(given.path, "a path");
      return action
        ? `Checked whether you may ${action} ${path}`
        : `Checked what you may do with ${path}`;
    }
    case "run":
      return `Run ${named(given.path, "a script")}`;
    case "start":
      return `Start ${named(given.path, "a flow")}`;
    // With `source`, the four table tools read a data source's tables instead (#378): the line
    // names it, so a read of an outside database is never taken for one of the workspace's.
    case "list_tables": {
      const source = text(given.source);
      return source ? `Listed the tables of the data source \`${source}\`` : "Listed the tables";
    }
    case "describe_table":
      return `Read the columns of ${named(given.table, "a table")}${inSource(given)}`;
    case "read_rows": {
      const n = countOf(result, "rows");
      const table = `${named(given.table, "a table")}${inSource(given)}`;
      return n === undefined ? `Read rows of ${table}` : `Read ${counted(n, "row")} of ${table}`;
    }
    case "count_rows":
      return `Counted the rows of ${named(given.table, "a table")}${inSource(given)}`;
    case "list_runs": {
      const script = text(given.script);
      return script ? `Listed the runs of \`${script}\`` : "Listed the runs";
    }
    case "list_flow_runs": {
      const flow = text(given.flow);
      return flow ? `Listed the runs of \`${flow}\`` : "Listed the flow runs";
    }
    case "read_run":
    case "get_run":
    case "read_flow_run":
    case "get_flow_run": {
      const id = text(given.runId) ?? text(given.flowRunId);
      return id ? `Read run \`${shortId(id)}\`` : "Read a run";
    }
    case "list_approvals":
      return "Listed the approvals waiting";
    case "get_health":
      return "Read the tenant's health";
    case "get_figures":
      return "Read the tenant's figures";
    case "read_my_dashboards": {
      const title = text((result as Record<string, unknown> | null | undefined)?.title);
      if (given.id === undefined) return "Listed your dashboards";
      return title ? `Read your dashboard "${title}"` : "Read a dashboard of yours";
    }
    default:
      return `Used \`${name}\``;
  }
}

/** A row of folded tool lines: "Read 6 things". */
export const foldedWords = (n: number) => `Read ${counted(n, "thing")}`;
