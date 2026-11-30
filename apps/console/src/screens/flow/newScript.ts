import { putDraft } from "../../kit/draftApi.ts";
import { NEW_BODY } from "../Authoring.tsx";

/**
 * The code of a script made from a flow's picker. Its input is the schema in the script's
 * settings (the draft has no `schemaSource`), so the code does not declare one: what the step
 * receives is described where the editor shows it, and the code reads it as it comes.
 */
export const STEP_SCRIPT = `import type { ScriptContext } from "@volvel/sdk";

/**
 * What the flow's step gives this script is described by the input schema in its settings, not
 * here. Change the schema there; the code reads the values as they come.
 */
export default async function (given: Record<string, unknown>, ctx: ScriptContext) {
  ctx.log.info("The step ran", { given });
  return { ok: true };
}
`;

/**
 * Makes a script draft at `path` whose input is `input`: the JSON Schema of what the step in
 * front of it gives. A path that is taken is refused by the server, never overwritten.
 */
export function makeScriptDraft(root: string, path: string, input: Record<string, unknown>) {
  return putDraft(
    root,
    path,
    {
      kind: "script",
      schemaVersion: 1,
      body: {
        ...NEW_BODY,
        input,
        source: { language: "typescript", code: STEP_SCRIPT },
      } as unknown as Record<string, unknown>,
    },
    { create: true },
  );
}
