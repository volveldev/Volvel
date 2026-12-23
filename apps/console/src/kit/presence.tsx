import { Avatar } from "@volvel/ui";
import { Sparkles } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, read } from "../api.ts";
import { useStreamEvents } from "../stream.ts";

/**
 * Who else is in a draft (#276): the people with its editor open, and anyone's assistant while it
 * reads the draft or prepares a change to it. One piece for every editor's header (POLISH-013):
 * each editor draws `DraftPresence` beside its save state, and nothing else.
 *
 * - The editor says it has the draft open when it opens, every heartbeat after (10 seconds, as the
 *   server says), and that it closed when it closes or the page goes away. One that stops saying
 *   so is dropped by the server after its expiry (30 seconds).
 * - The tenant's stream says when who is in the draft changed, never who; the line asks again.
 *   Without the stream, the heartbeat's answer keeps it current (POLISH-001).
 * - It is said to screen readers when someone comes, goes or starts doing something else, and
 *   never on a heartbeat that changed nothing (POLISH-007).
 * - Alone, it says nothing and takes no room.
 */

/** One person in the draft, as the server names them: never more than a name. */
export interface Present {
  key: string;
  name: string;
  state: "editing" | "viewing" | "reading" | "preparing";
  assistant: boolean;
  /** The one looking: in another tab, or their own assistant. */
  you: boolean;
}

interface People {
  people: Present[];
  heartbeatMs: number;
  expiryMs: number;
}

/** This tab, for as long as it is open: the server leaves it out of its own list. */
const TAB = (() => {
  try {
    return crypto.randomUUID().replace(/-/g, "");
  } catch {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  }
})();

const HEARTBEAT_MS = 10_000;
const EXPIRY_MS = 30_000;

/** Keeps a draft's presence while its editor is shown, and says who else is there. */
export function useDraftPresence(options: {
  /** `/tenants/:t/workspaces/:w`. */
  root: string;
  /** The draft's path, or nothing while the editor holds something not yet saved. */
  path: string | undefined;
  /** The editor lets the person change the draft. */
  editing: boolean;
}): { people: Present[]; stale: boolean } {
  const { root, path, editing } = options;
  const workspace = root.match(/\/workspaces\/([^/]+)/)?.[1];
  const [answer, setAnswer] = useState<{ people: Present[]; at: number }>({ people: [], at: 0 });
  const [failedSince, setFailedSince] = useState<number>();
  const [, setTick] = useState(0);
  const timing = useRef({ heartbeat: HEARTBEAT_MS, expiry: EXPIRY_MS });
  const where = path ? `${root}/presence/${path}` : undefined;
  const latest = useRef({ where, editing });
  latest.current = { where, editing };

  const took = useCallback((sent: string, got: People) => {
    if (latest.current.where !== sent) return;
    // An answer that is not one (an older instance, a proxy's page) is no one, and the defaults.
    const ms = (value: unknown, fallback: number) =>
      typeof value === "number" && value >= 1000 ? value : fallback;
    timing.current = {
      heartbeat: ms(got?.heartbeatMs, HEARTBEAT_MS),
      expiry: ms(got?.expiryMs, EXPIRY_MS),
    };
    setAnswer({ people: Array.isArray(got?.people) ? got.people : [], at: Date.now() });
    setFailedSince(undefined);
  }, []);
  const failed = useCallback(() => setFailedSince((since) => since ?? Date.now()), []);

  /** Says this tab is here, and reads who else is. */
  const beat = useCallback(async () => {
    const { where: at, editing: may } = latest.current;
    if (!at) return;
    try {
      const response = await apiFetch(at, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ session: TAB, editing: may }),
      });
      took(at, await read<People>(response));
    } catch {
      failed();
    }
  }, [took, failed]);

  /** Reads who else is there, when the stream says it changed. */
  const look = useCallback(async () => {
    const at = latest.current.where;
    if (!at) return;
    try {
      took(at, await read<People>(await apiFetch(`${at}?session=${TAB}`)));
    } catch {
      failed();
    }
  }, [took, failed]);

  useEffect(() => {
    if (!where) return;
    setAnswer({ people: [], at: 0 });
    setFailedSince(undefined);
    void beat();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = () => {
      timer = setTimeout(async () => {
        await beat();
        next();
      }, timing.current.heartbeat);
    };
    next();
    const leave = () => {
      // Sent as the page goes, so the others see it go at once rather than at the expiry.
      void apiFetch(`${where}?session=${TAB}`, { method: "DELETE", keepalive: true }).catch(
        () => undefined,
      );
    };
    const shown = () => {
      if (document.visibilityState === "visible") void beat();
    };
    addEventListener("pagehide", leave);
    // Back from the background, or from the browser's cache: said again at once.
    addEventListener("pageshow", shown);
    document.addEventListener("visibilitychange", shown);
    return () => {
      clearTimeout(timer);
      removeEventListener("pagehide", leave);
      removeEventListener("pageshow", shown);
      document.removeEventListener("visibilitychange", shown);
      leave();
    };
  }, [where, beat]);

  // Whether the editor may change the draft is said at once when it changes (not when it opens,
  // which the heartbeat above says).
  const saidEditing = useRef(editing);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `editing` is read through `latest`
  useEffect(() => {
    if (saidEditing.current === editing) return;
    saidEditing.current = editing;
    if (where) void beat();
  }, [editing]);

  useStreamEvents(
    (event) => event.k === "presence" && event.w === workspace && event.p === path,
    () => void look(),
  );

  // What was read is shown until it is older than the expiry, and then said to be so.
  const stale = failedSince !== undefined && Date.now() - answer.at > timing.current.expiry;
  useEffect(() => {
    if (failedSince === undefined) return;
    const timer = setInterval(() => setTick((tick) => tick + 1), 5000);
    return () => clearInterval(timer);
  }, [failedSince]);

  return { people: answer.people, stale };
}

