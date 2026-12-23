/**
 * The widget contract (decision 0005, S9).
 *
 * A widget is two halves kept apart:
 *
 * - a **definition**: data, with no browser code, which the manifest, the CLI
 *   and the control plane read to check a page and to draw the builder's
 *   inspector and "Add to page";
 * - a **view**: a component that is given its configuration, the data the
 *   platform read for it under the viewer's permissions, and a way to raise
 *   the events its definition declares. Nothing else.
 *
 * The platform's own widgets are a pack (`core/…`) written against exactly
 * this. A widget that needs more than the contract offers is answered by the
 * contract growing, for every widget.
 */

import type { ColumnFilter } from "./columns.js";
import type { RoundedValue } from "./json.js";
import { readerLocale, usableLocale } from "./locale.js";

/** Where a widget is offered. A dashboard only reads. */
export const SURFACES = ["app", "dashboard"] as const;
/** Where a widget may be put: on an app's page or on a dashboard. */
export type Surface = (typeof SURFACES)[number];

/** What a widget is for, which is how "Add to page" groups widgets. */
export const CATEGORIES = ["records", "action", "understand", "organize", "content"] as const;
/** The group a widget is offered under in the editor's list. */
export type Category = (typeof CATEGORIES)[number];

/** What "Add to page" calls each category. */
export const CATEGORY_TITLES: Record<Category, string> = {
  records: "Work with records",
  action: "Take action",
  understand: "Understand data",
  organize: "Organize",
  content: "Content",
};

/**
 * The shape of data a widget takes, read for it by the platform:
 *
 * - `rows`: rows of a table or a query, a page at a time;
 * - `summary`: rows gathered into groups with values worked out for each
 *   (a total, a count, an average), or one line of values with no groups;
 * - `record`: one row;
 * - `approvals`: the steps of the workspace's flows that wait for someone's decision (a
 *   widget that reads this is read for a member only, by `approval:read`, and decides by its
 *   own route: decision 0007).
 */
export const DATA_SHAPES = ["rows", "summary", "record", "approvals"] as const;
/** The shape of what a widget reads: rows, a summary, one record or approvals. */
export type DataShape = (typeof DATA_SHAPES)[number];

/** Where a data input may come from. SQL is never offered on an app's page. */
export const SOURCE_KINDS = ["table", "query", "sql", "approvals", "figures"] as const;
/** Where a widget's data may come from: a table, a query, SQL, the workspace's approvals or the instance's figures. */
export type SourceKind = (typeof SOURCE_KINDS)[number];

/** One thing a widget reads: its shape, what it is called, whether it is needed and where it may come from. */
export interface DataInputDeclaration {
  shape: DataShape;
  /** What the inspector calls it when a widget has more than one. Left out: "Source". */
  label?: string;
  /** A widget can't draw without it. Default true. */
  required?: boolean;
  /** Where it may come from. Default: table and query, and SQL on a dashboard. */
  sources?: readonly SourceKind[];
  /** For a summary: how many values it may work out. Default 1 to 1. */
  values?: { min: number; max: number };
  /** For a summary: how many ways it may be broken down. Default 0 to 1. */
  breakdowns?: { min: number; max: number };
}

/**
 * What an event gives the page when it is raised:
 * - `record`: a row, by its id (a table's row clicked);
 * - `group`: the values of a group's breakdown (a bar or a point clicked);
 * - `nothing`.
 */
export const EVENT_GIVES = ["record", "group", "nothing"] as const;
/** What an event of a widget gives the action attached to it: a record, a group, or nothing. */
export type EventGives = (typeof EVENT_GIVES)[number];

/** One thing that can happen to a widget, such as a click, that an action may be attached to. */
export interface EventDeclaration {
  gives: EventGives;
  /** Said in the Actions tab: "When a row is clicked". */
  label: string;
  /**
   * For a developer's widget: a JSON Schema for what its frame sends with the event. The host
   * checks the payload against it and drops what does not fit. Left out: the shape `gives` names.
   */
  payload?: Readonly<Record<string, unknown>>;
}

/** Sizes in the page's grid: twelve columns, rows of 40 pixels. */
export interface CellSize {
  w: number;
  h: number;
}

/**
 * What a widget does on a narrow screen when nobody has said:
 * - `stack`: full width, in reading order;
 * - `list`: as `stack`, drawn by its view as a list (a table as rows of cards);
 * - `hide`: not shown on phones.
 */
export const PHONE_BEHAVIOURS = ["stack", "list", "hide"] as const;
/** What a widget does on a narrow screen: stack, draw as a list, or hide. */
export type PhoneBehaviour = (typeof PHONE_BEHAVIOURS)[number];

/** A widget's size in the page's grid, and what it does on a phone. */
export interface LayoutDeclaration {
  min: CellSize;
  default: CellSize;
  max?: CellSize;
  phone?: PhoneBehaviour;
  /**
   * How the page frames it: `card` (the default) draws it on a card with its title; `none`
   * draws it on the page as it is, as a button stands (its title only while it is renamed).
   */
  frame?: "card" | "none";
}

/** The inspector's tabs, in order. */
export const TABS = ["data", "display", "actions", "rules"] as const;
/** One of the inspector's tabs: data, display, actions or rules. */
export type Tab = (typeof TABS)[number];

/** What the inspector calls each tab. */
export const TAB_TITLES: Record<Tab, string> = {
  data: "Data",
  display: "Display",
  actions: "Actions",
  rules: "Rules",
};

