import { Notice } from "@volvel/ui";
import type { ReactNode } from "react";
import { useLoad } from "../api.ts";
import { Link } from "../router.tsx";
import { Breakable } from "./Truncate.tsx";

/** The console address of a workspace from its API address: `/tenants/t/workspaces/w` → `/t/t/workspaces/w`. */
export const consoleLink = (root: string) => root.replace(/^\/tenants\//, "/t/");

/** The kinds of resource the resources editor makes and changes: the ones that are settings, with no code. */
export const EDITED_KINDS = [
  "connection",
  "connection_group",
  "variable",
  "event",
  "schedule",
  "trigger",
  "data_source",
] as const;
export type EditedKind = (typeof EDITED_KINDS)[number];
export const isEditedKind = (kind: string): kind is EditedKind =>
  (EDITED_KINDS as readonly string[]).includes(kind);

/** The folder page of a folder (#766, decision 0031 section 10): `…/resources/f/<folder>`. */
export const folderHref = (link: string, path: string) => `${link}/resources/f/${encodeURI(path)}`;

/**
 * Where a thing lives in the console, by its kind and path: the page that is
 * its home. Every path, name and version shown anywhere links here.
 */
export function objectHref(link: string, kind: string, path: string): string {
  const at = encodeURI(path);
  switch (kind) {
    case "script":
      return `${link}/scripts/${at}`;
    case "flow":
      return `${link}/flows/${at}`;
    case "connection":
      return `${link}/connections/${at}`;
    case "variable":
      return `${link}/variables/${at}`;
    case "secret":
      return `${link}/secrets/${at}`;
    case "event":
      return `${link}/events/${at}`;
    case "table":
      return `${link}/tables/${at}`;
    case "interface":
      return `${link}/screens/${at}`;
    case "app":
      return `${link}/apps`;
    case "connection_group":
      return `${link}/connections`;
    // The workspace's own settings are where its default alert is set.
    case "workspace":
      return `${link}/alerts`;
    case "trigger":
    case "schedule":
      return `${link}/triggers?trigger=${encodeURIComponent(path)}`;
    case "connector":
    case "trigger_source":
      return `${link}/extensions/${kind}/edit/${at}`;
    case "query":
      return `${link}/queries?query=${encodeURIComponent(path)}`;
    case "data_source":
      return `${link}/sources/${at}`;
    // A model opens in its editor: the model and the table it builds are one thing.
    case "model":
      return `${link}/pipelines/edit/${at}`;
    // A pipeline opens its page (decision 0028). So does its file from before 0.13.
    case "pipeline":
      return `${link}/pipelines/p/${at}`;
    // A folder's file (decision 0031), at `<folder>/folder`, opens its folder's page.
    case "folder":
      return folderHref(link, path.replace(/\/folder$/, ""));
    case "doc":
      return `${link}/docs/${at}`;
    // A dashboard the workspace keeps opens by its path, as its draft has no ID.
    case "dashboard":
      return `${link}/dashboards/at/${at}`;
    default:
      // Only the kinds the editor makes have an editor. The rest are found in the list of resources.
      return isEditedKind(kind) ? `${link}/resources/edit/${kind}/${at}` : `${link}/resources`;
  }
}

/** Whether a kind has a page of its own to go to, and not only the list of resources. */
export const hasHome = (kind: string) => !objectHref("", kind, "x").endsWith("/resources");

/**
 * A trigger as the Triggers screen and runs name it: its path, and the node
 * for one inside a flow (`path#node`). A link to one carries this, so that
 * Triggers opens with it chosen.
 */
export const triggerKey = (trigger: { path: string; node?: string | null }) =>
  trigger.node ? `${trigger.path}#${trigger.node}` : trigger.path;

/** A thing's name, as a link to its home. */
export function ObjectLink({
  link,
  kind,
  path,
  children,
  className = "font-mono text-code",
}: {
  link: string;
  kind: string;
  path: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    // A path wraps after its slashes and a name after its underscores, never inside a word (#876).
    <Link to={objectHref(link, kind, path)} className={className}>
      {children ?? <Breakable>{path}</Breakable>}
    </Link>
  );
}

/** "Script", "Flow", "Schedule" … for a kind's name in a list. */
export const kindName = (kind: string) =>
  `${kind[0]?.toUpperCase() ?? ""}${kind.slice(1).replaceAll("_", " ")}`;

interface WorkspaceRef {
  id: string;
  name: string;
  type: "dev" | "production";
  linkedWorkspaceId?: string | null;
}

/**
 * Where code for this workspace is written: itself when it is a dev workspace,
 * or the dev workspace that promotes to it. Its console address and name.
 */
export function useDevWorkspace(
  root: string,
): { id: string; name: string; link: string; here: boolean } | undefined {
  const tenantRoot = root.split("/workspaces/")[0] as string;
  const here = useLoad<WorkspaceRef>(root);
  const all = useLoad<{ items: WorkspaceRef[] }>(
    here.data && here.data.type !== "dev" ? `${tenantRoot}/workspaces` : null,
  );
  const dev =
    here.data?.type === "dev"
      ? here.data
      : all.data?.items.find(
          (one) => one.type === "dev" && one.linkedWorkspaceId === here.data?.id,
        );
  if (!here.data || !dev) return undefined;
  return {
    id: dev.id,
    name: dev.name,
    link: `${consoleLink(tenantRoot)}/workspaces/${dev.id}`,
    here: dev.id === here.data.id,
  };
}

/**
 * Said on a production workspace's editor: what is shown is changed in dev and
 * reaches here by promotion. Links to the same thing in the dev workspace.
 */
export function ProductionNotice({
  root,
  noun,
  edit,
}: {
  root: string;
  /** "Code", "Flows", "Resources". */
  noun: string;
  /** The same thing's address inside a workspace: `scripts/edit/orders/sync`. */
  edit?: string | undefined;
}) {
  const dev = useDevWorkspace(root);
  return (
    <Notice
      tone="attention"
      action={
        dev && !dev.here ? (
          <Link to={`${dev.link}/${edit ?? ""}`} className="text-meta font-medium">
            {edit ? `Edit it in ${dev.name}` : `Go to ${dev.name}`}
          </Link>
        ) : undefined
      }
    >
      This is a production workspace. {noun} {noun.endsWith("s") ? "are" : "is"} changed in{" "}
      {dev && !dev.here ? dev.name : "a dev workspace"} and reach
      {noun.endsWith("s") ? "" : "es"} production by promotion.
    </Notice>
  );
}

/**
 * An item's own name in a folder list: the last part of its path, as the folder row above says the
 * rest (F14, #858). The whole path is its tooltip.
 */
export function OwnName({ path }: { path: string }) {
  const own = path.slice(path.lastIndexOf("/") + 1);
  return <span {...(own !== path ? { title: path } : {})}>{own}</span>;
}
