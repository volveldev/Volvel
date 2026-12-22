import * as fuzzy from "@volvel/markup/fuzzy";
import { Button, IconButton, Notice, Skeleton } from "@volvel/ui";
import { Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { type ApiError, api, invalidatePrefix } from "../api.ts";
import { ask, failureText, notify } from "../ask.tsx";
import { openAssistant, useHelp } from "../help/store.ts";
import { type TokensUsed, tokensUsed } from "../kit/format.ts";
import { useSameList } from "../kit/paged.tsx";
import { Time } from "../kit/Time.tsx";
import { RenameField } from "../screens/builder/BuilderHeader.tsx";
import { forgetReplies, type ReplyState, useReplies } from "./attention.ts";
import { ReplyDot } from "./ReplyDot.tsx";

const TITLE_MAX = 80;
const PAGE = 20;

interface Item {
  id: string;
  title: string | null;
  workspace: { id: string; slug: string; name: string } | null;
  createdAt: string;
  lastMessageAt: string;
  /** What the conversation used, in the words of Usage this month (#463). */
  tokens: TokensUsed;
  /** A reply is being written in it on the instance (#725). */
  replying?: boolean;
  /** A change or a question waits on the person. */
  waiting?: boolean;
  /** Its latest reply ended and the person has not seen it. */
  unseen?: "ready" | "waiting" | null;
}

interface Page {
  items: Item[];
  nextCursor: string | null;
  keptDays: number;
}

const titleOf = (item: Item) => item.title ?? "New chat";

/** What the list says of a chat's reply (#725), beside its dot. */
const STATE_WORDS: Record<ReplyState, string> = {
  writing: "Writing a reply…",
  ready: "Reply ready",
  waiting: "Waiting for you",
};

/** How long the tenant keeps a chat: from its last message, as the retention sweep counts it. */
export function keptWords(days: number | undefined): string | null {
  if (days === undefined) return null;
  return `Chats are kept for ${days} ${days === 1 ? "day" : "days"} after their last message.`;
}

/**
 * The panel's "Chats" view: the person's past chats, newest first, to open, rename and delete.
 * Reading, renaming and deleting need only `assistant:read`; a new chat needs more, so
 * `readOnly` hides that one control.
 */
export function AssistantChats({
  tenantId,
  readOnly,
  onBack,
}: {
  tenantId: string;
  readOnly: boolean;
  onBack: () => void;
}) {
  const base = `/tenants/${tenantId}/assistant/conversations`;
  const { conversation: open } = useHelp();
  const [items, setItems] = useState<Item[] | undefined>(undefined);
  const [next, setNext] = useState<string | null>(null);
  const [firstRead, setFirstRead] = useState(0);
  const [kept, setKept] = useState<number | undefined>(undefined);
  const [failure, setFailure] = useState<ApiError | undefined>(undefined);
  const [more, setMore] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; error?: string } | null>(null);
  const [said, setSaid] = useState("");
  const [busyAll, setBusyAll] = useState(false);
  const saving = useRef(false);

  const load = useCallback(async () => {
    setFailure(undefined);
    try {
      const page = await api.get<Page>(`${base}?limit=${PAGE}`);
      setItems(page.items);
      setFirstRead((count) => count + 1);
      setNext(page.nextCursor);
      setKept(page.keptDays);
    } catch (error) {
      setFailure(error as ApiError);
    }
  }, [base]);

  // What this tab knows of replies, newer than the list: a reply that ends reads the list again.
  const replies = useReplies();
  const writing = replies.items
    .filter((one) => one.state === "writing")
    .map((one) => one.id)
    .join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: a reply that began or ended is the reason to read the list again
  useEffect(() => {
    void load();
  }, [load, writing]);
  const stateOf = (item: Item): ReplyState | undefined => {
    const known = replies.items.find((one) => one.id === item.id)?.state;
    if (known === "writing" || item.replying) return "writing";
    if (known === "waiting" || item.waiting) return "waiting";
    if (known === "ready" || item.unseen === "ready") return "ready";
    return undefined;
  };

  // Counted with each first page: a page that follows an earlier one is not added to this one.
  const asked = useSameList(firstRead);
  const loadMore = async () => {
    if (!next) return;
    const same = asked();
    setMore({ busy: true });
    try {
      const page = await api.get<Page>(`${base}?limit=${PAGE}&cursor=${encodeURIComponent(next)}`);
      if (!same()) return setMore({ busy: false });
      setItems((now) => [
        ...(now ?? []),
        ...page.items.filter((item) => !(now ?? []).some((had) => had.id === item.id)),
      ]);
      setNext(page.nextCursor);
      setMore({ busy: false });
    } catch (error) {
      setMore({ busy: false, error: failureText(error) });
    }
  };

  const rename = async (item: Item, title: string | undefined) => {
    if (title === undefined) {
      setRenaming(null);
      return;
    }
    if (saving.current) return;
    saving.current = true;
    try {
      await api.patch(`${base}/${item.id}`, { title });
      setItems((now) => now?.map((had) => (had.id === item.id ? { ...had, title } : had)));
      setRenaming(null);
      invalidatePrefix(base);
    } catch (error) {
      setRenaming({ id: item.id, error: failureText(error) });
    } finally {
      saving.current = false;
    }
  };

  const remove = async (item: Item) => {
    const sure = await ask.confirm({
      title: "Delete this chat? It is removed for good.",
      text: `"${titleOf(item)}" and its messages are deleted. This cannot be undone.`,
      action: "Delete chat",
      danger: true,
    });
    if (!sure) return;
    try {
      await api.delete(`${base}/${item.id}`);
    } catch (error) {
      notify.error(error);
      return;
    }
    setItems((now) => now?.filter((had) => had.id !== item.id));
    forgetReplies(item.id);
    setSaid(`Deleted ${titleOf(item)}.`);
    invalidatePrefix(base);
    if (open === item.id) openAssistant(null);
  };

  const removeAll = async () => {
    const count = items?.length ?? 0;
    const sure = await ask.confirm({
      title: next
        ? "Delete all your chats? They are removed for good."
        : `Delete all ${count} of your chats? They are removed for good.`,
      text: "Every chat of yours and its messages is deleted. This cannot be undone.",
      action: next ? "Delete all my chats" : `Delete all ${count}`,
      danger: true,
    });
    if (!sure) return;
    setBusyAll(true);
    try {
      await api.delete(base);
    } catch (error) {
      notify.error(error);
      setBusyAll(false);
      return;
    }
    setBusyAll(false);
    setItems([]);
    setNext(null);
    forgetReplies();
    setSaid("Deleted all your chats.");
    invalidatePrefix(base);
    openAssistant(null);
  };

  const choose = (id: string | null) => {
    openAssistant(id);
    onBack();
  };

  // Escape leaves the view, unless a rename field took it, or a dialog, which sits outside this view's DOM.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      event.currentTarget.contains(event.target as Node)
    ) {
      // Back to the chat, and no further: the slot's own Escape would close the whole panel.
      event.preventDefault();
      event.stopPropagation();
      onBack();
    }
  };

  const shown = fuzzy.filter(query, items ?? [], [titleOf]);
  const retention = keptWords(kept);

  const list = () => {
    if (failure && items === undefined) {
      return (
        <Notice
          tone="danger"
          action={
            <Button size="small" onClick={() => void load()}>
              Retry
            </Button>
          }
        >
          Your chats could not be loaded. {failure.message}
        </Notice>
      );
    }
    if (items === undefined) return <Skeleton lines={4} label="Loading your chats" />;
    if (items.length === 0) {
      return <p className="m-0 text-ink-muted">Your chats will be listed here.</p>;
    }
    return (
      <>
        {shown.length === 0 ? (
          <div className="flex flex-wrap items-center gap-2 text-ink-muted">
            <p className="m-0 min-w-0 break-words">
              No chat's title has '{query.trim()}'.
              {next ? " Only the chats loaded so far were searched." : ""}
            </p>
            <Button size="small" onClick={() => setQuery("")}>
              Clear search
            </Button>
          </div>
        ) : (
          <ul aria-label="Your chats" className="m-0 flex list-none flex-col gap-1 p-0">
            {shown.map((item) => (
              <li key={item.id} className="flex min-w-0 items-center gap-1">
                {renaming?.id === item.id ? (
                  <RenameField
                    title={item.title ?? ""}
                    label={`Title of ${titleOf(item)}`}
                    max={TITLE_MAX}
                    blank="A chat needs a title: type a word or press Escape to keep its name."
                    error={renaming.error}
                    onDone={(title) => void rename(item, title)}
                  />
                ) : (
                  <>
                    <button
                      type="button"
                      aria-current={open === item.id ? "true" : undefined}
                      onClick={() => choose(item.id)}
                      className={`flex min-w-0 flex-1 cursor-pointer flex-col items-start gap-0.5 rounded-control border px-2 py-1.5 text-left hover:bg-action-soft ${open === item.id ? "border-action bg-action-soft" : "border-transparent"}`}
                    >
                      <span title={titleOf(item)} className="block max-w-full truncate">
                        {titleOf(item)}
                      </span>
                      <span className="flex max-w-full flex-wrap items-center gap-x-2 text-meta text-ink-muted">
                        <Time value={item.lastMessageAt} mode="ago" />
                        {stateOf(item) ? (
                          <span
                            data-chat-state={stateOf(item)}
                            className={`inline-flex items-center gap-1.5 ${stateOf(item) === "writing" ? "" : "font-medium text-ink"}`}
                          >
                            <ReplyDot state={stateOf(item) as ReplyState} said={false} />
                            {STATE_WORDS[stateOf(item) as ReplyState]}
                          </span>
                        ) : null}
                      </span>
                      {item.tokens.input + item.tokens.output > 0 ? (
                        <span className="max-w-full break-words text-meta tabular-nums text-ink-muted">
                          {tokensUsed(item.tokens)}
                        </span>
                      ) : null}
                    </button>
                    <IconButton
                      size="small"
                      label={`Rename ${titleOf(item)}`}
                      tooltip="Rename"
                      onClick={() => setRenaming({ id: item.id })}
                    >
                      <Pencil aria-hidden="true" size={14} />
                    </IconButton>
                    <IconButton
                      size="small"
                      label={`Delete ${titleOf(item)}`}
                      tooltip="Delete"
                      onClick={() => void remove(item)}
                    >
                      <Trash2 aria-hidden="true" size={14} />
                    </IconButton>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        {next ? (
          <div className="flex flex-col items-start gap-1">
            <Button size="small" disabled={more.busy} onClick={() => void loadMore()}>
              {more.busy ? "Loading…" : "Load more"}
            </Button>
            {more.error ? (
              <span role="alert" className="text-body-sm text-danger">
                {more.error}
              </span>
            ) : null}
          </div>
        ) : null}
      </>
    );
  };

  return (
    // The panel's body scrolls the view, inside its padding, as it does the conversation and the
    // help: a scroller of its own here, with no padding, cut off the focus ring of the buttons
    // at its edge (#468).
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape is handled for everything inside the view.
    <div className="flex min-w-0 flex-col gap-3" onKeyDown={onKeyDown}>
      {!readOnly ? (
        <Button size="small" onClick={() => choose(null)} className="self-start">
          <Plus aria-hidden="true" size={14} /> New chat
        </Button>
      ) : null}
      {items && items.length > 0 ? (
        <div className="relative">
          <Search
            aria-hidden="true"
            size={14}
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-ink-muted"
          />
          <input
            type="search"
            aria-label="Search your chats by title"
            placeholder="Search by title"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-9 w-full min-w-0 rounded-control border border-line bg-surface pl-8 pr-8"
          />
          {query ? (
            <button /* button-look: inside a search field, which carries the outline */
              type="button"
              aria-label="Clear the search box"
              onClick={() => setQuery("")}
              className="absolute right-1 top-1/2 -translate-y-1/2 cursor-pointer rounded-inner p-1 text-ink-muted hover:bg-action-soft"
            >
              <X aria-hidden="true" size={14} />
            </button>
          ) : null}
        </div>
      ) : null}
      {list()}
      <div role="status" className="sr-only">
        {said}
      </div>
      {readOnly ? (
        <p className="m-0 text-body-sm text-ink-muted">
          You can read, rename and delete your chats. Sending needs the assistant permission, which
          a tenant admin gives.
        </p>
      ) : null}
      {items && items.length > 0 ? (
        <Button
          size="small"
          variant="quiet"
          disabled={busyAll}
          onClick={() => void removeAll()}
          className="self-start"
        >
          Delete all my chats
        </Button>
      ) : null}
      {retention ? <p className="m-0 text-body-sm text-ink-muted">{retention}</p> : null}
    </div>
  );
}
