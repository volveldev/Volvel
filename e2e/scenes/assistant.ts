import type { Scene } from "./scene.ts";

/**
 * The scenes of the area "assistant"'s pictures (packages/docs/shots/assistant.mjs), by the name
 * a shot's `setup` gives. They are Fernhill as the seed leaves it, with the assistant on and the
 * scripted provider (`examples/fernhill/setup/assistant-scripts/fernhill.json`) answering: nothing
 * is added or changed.
 */
type Fernhill = { id: string; workspaces: Record<string, string> };

const fernhillAt =
  (where: (fernhill: Fernhill) => string): Scene =>
  async ({ fernhill }) => {
    if (!fernhill) throw new Error("the assistant's pictures need Fernhill, seeded");
    const assistant = await fernhill.call("GET", `/tenants/${fernhill.id}/assistant`);
    if (assistant?.state !== "ready")
      throw new Error(
        "the assistant's pictures need it on in Fernhill: the instance needs ASSISTANT_SCRIPTS_DIR (see release.yml)",
      );
    return { at: where(fernhill) };
  };

export const scenes: Record<string, Scene> = {
  // The tenant itself: the AI assistant screen is at `/t/<tenant>/assistant`.
  "assistant-settings": fernhillAt((fernhill) => `/t/${fernhill.id}`),
  // Fernhill's Sandbox, where the assistant is asked beside the work.
  "assistant-sandbox": fernhillAt(
    (fernhill) => `/t/${fernhill.id}/workspaces/${fernhill.workspaces.sandbox}`,
  ),
};