/**
 * The controls the inspector draws a setting with. A widget names one; it
 * can't bring its own. Most are drawn for a property of `config`; the data
 * controls (`measure`, `breakdown`, `columns`, `conditions`) are drawn for a
 * data input, named by `of`.
 */
export const CONTROLS = [
  // a property of config
  "text",
  "markdown",
  "number",
  "switch",
  "choice",
  "segmented",
  "format",
  "column",
  "columns",
  /** One of the page's filters, chosen by name: a figure is compared across a range of dates. */
  "filter",
  /** An action: steps run when the widget is used (a button's). Edited in the Actions tab. */
  "action",
  /** A list of labelled actions, each with when it may be pressed (a table's row actions). */
  "actions",
  /** A page of the interface, chosen by name. */
  "page",
  /** A container's tabs, in order, each with its title (Tabs'). */
  "tabs",
  /** The filters whoever reads the page sets, each with its type and what it offers (Search and filter's). */
  "pageFilters",
  /** Where it sits in its own cell: a 3 × 3 grid of positions (a button's, an action group's). */
  "position",
  /** One of a few choices drawn as tiles to choose by looking (a button's style, a chart's type, a text's callout). */
  "tiles",
  /** Columns placed into named places on a sample row (a list's title, line under it, right, badge, picture). */
  "slots",
  /** An icon from the kit's set, by name. */
  "icon",
  /** Groups of people, by path (who may run an action, who sees a widget). */
  "groups",
  /** Fields of a table, in order, each with its label and help (a form's, a record detail's). */
  "fields",
  /** The column a list's or a table's rows are kept together by. */
  "groupRows",
  // a data input's parts
  "source",
  "measure",
  "breakdown",
  "conditions",
  "sort",
  "limit",
] as const;
/** One of the controls the inspector draws a setting with. */
export type Control = (typeof CONTROLS)[number];

/** How the inspector draws one setting. Kept on a config property as `x-volvel`. */
export interface InspectorHint {
  tab: Tab;
  /**
   * The group of rows it is drawn in, in its tab (board 8: "Rows it uses", "What it shows",
   * "Look", "Compare"). Rows of a group are drawn together, under its name, in `order`.
   */
  group?: string;
  /** `main` is shown at once; `more` under "More … options", one level and no deeper. */
  level?: "main" | "more";
  control: Control;
  label: string;
  help?: string;
  /** For a column or a data control: which data input it belongs to. */
  of?: string;
  /** For a column: only columns of these types are offered. */
  types?: readonly string[];
  /** For `choice` and `segmented`: what each value is called. */
  choices?: Record<string, string>;
  /** Only shown when other properties of config have these values. Equality; a list is any of its values, and `null` in it is the property left unset. */
  when?: Record<string, unknown>;
  /** Where it is in its tab, lower first. */
  order?: number;
}

/** A data input's controls, drawn in the Data tab in this order. */
export interface DataHints {
  of: string;
  controls: readonly {
    control: Extract<Control, "source" | "measure" | "breakdown" | "conditions" | "sort" | "limit">;
    level?: "main" | "more";
    label: string;
    help?: string;
  }[];
}

/** A JSON Schema object for a widget's configuration, with an `x-volvel` hint on each property. */
export interface ConfigSchema {
  type: "object";
  properties: Record<string, Record<string, unknown> & { "x-volvel"?: InspectorHint }>;
  required?: readonly string[];
  additionalProperties?: false;
}

/** What a widget declares: its type and words, what it reads, its settings, its events and its size. The editor, the checks and the documentation are all drawn from it. */
export interface WidgetDefinition {
  /** `pack/name`: `core/chart`. The pack `core` is the platform's, and `labs` its trials. */
  type: string;
  /** Semver. A page names a type; a deploy pins the version it was checked against. */
  version: string;
  title: string;
  /** One line, said in "Add to page": "A trend or a comparison". */
  description: string;
  category: Category;
  /**
   * The name of an icon from the kit's set: the names of the platform's widgets, the page icons
   * (`PAGE_ICONS` in `@volvel/ui`) and `globe`, `radio` and `table-2`. The builder draws any
   * other name as a puzzle piece.
   */
  icon: string;
  surfaces: readonly Surface[];
  data: Readonly<Record<string, DataInputDeclaration>>;
  /** The Data tab's controls for each input, in order. */
  dataHints?: readonly DataHints[];
  config: ConfigSchema;
  /**
   * What each setting is, by its path in `config` (`columns.*.label`, with `*` for a place in a
   * list or under any name), where the schema does not say. The documentation draws its page
   * for the widget from this and from the hints, so a setting with neither is a gap there.
   */
  words?: Readonly<Record<string, string>>;
  /** What the widget is when it is added, before anyone changes it. */
  defaults?: Readonly<Record<string, unknown>>;
  /**
   * The data inputs it is added with, by name, as a page stores them (`{ source: … }`), for a
   * widget whose source needs no choosing: Approvals reads the workspace's approvals.
   */
  initialData?: Readonly<Record<string, { source: unknown }>>;
  events: Readonly<Record<string, EventDeclaration>>;
  layout: LayoutDeclaration;
  /**
   * What the platform gives it beyond its data (the `core` pack only):
   * - `container`: other widgets of the page are placed in it, on its own grid of twelve
   *   columns, one level deep. A container with a `tabs` config holds them by tab.
   * - `filters`: its `config.filters` are filters whoever reads the page sets; the page's
   *   widgets are narrowed by them. Its view is given `filters`.
   */
  role?: WidgetRole;
}

/** What the platform gives a widget beyond its data: to hold other widgets, or to set the page's filters. */
export const WIDGET_ROLES = ["container", "filters"] as const;
/** One of `WIDGET_ROLES`. */
export type WidgetRole = (typeof WIDGET_ROLES)[number];

