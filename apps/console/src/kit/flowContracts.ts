import { useMemo } from "react";
import { type Loaded, useLoad } from "../api.ts";

/** A JSON Schema. */
export type JsonSchema = Record<string, unknown>;

interface InState {
  /** A change waits to be deployed. */
  draft: boolean;
  /** A version of it runs here. */
  deployed: boolean;
}

export interface NodeLook {
  label: string;
  icon?: string;
  category?: string;
  takes?: string[];
}

/** What the flow editor may choose from, as `GET <workspace>/flow-contracts` answers it. */
export interface FlowContracts {
  scripts: (InState & {
    path: string;
    description: string;
    input: JsonSchema;
    output: JsonSchema;
    node: NodeLook | null;
    uses: {
      connections: string[];
      connectionGroups: string[];
      secrets: string[];
      variables: string[];
      events: string[];
      tables: string[];
      sources: string[];
    };
  })[];
  /** Core nodes the workspace has no script for yet. */
  coreNodes: {
    path: string;
    description: string;
    input: JsonSchema;
    output: JsonSchema;
    node: NodeLook;
  }[];
  events: (InState & {
    name: string;
    description: string;
    payload: JsonSchema;
    source: "workspace" | "platform";
  })[];
  flows: (InState & {
    path: string;
    description: string;
    starts: string[];
    input: JsonSchema | null;
    output: JsonSchema | null;
  })[];
  tables: (InState & {
    path: string;
    description: string;
    columns: {
      name: string;
      type: string;
      required: boolean;
      description: string;
      values?: string[];
      references?: string;
    }[];
    row: JsonSchema;
  })[];
  groups: { key: string; name: string }[];
  roles: { name: string }[];
  connections: (InState & { path: string; connector: string; description: string })[];
  /** Parts left empty because the caller may not see them. */
  withheld: ("events" | "flows" | "tables" | "connections" | "groups" | "roles")[];
}

/** The path of the read, from the workspace's path as `useCatalog` takes it. */
export const flowContractsPath = (root: string) => `${root}/flow-contracts`;

/**
 * The workspace's flow contracts, read once for every screen that asks (the page's cache shares a
 * path's request). Any write under the tenant, a draft's save included, has it asked again.
 */
export function useFlowContracts(root: string | null): Loaded<FlowContracts> {
  return useLoad<FlowContracts>(root === null ? null : flowContractsPath(root));
}

/** The contracts by path or name, for the lookups a completion makes on every keystroke. */
export function useContractIndex(contracts: FlowContracts | undefined) {
  return useMemo(
    () => ({
      script: new Map((contracts?.scripts ?? []).map((one) => [one.path, one])),
      flow: new Map((contracts?.flows ?? []).map((one) => [one.path, one])),
      table: new Map((contracts?.tables ?? []).map((one) => [one.path, one])),
      event: new Map((contracts?.events ?? []).map((one) => [one.name, one])),
    }),
    [contracts],
  );
}
