import { useLoadOf } from "../api.ts";

/** What `GET /tenants/:t/assistant` says (#260): whether the person may use the assistant now. */
export type AssistantState =
  | { state: "ready"; auto?: boolean; capped?: string }
  | { state: "off"; offBy?: "instance" | "operator" | "tenant" }
  | { state: "not_set_up" }
  | { state: "no_permission"; readChats?: true };

export interface AssistantAccess {
  /**
   * Whether the person holds `assistant:write` in this tenant, which no wildcard gives (owner
   * decision 5): the header's button, the slot's tab, the palette's and the menu's entries and the
   * key are drawn only then. Not while it is being asked, nor when it cannot be read. Also for
   * someone who keeps `assistant:read` alone (explicit too): they reach their past chats, to read,
   * rename and delete them, but cannot send (#269).
   */
  may: boolean;
  /** The answer, once it is in. */
  state: AssistantState | undefined;
  loading: boolean;
  /** Asks again: after a refusal says the assistant or the person's access changed. */
  reload: () => Promise<void>;
}

/**
 * Whether the person may use the assistant in this tenant. One read, shared by the shell and the
 * slot, and asked again after any write in the tenant, which is how a change to the person's roles
 * reaches it. With no tenant (the instance's and the account's screens) there is no assistant.
 */
export function useAssistantAccess(tenantId: string | undefined): AssistantAccess {
  const read = useLoadOf<AssistantState>(tenantId ? `/tenants/${tenantId}/assistant` : null);
  const state = read.error ? undefined : read.data;
  return {
    may: state !== undefined && (state.state !== "no_permission" || state.readChats === true),
    state,
    loading: read.loading,
    reload: read.reload,
  };
}
