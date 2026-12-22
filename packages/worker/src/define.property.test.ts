import {
  type BundleManifest,
  parseResourceFiles,
  platformKinds,
  renderResourceFiles,
  withFieldOrder,
} from "@volvel/manifest";
import { anyManifest, asJson, fc, PROPERTY_TIMEOUT, runs, sound } from "@volvel/manifest/testing";
import * as sdk from "@volvel/sdk";
import { describe, expect, test } from "vitest";

type Define = (options: never) => sdk.ResourceDefinition;

/**
 * The `define*` of each kind whose options are its file's body (#657). A script, a connector, a
 * trigger source, a widget and a code model are made from code, and a table's columns and an
 * event's payload from the SDK's own builders: `define-parity.test.ts` has those.
 */
const DEFINES: Record<string, Define> = {
  binding: sdk.defineBinding,
  connection: sdk.defineConnection,
  connection_group: sdk.defineConnectionGroup,
  dashboard: sdk.defineDashboard,
  data_source: sdk.defineDataSource,
  flow: sdk.defineFlow,
  interface: sdk.defineInterface,
  model: sdk.defineModel,
  query: sdk.defineQuery,
  role: sdk.defineRole,
  schedule: sdk.defineSchedule,
  theme: sdk.defineTheme,
  trigger: sdk.defineForm,
  variable: sdk.defineVariable,
};
/** The kinds whose body has the title, which is then not said beside it. */
const TITLED = new Set(["dashboard", "interface"]);
const TRIGGERS: Record<string, Define> = {
  webhook: sdk.defineWebhook,
  event: sdk.defineEventTrigger,
  form: sdk.defineForm,
};

interface Edge {
  from: string;
  to: string;
  error?: boolean;
  output?: string;
}

/** A resource as its `define*` takes it. */
function defined(manifest: BundleManifest): sdk.ResourceDefinition {
  const { kind, path, key, title } = manifest;
  const { type, ...rest } = manifest.body as Record<string, unknown>;
  const body = kind === "trigger" ? rest : { ...(manifest.body as object) };
  const options = {
    path,
    ...(key === undefined ? {} : { key }),
    ...(title === undefined ? {} : { title }),
    ...body,
  };
  if (kind === "flow") {
    const edges = (options as unknown as { edges: Edge[] }).edges;
    Object.assign(options, {
      edges: edges.map(({ from, to, output, error }) => [from, to, { when: output, error }]),
    });
  }
  const define = kind === "trigger" ? TRIGGERS[String(type)] : DEFINES[kind];
  return (define as Define)(options as never);
}

const resourceOf = (kind: string) =>
  anyManifest(kind)
    .filter(sound)
    .filter((one) => {
      const body = one.body as Record<string, unknown>;
      if (kind === "model") return body.language === undefined;
      if (kind === "trigger") return String(body.type) in TRIGGERS;
      return true;
    })
    .map((one) => {
      const body = one.body as Record<string, unknown>;
      // An edge that is not for errors is written without `error`, never with `false`.
      for (const edge of (body.edges ?? []) as Edge[]) if (edge.error === false) delete edge.error;
      if (!TITLED.has(kind) && body.type !== "form") return one;
      const { title: _title, ...rest } = one;
      return rest as BundleManifest;
    });

describe("a define* and the same resource as a file give the same manifest", () => {
  test.each(Object.keys(DEFINES))(
    "%s",
    (kind) =>
      fc.assert(
        fc.property(resourceOf(kind), (one) => {
          const [file] = parseResourceFiles(renderResourceFiles([one], platformKinds)).manifests;
          const {
            source: _source,
            ownership: _by,
            ...read
          } = file as BundleManifest & { source?: unknown };
          const { ownership: _code, ...made } = asJson(defined(one).toManifest("example"));
          // A build writes down the order of a schema's fields (`x-order`), whichever they came from.
          expect(withFieldOrder(made)).toEqual(withFieldOrder(read));
        }),
        runs(30),
      ),
    PROPERTY_TIMEOUT,
  );
});
