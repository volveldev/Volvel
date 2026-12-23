/** What the composer holds for each conversation, kept for the tab's life (POLISH-006). */
export const draftKey = (tenantId: string, conversation: string | undefined) =>
  `vx.assistant.draft:${tenantId}:${conversation ?? "new"}`;

export function readDraft(key: string): string {
  try {
    return sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function writeDraft(key: string, text: string) {
  try {
    if (text === "") sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, text);
  } catch {
    // Without the tab's storage the panel still works; the words are only not kept over a reload.
  }
}

/**
 * A new chat got its ID: what was typed since its first message was sent belongs to it, and not to
 * the next new chat (#1056). Called before the panel shows the chat, which reads its words then.
 */
export function moveNewDraft(tenantId: string, conversation: string) {
  const from = draftKey(tenantId, undefined);
  const words = readDraft(from);
  if (words === "") return;
  writeDraft(draftKey(tenantId, conversation), words);
  writeDraft(from, "");
}