const DOING: Record<"reading" | "preparing", (noun: string) => string> = {
  reading: (noun) => `reading this ${noun}`,
  preparing: (noun) => `preparing a change to this ${noun}`,
};

/** "Maya Brooks", "Maya Brooks and Devi Shah", "Maya Brooks and 2 others". */
function namesOf(names: string[]): string {
  if (names.length <= 2) return names.join(" and ");
  return `${names[0]} and ${names.length - 1} others`;
}

/** Who else is in the draft, in one line of words. Empty when alone. */
export function presenceWords(people: Present[], noun: string): string {
  const parts: string[] = [];
  const others = people.filter((one) => !one.assistant && !one.you);
  const editing = [
    ...new Set(others.filter((one) => one.state === "editing").map((one) => one.name)),
  ];
  const viewing = [
    ...new Set(
      others
        .filter((one) => one.state === "viewing" && !editing.includes(one.name))
        .map((one) => one.name),
    ),
  ];
  if (editing.length > 0) {
    parts.push(`${namesOf(editing)} ${editing.length === 1 ? "is" : "are"} editing`);
  }
  if (viewing.length > 0) {
    parts.push(`${namesOf(viewing)} ${viewing.length === 1 ? "is" : "are"} viewing`);
  }
  if (people.some((one) => !one.assistant && one.you)) {
    parts.push(`You have this ${noun} open in another tab`);
  }
  for (const one of people.filter((each) => each.assistant)) {
    const doing = DOING[one.state === "preparing" ? "preparing" : "reading"](noun);
    parts.push(one.you ? `The assistant is ${doing}` : `${one.name}'s assistant is ${doing}`);
  }
  if (parts.length === 0) return "";
  // One person's assistant in two chats is said once (#409): the words would be the same.
  const line = [...new Set(parts)].join(". ");
  return `${line.charAt(0).toUpperCase()}${line.slice(1)}.`;
}

/**
 * The quiet line in an editor's header: who else is in the draft, the assistant included. Draws
 * nothing when the person is alone, and keeps its polite region so the next arrival is said.
 */
export function DraftPresence({
  root,
  path,
  editing,
  noun,
  oneLine = false,
}: {
  root: string;
  path: string | undefined;
  editing: boolean;
  /** What the draft is: "flow", "script", "table", "page"… */
  noun: string;
  /** For a line of a set height: from `sm`, words too long for it end in an ellipsis, and are whole in a title. */
  oneLine?: boolean;
}) {
  const { people, stale } = useDraftPresence({ root, path, editing });
  const words = presenceWords(people, noun);
  const faces = people.filter((one) => !one.assistant && !one.you);
  const shown = faces.slice(0, 3);
  const assistant = people.some((one) => one.assistant);
  const said = words && stale ? `${words} This may have changed: the connection is down.` : words;
  return (
    <span
      data-draft-presence=""
      className={words ? "flex min-w-0 max-w-full items-center gap-1.5" : "sr-only"}
    >
      {words ? (
        <span aria-hidden="true" className="flex shrink-0 items-center gap-0.5">
          {shown.map((one) => (
            <span key={one.key} className="flex">
              <Avatar name={one.name} size="small" decorative />
            </span>
          ))}
          {faces.length > shown.length ? (
            <span className="inline-flex size-7 items-center justify-center rounded-full bg-sunken text-meta text-ink-muted">
              +{faces.length - shown.length}
            </span>
          ) : null}
          {assistant ? (
            <span className="inline-flex size-7 items-center justify-center rounded-full bg-sunken text-ink-muted">
              <Sparkles size={14} />
            </span>
          ) : null}
        </span>
      ) : null}
      <span
        role="status"
        aria-live="polite"
        aria-atomic="true"
        {...(oneLine && said ? { title: said } : {})}
        className={`min-w-0 ${oneLine ? "break-words sm:truncate" : "break-words"} text-meta ${stale ? "text-ink-subtle" : "text-ink-muted"}`}
      >
        {said}
      </span>
    </span>
  );
}
