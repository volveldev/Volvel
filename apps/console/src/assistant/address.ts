import { useEffect, useRef } from "react";
import { getSlot, openAssistant, useHelp } from "../help/store.ts";
import { useQueryValue } from "../router.tsx";

/** The address's name for the assistant's conversation. */
export const ASSISTANT_PARAM = "assistant";

/**
 * Keeps the assistant in the address (#268, POLISH-006): `?assistant=<id>` opens the slot on that
 * conversation and `?assistant=` on a new chat; while the assistant shows, the address says which
 * conversation it is (replaced, not pushed), so a reload or a copied link opens the same one; and
 * closing the slot, or showing the help, takes it out. Screens with no tenant have no assistant,
 * and leave the address alone.
 */
export function useAssistantInAddress(tenantId: string | undefined) {
  const [asked, setAsked] = useQueryValue(ASSISTANT_PARAM);
  const slot = useHelp();
  // The address last acted on, so that the address the slot itself wrote is not read as a request.
  const handled = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: run again as the slot changes, read as it is now
  useEffect(() => {
    if (!tenantId) return;
    // The slot as it is now, which a reload may have put back since this render (#386): an address
    // that asks for what it already shows is not a request to open it again.
    const now = getSlot();
    const showing = now.open && now.tab === "assistant" ? (now.conversation ?? "") : null;
    if (asked !== null && asked !== handled.current && asked !== showing) {
      handled.current = asked;
      openAssistant(asked === "" ? null : asked);
      return;
    }
    handled.current = asked;
    if (showing !== asked) setAsked(showing);
  }, [tenantId, asked, setAsked, slot.open, slot.tab, slot.conversation]);
}
