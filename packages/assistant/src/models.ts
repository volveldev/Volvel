/**
 * The models a tenant admin chooses from (#355), from what an adapter's `listModels` read: the
 * one place every provider's list is put in order for the picker.
 */
import type { ModelInfo } from "./adapter.js";

/**
 * The models to offer, from a provider's list:
 *
 * - only those that can chat, and the one already `chosen` whatever it is, so a saved model is
 *   never shown as one the key can no longer use;
 * - the suggested one first, then the rest in the provider's order;
 * - a name the list gives more than one model said with its id, "Nano Banana Pro
 *   (gemini-3-pro-image-preview)", so two entries never read alike.
 */
export function pickerModels(models: readonly ModelInfo[], chosen?: string | null): ModelInfo[] {
  const kept = models.filter((one) => one.chat !== false || one.id === chosen);
  const ordered = [...kept.filter((one) => one.suggested), ...kept.filter((one) => !one.suggested)];
  const count = new Map<string, number>();
  for (const one of ordered) count.set(one.name, (count.get(one.name) ?? 0) + 1);
  return ordered.map(({ chat: _chat, ...one }) => ({
    ...one,
    name:
      (count.get(one.name) ?? 0) > 1 && one.name !== one.id ? `${one.name} (${one.id})` : one.name,
  }));
}