const TYPE = /^[a-z][a-z0-9-]{0,30}\/[a-z][a-z0-9-]{0,40}$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const NAME = /^[a-z][a-zA-Z0-9]{0,40}$/;

/** What is wrong with a definition, as sentences; empty when nothing is. */
export function definitionProblems(definition: WidgetDefinition): string[] {
  const problems: string[] = [];
  const say = (message: string) => problems.push(`${definition.type}: ${message}`);
  if (!TYPE.test(definition.type)) say(`a type is "pack/name" in small letters`);
  if (!VERSION.test(definition.version)) say(`version "${definition.version}" is not x.y.z`);
  if (!CATEGORIES.includes(definition.category))
    say(`there is no category "${definition.category}"`);
  if (definition.surfaces.length === 0) say("it is offered nowhere: give it a surface");
  if (definition.role !== undefined) {
    if (!WIDGET_ROLES.includes(definition.role)) say(`there is no role "${definition.role}"`);
    else if (!definition.type.startsWith("core/"))
      say("only Volvel's own widgets hold other widgets or set the page's filters");
  }
  for (const name of Object.keys(definition.data)) {
    if (!NAME.test(name)) say(`data input "${name}" is not a name`);
  }
  for (const name of Object.keys(definition.events)) {
    if (!NAME.test(name)) say(`event "${name}" is not a name`);
  }
  const { min, default: size, max } = definition.layout;
  const fits = (s: CellSize) => s.w >= 1 && s.w <= 12 && s.h >= 1 && s.h <= 40;
  if (!fits(min) || !fits(size) || (max && !fits(max))) say("sizes are 1–12 wide and 1–40 high");
  if (size.w < min.w || size.h < min.h) say("its default size is smaller than its smallest");
  if (max && (size.w > max.w || size.h > max.h)) say("its default size is larger than its largest");
  for (const [property, schema] of Object.entries(definition.config.properties)) {
    // A definition comes from a repository or the API too, where no type checked it.
    if (schema === null || typeof schema !== "object" || Array.isArray(schema)) {
      say(
        `config "${property}" is not a JSON Schema: write it as an object, such as { type: "string" }`,
      );
      continue;
    }
    const hint = schema["x-volvel"];
    if (!hint) {
      say(`config "${property}" has no x-volvel hint, so the inspector can't draw it`);
      continue;
    }
    if (!CONTROLS.includes(hint.control))
      say(`config "${property}": there is no control "${hint.control}"`);
    if (!TABS.includes(hint.tab)) say(`config "${property}": there is no tab "${hint.tab}"`);
    if (hint.of !== undefined && !(hint.of in definition.data)) {
      say(`config "${property}" belongs to data input "${hint.of}", which it doesn't declare`);
    }
  }
  for (const hints of definition.dataHints ?? []) {
    if (!(hints.of in definition.data))
      say(`data hints for "${hints.of}", which it doesn't declare`);
  }
  return problems;
}

/** The pack every developer's widget is in, in the tenant's own namespace: `x/<name>`. `core` and `labs` are Volvel's. */
export const TENANT_PACK = "x";

/**
 * What is wrong with a definition of a developer's widget: everything `definitionProblems`
 * finds, and a type outside the tenant's namespace. A tenant cannot make a widget of the
 * platform's packs, nor of any other name that could be taken for one.
 */
export function tenantDefinitionProblems(definition: WidgetDefinition): string[] {
  const problems = definitionProblems(definition);
  if (WidgetRegistry.packOf(definition.type) !== TENANT_PACK) {
    problems.unshift(
      `${definition.type}: a widget of your own is "${TENANT_PACK}/<name>". The other packs are Volvel's.`,
    );
  }
  return problems;
}

/** Declares a widget. Throws when the definition is wrong, so a pack fails when it is built, not when a page is drawn. */
export function defineWidget<const D extends WidgetDefinition>(definition: D): D {
  const problems = definitionProblems(definition);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  return definition;
}

/** A set of widget definitions, by type. */
export class WidgetRegistry {
  readonly #byType = new Map<string, WidgetDefinition>();
  /** Every deployed version of a tenant's widget, oldest first. */
  readonly #versions = new Map<string, DeployedWidgetVersion[]>();
  /** Tenant widgets the repository no longer defines: drawn where placed, never offered. */
  readonly #retired = new Set<string>();
  /** Deployed widgets, or versions of them, that are not used, and why: by type, and by `type@version`. */
  readonly #unusable = new Map<string, string>();
  /** Deployed widgets left out whole, as their type is not a tenant's: why, for each. */
  readonly #refused: string[] = [];

  constructor(definitions: Iterable<WidgetDefinition> = []) {
    for (const definition of definitions) this.add(definition);
  }

  /** Adds a definition. Two of one type is a mistake, never a replacement. */
  add(definition: WidgetDefinition): this {
    if (this.#byType.has(definition.type)) {
      throw new Error(`${definition.type} is declared twice`);
    }
    this.#byType.set(definition.type, definition);
    return this;
  }

  /**
   * A registry of this one's widgets and the tenant widgets a workspace deployed (the answer
   * of `GET .../widgets`). The one it is made from is left alone: the platform's registry is
   * shared, a workspace's is its own. A tenant widget answers by its current version.
   */
  withDeployed(deployed: Iterable<DeployedWidget>): WidgetRegistry {
    const next = new WidgetRegistry(this.#byType.values());
    for (const [type, versions] of this.#versions) next.#versions.set(type, versions);
    for (const type of this.#retired) next.#retired.add(type);
    for (const [key, why] of this.#unusable) next.#unusable.set(key, why);
    next.#refused.push(...this.#refused);
    for (const widget of deployed) {
      if (WidgetRegistry.packOf(widget.type) !== TENANT_PACK || next.#byType.has(widget.type)) {
        // Left out, and said: the platform's widget of that type, if any, stays as it is.
        next.#refused.push(
          `"${widget.type}" is not used: a widget of your own is "${TENANT_PACK}/<name>", deployed once`,
        );
        continue;
      }
      // A version is drawn and checked as the widget it was deployed as, and as no other.
      const versions: DeployedWidgetVersion[] = [];
      for (const one of [...widget.versions].sort((a, b) =>
        compareVersions(a.version, b.version),
      )) {
        if (one.definition?.type === widget.type) versions.push(one);
        else
          next.#unusable.set(
            `${widget.type}@${one.version}`,
            `version ${one.version} of "${widget.type}" was deployed as another widget's type, so it is not used`,
          );
      }
      // A widget the repository dropped keeps its versions for the pages that place them, and is no longer offered.
      const current =
        versions.find((one) => one.version === widget.current) ?? versions[versions.length - 1];
      if (!current) {
        next.#unusable.set(widget.type, `"${widget.type}" has no version that can be used`);
        continue;
      }
      next.add(current.definition);
      next.#versions.set(widget.type, versions);
      if (widget.current === null) next.#retired.add(widget.type);
    }
    return next;
  }

  /** A widget by its type: a tenant's at `version` when it is given, else its current one. */
  get(type: string, version?: string): WidgetDefinition | undefined {
    if (version !== undefined) {
      const versions = this.#versions.get(type);
      if (versions) return versions.find((one) => one.version === version)?.definition;
    }
    return this.#byType.get(type);
  }

  /**
   * Why a deployed widget, or the version of it a page names, is not used: a definition whose
   * type is not the type it was deployed as is left out, said here, never thrown.
   */
  unusable(type: string, version?: string): string | undefined {
    return (
      (version !== undefined ? this.#unusable.get(`${type}@${version}`) : undefined) ??
      this.#unusable.get(type)
    );
  }

  /** The deployed widgets left out whole, and why. */
  refused(): readonly string[] {
    return this.#refused;
  }

  /** The versions of a tenant's widget that are deployed, oldest first; none for a platform widget. */
  versionsOf(type: string): string[] {
    return (this.#versions.get(type) ?? []).map((one) => one.version);
  }

  /** In the order they were added; offered on `surface` when one is given. */
  list(surface?: Surface): WidgetDefinition[] {
    const all = [...this.#byType.values()].filter((one) => !this.#retired.has(one.type));
    return surface ? all.filter((definition) => definition.surfaces.includes(surface)) : all;
  }

  /** The pack a type comes from: `core` for `core/chart`. */
  static packOf(type: string): string {
    return type.split("/")[0] ?? "";
  }
}

/** One deployed version of a tenant's widget, as `GET .../widgets` lists it. */
export interface DeployedWidgetVersion {
  version: string;
  definition: WidgetDefinition;
  /** Whether it is the version the repository defines now. */
  current?: boolean;
  deployedAt?: string;
  /** How many widgets on pages place this version. */
  placements?: number;
}

/**
 * A tenant's widget as a workspace has it deployed: the versions kept (a page names the one
 * it was built with), and which of them is the newest.
 */
export interface DeployedWidget {
  /** `x/<name>`. */
  type: string;
  /** The version the repository defines now: what "Add to page" places and "Update" moves to. Null once the widget is removed, while pages still place a version of it. */
  current: string | null;
  /** Every deployed version, with the definition each had. */
  versions: DeployedWidgetVersion[];
}

/** The answer of `GET /tenants/:t/workspaces/:w/widgets`. */
export interface WorkspaceWidgets {
  items: DeployedWidget[];
}

/** Orders two `major.minor.patch` versions as numbers (a build or prerelease suffix is ignored). */
export function compareVersions(a: string, b: string): number {
  const parts = (version: string) =>
    version
      .split(/[-+]/)[0]!
      .split(".")
      .map((part) => Number.parseInt(part, 10) || 0);
  const left = parts(a);
  const right = parts(b);
  for (let at = 0; at < Math.max(left.length, right.length); at += 1) {
    const difference = (left[at] ?? 0) - (right[at] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** What moving a placed widget from one version to another changes in what it is configured with. */
export function updateNotes(
  from: WidgetDefinition,
  to: WidgetDefinition,
): { added: string[]; removed: string[] } {
  const before = Object.keys(from.config.properties ?? {});
  const after = Object.keys(to.config.properties ?? {});
  return {
    added: after.filter((name) => !before.includes(name)),
    removed: before.filter((name) => !after.includes(name)),
  };
}

// ---------------------------------------------------------------------------
// What a view is given. Kept free of React so the contract has no dependency;
// a pack's views are components of these props.

/** A column of what was read, as the view should draw it. */
export interface ColumnInfo {
  name: string;
  /** What it is called, in the reader's words. */
  label: string;
  /** The column's type: text, integer, number, boolean, date, timestamp, enum, reference, json, uuid. */
  type: string;
  /** What the column holds, as its table's definition says: the help behind its heading. */
  description?: string;
  /** For an enum: its values, and the color each is drawn in. */
  values?: readonly { value: string; label?: string; color?: string }[];
  /** Whether a row must have a value here, as its table's definition says. Left out for what is not a column of a table. */
  required?: boolean;
  /** What a new row gets when it gives none, as its table's definition says. */
  default?: unknown;
  /** For a reference column: the table it points to, by its path. */
  references?: string;
}

/**
 * Whether a person must give this column a value when they add a row: the data server's own
 * rule, a column that is required (NOT NULL) and has no default. One that has a default is
 * filled in by the server when left out, so it is not asked for, and a form starts with it.
 * Every form, and every list of what a form asks, uses this one rule.
 */
export function mustGive(column: { required?: boolean | undefined; default?: unknown }): boolean {
  return column.required === true && (column.default === undefined || column.default === null);
}

/** What a widget that reads rows is given: the columns and a page of rows, and a way to ask for the next. */
export interface RowsData {
  shape: "rows";
  columns: readonly ColumnInfo[];
  rows: readonly Record<string, unknown>[];
  /** Asks for the next page, when there is one. */
  more?: () => void;
  /** With a next page: how many rows there are in all, as the filters leave them. */
  total?: number;
  /**
   * For rows grouped by a column, with a next page: how many rows each group has in all, by what
   * the group is, in the order the rows have.
   */
  groups?: readonly { key: unknown; count: number }[];
  /**
   * A table's rows in the order of one column, read from the server over all its rows, not the
   * page's. Left out when every row is here already and the view may sort them itself.
   */
  sortBy?: (sort: { column: string; descending: boolean } | undefined) => void;
  /** The order the rows were read in, when `sortBy` set one. */
  sorted?: { column: string; descending: boolean };
  /**
   * Sets the reader's filters by column (#731), which narrow what the page's filters leave. The
   * host keeps them (in the page's address, so a link shares them) and gives them back as
   * `filtered`. Rows that come a page at a time are then filtered by the server, over every row,
   * and `filteredOnServer` says so; rows that are all here are filtered by the view. Left out on
   * a host that keeps none: the view may keep its own.
   */
  filterBy?: (filters: readonly ColumnFilter[]) => void;
  /** The reader's filters by column, as `filterBy` last set them. */
  filtered?: readonly ColumnFilter[];
  /** The rows given are already narrowed by `filtered`, by the server, over every row: the view does not filter them again. */
  filteredOnServer?: boolean;
  /** A read narrowed by the newest `filtered` is on its way: the rows given are from before it. */
  filtering?: boolean;
  /**
   * The rows could not be read under `filtered`, and why, in words. `rows` is empty and `columns` are
   * still given, so that the view keeps its headings and the way to take a filter off.
   */
  filterProblem?: string;
  /**
   * For a reference column: the name of the row each id points to. Under `"<reference>.<column>"`,
   * a column of that row the page's words read (`{clinic.code}`), as text.
   */
  names?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /**
   * Numbers in `json` columns that this answer could not give exactly. Each names the row (its place
   * in `rows`, from 0; always 0 for a record), the column, the path in the value (a JSON Pointer) and
   * the exact number as text. Show that text. Do not save the value back: it would store the rounded
   * number. `more` means that the value has other such numbers, which are not named: `numbers` can
   * then be empty. Left out when there are none.
   */
  roundedNumbers?: readonly RoundedValue[];
}

/** What a widget that reads a summary is given: rows gathered into groups with the values worked out for each. */
export interface SummaryData {
  shape: "summary";
  /** The breakdowns' columns, then the values', as the view should draw them. */
  columns: readonly ColumnInfo[];
  /** The names of the columns that are breakdowns, in order. */
  breakdowns: readonly string[];
  /** The names of the columns that are values, in order. */
  values: readonly string[];
  rows: readonly Record<string, unknown>[];
  /** For a widget that compares: the same values for the period before. */
  previous?: readonly Record<string, unknown>[];
  /**
   * With `previous`: the days it is compared with, both ends. The period before is as long and ends
   * the day before, and a day with no rows is in neither, so pair the two by date and not by place.
   */
  compared?: { from: string; to: string };
  /** The function each value is, by the value's name, when the query is a visual one: what a total of it can be made of. */
  measures?: Readonly<
    Record<string, "count" | "sum" | "avg" | "min" | "max" | "count_distinct" | undefined>
  >;
  /** The period each date breakdown is cut into, by the breakdown's name: what "include periods with nothing" steps by. */
  buckets?: Readonly<Record<string, "day" | "week" | "month" | "quarter" | "year">>;
  /** The days the page's date filter gives the first date breakdown, both ends: where a filled chart begins and ends. */
  span?: { from: string; to: string };
  /**
   * There are more groups than one read gives: these are the first of them, in their order. What
   * goes around the widget says so; a view that adds its rows up is adding up a part.
   */
  cut?: boolean;
  /** For a figure with a trend: its first value over the time it covers, oldest first. `at` is a day. */
  trend?: readonly { at: string; value: number }[];
  /** For a breakdown by a reference column: the name of the row each id points to, by the id. */
  names?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /**
   * For a breakdown by a reference column: the key a link names each row by (a clinic's code), by
   * the id. A group a view hands on (a pressed bar) names the row by it, so a page filter it narrows
   * keeps an address that holds after the rows are made again.
   */
  keys?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

/** A group of a summary as a view hands it on: a reference by its row's key where it has one. */
export function groupOf(
  summary: Pick<SummaryData, "keys">,
  group: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(group)) {
    out[name] =
      value === null || value === undefined
        ? value
        : (summary.keys?.[name]?.[String(value)] ?? value);
  }
  return out;
}

/** What a widget that reads one record is given: its columns and its values. */
export interface RecordData {
  shape: "record";
  columns: readonly ColumnInfo[];
  record: Readonly<Record<string, unknown>> | null;
  /**
   * For a reference column: the name of the row each id points to. Under `"<reference>.<column>"`,
   * a column of that row the page's words read (`{clinic.code}`), as text.
   */
  names?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /**
   * Numbers in `json` columns that this answer could not give exactly. Each names the row (its place
   * in `rows`, from 0; always 0 for a record), the column, the path in the value (a JSON Pointer) and
   * the exact number as text. Show that text. Do not save the value back: it would store the rounded
   * number. `more` means that the value has other such numbers, which are not named: `numbers` can
   * then be empty. Left out when there are none.
   */
  roundedNumbers?: readonly RoundedValue[];
}

/**
 * One step waiting for a decision, or decided. The fields are the step's detail as the server
 * redacted and limited it; `mayDecide` is the server's answer for this viewer, and the buttons
 * are drawn from it, but the server decides again.
 */
export interface ApprovalItem {
  /** Names the step to `decide`: the flow run and the step. Nothing to read into. */
  id: string;
  title: string;
  flow: { path: string; title: string };
  fields: readonly { name: string; label: string; value: unknown }[];
  /** An ISO time. */
  waitingSince: string;
  timesOutAt: string | null;
  mayDecide: boolean;
  /** Who may decide, in words ("the practice-managers group"), or null when anyone holding the permission may. */
  approvers: string | null;
  /**
   * Set on a decided one. `via` is where: the app, the console, the API, MCP, the AI assistant, a
   * link in the mail, or `test` (the starter of a test run). `text` says who and how in one line:
   * "Jane decided via AI assistant", or a service account's "Nightly agent decided".
   */
  decision?: {
    approved: boolean;
    by: string;
    at: string | null;
    comment: string | null;
    via: "app" | "console" | "api" | "mcp" | "assistant" | "email" | "test";
    text: string;
  };
}

/** What a widget that reads approvals is given: the steps of the workspace's flows that wait for a decision. */
export interface ApprovalsData {
  shape: "approvals";
  /** Set when the requests are decided in the console and not here: where, and what it is called. */
  decideIn?: { console: string; name: string };
  waiting: readonly ApprovalItem[];
  decided: readonly ApprovalItem[];
  /** There are more waiting than were sent. */
  more: boolean;
}

/** What a view is given to draw, by the shape its data input declared. */
export type WidgetData = RowsData | SummaryData | RecordData | ApprovalsData;

/**
 * What the frame around every widget draws for it, the same for every widget:
 * the view is only drawn when `ready`, and when `empty` it may draw its own
 * empty state with `message`.
 */
export type WidgetState =
  | { status: "loading" }
  | { status: "ready" }
  | { status: "empty"; message: string }
  | { status: "failed"; message: string }
  | { status: "forbidden"; message: string };

/**
 * A view is drawn inside a CSS container named `cell`, the widget's own box, so it
 * can size what it draws by the room it has (`@[14rem]/cell:…`) rather than by the
 * window's width or a count of columns.
 */
export interface ViewSize {
  /** In cells. */
  w: number;
  h: number;
  /** The page is a phone's width or so: one column. */
  narrow: boolean;
}

/** What raising an event gives. Checked by the host against the event's declaration. */
export type EventPayload =
  { record: string } | { group: Readonly<Record<string, unknown>> } | Record<string, never>;

/**
 * How running an action went. `fields` says what was wrong with what was typed,
 * by field name, for a form to draw beside each field.
 */
export type ActOutcome =
  | { ok: true }
  | { ok: false; cancelled: true }
  | { ok: false; message: string; fields?: Readonly<Record<string, string>> };

/**
 * How deciding went. A refusal says why in the server's words; a `conflict` is someone else
 * having decided it first, and the words say who and what.
 */
export type DecideOutcome =
  | { ok: true; message: string }
  | { ok: false; conflict: true; message: string }
  | { ok: false; conflict?: false; message: string };

/** A value a reference or choice column offers. */
export interface Choice {
  value: string;
  label: string;
  /** How many rows hold it, where the host counted them: a choice filter shows it after the label. */
  count?: number;
}

/**
 * What a column of a data input offers (`choices`): the first of them, at most 50, and `more`
 * when there are others, which a search finds. A plain list of choices is one with no more.
 * `named` names the rows asked for as `chosen`, those the person may read: a chosen row past
 * the first 50 is then shown by its name.
 */
export type Choices = readonly Choice[] & {
  readonly more?: boolean;
  readonly named?: readonly Choice[];
};

/** The props of a widget's view. */
export interface WidgetViewProps<Config = Record<string, unknown>> {
  /** The widget's configuration, with its definition's defaults filled in. */
  config: Config;
  /** Each data input, read, by name. An input not yet read is absent. */
  data: Readonly<Record<string, WidgetData>>;
  /**
   * For a tenant's widget (`x/...`): what the page's read of the data is, so the view can draw
   * its own loading, empty and failed states. Left out: ready. A platform widget is drawn by
   * the frame around it only when ready.
   */
  state?: WidgetState;
  size: ViewSize;
  /** Raises a declared event. The host does what the page says, or nothing. */
  emit: (event: string, payload: EventPayload) => void;
  /** For a tenant's widget (`x/...`): the version the page names. A platform widget has none. */
  version?: string;
  /** Whether the page is being built. A view may draw hints for the builder, never different data. */
  building: boolean;
  /**
   * While building, "View as" a group: an action the group may run is drawn pressable (it still
   * runs nothing here), and one it may not is grayed with the reason, as it will be served.
   */
  viewing?: boolean;
  /** The widget's title, as the page draws it over the view: what a view names its own parts by ("Visits", for a tab strip). */
  title?: string;
  /**
   * Runs an action the widget holds, named by where it is: `on/<event>`, or a config
   * property the definition marks `action` (`config/<property>`) or `actions`
   * (`config/<property>/<index>/action`). The host asks to confirm, runs it on the
   * server, and does what follows (open a page, say something). A form gives what was
   * typed as `inputs`. A table with rows chosen gives their ids as `records`. Absent while building, and on a host that runs no actions.
   */
  act?: (
    at: string,
    given?: {
      record?: string;
      /** Several rows chosen in a table or list: the action runs on each of them. */
      records?: readonly string[];
      inputs?: Readonly<Record<string, unknown>>;
    },
  ) => Promise<ActOutcome>;
  /**
   * Decides a waiting approval of the widget's data, by the item's `id`. The server checks the
   * viewer's own standing and records who decided. Absent while building, and on a host that
   * cannot decide (nothing is then drawn as pressable).
   */
  decide?: (id: string, decision: "approve" | "reject", comment?: string) => Promise<DecideOutcome>;
  /** Reads the widget's data again: when the person comes back from deciding elsewhere. */
  refresh?: () => void;
  /** Whether an action the widget holds may be pressed now, for a row: its `when`, as the host reads it. */
  can?: (at: string, row?: Readonly<Record<string, unknown>>) => boolean;
  /** Why an action can't be pressed now, in the reader's words ("Status is Unpaid"); nothing when it can. */
  why?: (at: string, row?: Readonly<Record<string, unknown>>) => string | undefined;
  /** Closes the side sheet or modal the widget is shown in; absent when it is on a page. */
  close?: () => void;
  /**
   * Tells the host what the view holds that a person typed and that is not saved, in a sentence, or
   * nothing. The host says it if another record takes the view's place. Absent while building.
   */
  unsaved?: (words: string | undefined) => void;
  /** The person looking, where the host knows who: a form starts a field with them. */
  viewer?: { id: string; email?: string; name?: string };
  /** The record whose side sheet or modal is open over the page: a list marks its row. */
  selectedRecord?: string;
  /** Whether the page does something when this event is raised: then the view draws it as pressable. */
  listens?: (event: string) => boolean;
  /** What a reference or choice column of a data input offers, read for whoever is looking. */
  choices?: (
    input: string,
    column: string,
    search: string,
    chosen?: readonly string[],
  ) => Promise<Choices>;
  /**
   * A container's (`role: "container"`): the host's drawing of the widgets placed in it, on
   * its grid; for a container with tabs, of those in `tab`. A view renders what it returns
   * as a child (it is a React node; the contract does not depend on React).
   */
  place?: (tab?: string) => unknown;
  /**
   * The tab of a container with tabs that is open, as the host keeps it (in the address,
   * so a reload and a link keep it), and how to open another.
   */
  tab?: { open: string | undefined; choose: (tab: string) => void };
  /** A filter widget's (`role: "filters"`): what is set now, and how to set it. */
  filters?: FilterHost;
  /**
   * For a table: the order of its columns that the person looking keeps (#731), and how to keep
   * another. `order` is by column name, and is left out when they keep none; `set(undefined)`
   * goes back to the author's order. Absent on a host that keeps none, and in a frame.
   */
  columns?: {
    order: readonly string[] | undefined;
    set: (order: readonly string[] | undefined) => void;
  };
}

/** What a filter widget is given: the page's values of its filters, and a way to change them. */
export interface FilterHost {
  /** The value of each filter, by name, as the reader set it or as it starts. */
  values: Readonly<Record<string, unknown>>;
  /** Sets one filter. Every widget it narrows is read again. `undefined` puts it back to how it starts. */
  set: (name: string, value: unknown) => void;
  /** Puts every filter of this widget back to how it starts. */
  reset: () => void;
  /**
   * What a choice filter offers when it names the column its values come from, read for whoever
   * is looking, each with how many rows hold it under the page's other filters as they are set now.
   */
  options?: (name: string, search: string) => Promise<readonly Choice[]>;
  /**
   * How a number filter is typed, by its name: as the columns it narrows are shown, such as dollars
   * for a column kept in cents. The value stays the number the column keeps. A filter left out is a
   * plain number. `"reading"` until its format is known, and `"failed"` when that could not be read:
   * a number typed then could be misread.
   */
  formats?: Readonly<Record<string, ValueFormat | "reading" | "failed">>;
  /** Reads the formats again, after they could not be read. */
  retryFormats?: () => void;
}

/** What the inspector writes as a measure, a breakdown and a condition. The manifest checks them. */
export const MEASURE_FUNCTIONS = ["count", "count_distinct", "sum", "avg", "min", "max"] as const;
/** How long the periods are when a summary is broken down by a date or a time. */
export const BREAKDOWN_CADENCES = ["day", "week", "month", "quarter", "year"] as const;

/** What a measure is called in a sentence: "Sum of Total". */
export const MEASURE_WORDS: Record<(typeof MEASURE_FUNCTIONS)[number], string> = {
  count: "Count",
  count_distinct: "Count of different",
  sum: "Sum",
  avg: "Average",
  min: "Smallest",
  max: "Largest",
};

/** What each of the breakdown periods is called, as a title. */
export const CADENCE_WORDS: Record<(typeof BREAKDOWN_CADENCES)[number], string> = {
  day: "Daily",
  week: "Weekly",
  month: "Monthly",
  quarter: "Quarterly",
  year: "Yearly",
};

// ---------------------------------------------------------------------------
// Shared by every pack: how a number is written, and the setting that says so.

/** How a number is written. Money kept in cents is shown with `minorUnits`. */
export interface ValueFormat {
  style: "number" | "currency" | "percent";
  /** ISO 4217, for `currency`. Default `USD`. */
  currency?: string;
  minorUnits?: boolean;
  decimals?: number;
  /** `compact` writes 43,120 as 43.1K. */
  notation?: "compact";
  /** `false` writes 43120, not 43,120 (the picker's "Plain"). */
  grouping?: false;
}

/** The JSON Schema of a `format` setting. A pack spreads it into its config with an `x-volvel` hint. */
export const FORMAT_SCHEMA = {
  type: "object",
  properties: {
    style: { enum: ["number", "currency", "percent"] },
    currency: { type: "string", pattern: "^[A-Z]{3}$" },
    minorUnits: { type: "boolean" },
    decimals: { type: "integer", minimum: 0, maximum: 6 },
    notation: { enum: ["compact"] },
    grouping: { const: false },
  },
  required: ["style"],
  additionalProperties: false,
} as const;

/** A number from a value: totals can arrive as text, from the database's exact numbers. */
export function numberOf(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

/** A count as the reader writes it: 1,204 in the US, 1.204 in Germany. */
export function countText(count: number): string {
  try {
    return count.toLocaleString(readerLocale());
  } catch {
    return count.toLocaleString("en-US");
  }
}

/**
 * `12.5%`, `$1,234.56`, `1,204`, as the reader's locale writes them (US English where it is
 * not known): `1.234,56 €` in German. Undefined for a value that is not a number.
 * `locale` is the reader's, the browser's when left out.
 */
export function formatValue(
  value: unknown,
  format: ValueFormat | undefined,
  locale?: string,
): string | undefined {
  const where = usableLocale(locale);
  const found = numberOf(value);
  if (found === undefined) return undefined;
  const scaled = format?.minorUnits ? found / 100 : found;
  const options: Intl.NumberFormatOptions =
    format?.style === "currency"
      ? { style: "currency", currency: format.currency ?? "USD" }
      : format?.style === "percent"
        ? { style: "percent", maximumFractionDigits: 1 }
        : { maximumFractionDigits: 2 };
  if (format?.grouping === false) options.useGrouping = false;
  if (format?.notation === "compact") {
    options.notation = "compact";
    options.maximumFractionDigits = 1;
  }
  if (format?.decimals !== undefined) {
    options.minimumFractionDigits = format.decimals;
    options.maximumFractionDigits = format.decimals;
  }
  try {
    // The boards write a short number in lower case: $43.1k.
    const written = new Intl.NumberFormat(where, options).format(scaled);
    return where.startsWith("en")
      ? written.replace(
          /(\d)([KMBT])$/,
          (_, digit: string, unit: string) => digit + unit.toLowerCase(),
        )
      : written;
  } catch {
    // A currency code the runtime does not know: the number, and the code after it.
    return `${new Intl.NumberFormat(where, { maximumFractionDigits: 2 }).format(scaled)} ${format?.currency ?? ""}`.trim();
  }
}

/** A number as a person reads it; anything else as it is, and nothing as a dash. */
export function formatNumber(value: unknown, format?: ValueFormat, locale?: string): string {
  const written = formatValue(value, format, locale);
  if (written !== undefined) return written;
  return value === null || value === undefined ? "—" : String(value);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * A day as the boards write it: "Nov 20", and "Nov 20, 2025" when it is not this year. The one
 * way every widget and every drawer says a date; `undefined` for text that is not a day.
 */
export function formatDay(value: unknown, now: Date = new Date()): string | undefined {
  if (typeof value !== "string") return undefined;
  const found = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(value);
  const month = found ? MONTHS[Number(found[2]) - 1] : undefined;
  if (!found || month === undefined) return undefined;
  const day = Number(found[3]);
  return Number(found[1]) === now.getFullYear()
    ? `${month} ${day}`
    : `${month} ${day}, ${found[1]}`;
}

/**
 * A moment as the reader's own clock reads it: "Dec 3, 6:20 PM", or "Dec 3" without the time, and
 * the year when it is not this one. The one way a cell and a confirmation say a timestamp, so
 * they never name different days; `undefined` for text that is not a moment.
 */
export function formatMoment(
  value: unknown,
  withTime = true,
  now: Date = new Date(),
): string | undefined {
  if (typeof value !== "string") return undefined;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return undefined;
  return at.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
  });
}

/** A stored word as a chip reads it: "no_show" is "No show", "paid" is "Paid". */
export function sentenceCase(value: string): string {
  const spaced = value.replace(/_+/g, " ").trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * What a choice value is called: the label its table gives it, else the value with a first-letter
 * capital. For choice columns and badges only: free text (a clinic's name) is drawn as it is.
 */
export function choiceWords(
  column: { values?: readonly { value: string; label?: string }[] } | undefined,
  value: unknown,
): string {
  const found = column?.values?.find((one) => one.value === value);
  return found?.label ?? sentenceCase(String(value));
}

/**
 * A pack as a page renderer takes it: its definitions, and a view for each.
 * `View` is the renderer's component type (React's, for the platform's own).
 */
export interface WidgetPack<View = unknown> {
  definitions: readonly WidgetDefinition[];
  views: Readonly<Record<string, View>>;
}

export * from "./columns.js";
export type { RoundedNumber, RoundedValue } from "./json.js";
export { readerLocale } from "./locale.js";
export * from "./money.js";
export * from "./units.js";
