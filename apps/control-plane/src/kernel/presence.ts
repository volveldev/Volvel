import { createHash } from "node:crypto";

/**
 * Who is in a draft (#276): the people with its editor open, and the assistant while it reads or
 * prepares a change to it. Kept in memory on each replica, with a short expiry and no table, and
 * shared between replicas on the change-signal channel the run event stream already listens to
 * (`StreamHub`): every replica hears every announcement, its own too, and holds the same picture.
 *
 * - An editor says it has a draft open when it opens and every `HEARTBEAT_MS` after, and that it
 *   closed when it closes. One that stops saying so (a tab closed without a word, a replica gone)
 *   is dropped after `EXPIRY_MS`.
 * - The assistant says what it does with a draft while its reply runs; the replica that runs the
 *   reply says it again on the heartbeat, and says it is over when the reply ends.
 * - A change of who is there, or of what they do, is announced once. A heartbeat that changes
 *   nothing is not, so the stream carries no traffic for a quiet draft.
 *
 * Real co-editing is the spike #277: nothing here holds a document, only who is in it.
 */

/** How often an open editor says it is still there. */
export const HEARTBEAT_MS = 10_000;
/** How long one who stopped saying so is still shown. Three heartbeats. */
export const EXPIRY_MS = 30_000;
/** The longest the assistant is shown in a draft: as long as a change it proposed may wait. */
export const ASSISTANT_MAX_MS = 30 * 60_000;
/** The channel every replica listens on. */
export const PRESENCE_CHANNEL = "vx_presence";

/**
 * What someone does in a draft. `editing` and `viewing` are an editor open (one that may change
 * it, and one that may not); `reading` and `preparing` are the assistant.
 */
export type PresenceState = "editing" | "viewing" | "reading" | "preparing";

/** A draft: its workspace and its path. */
export interface DraftPlace {
  tenantId: string;
  workspaceId: string;
  path: string;
}

/** One presence, as it is held. */
interface Entry {
  /** A tab's own random id, or `assistant:<conversation>`. */
  session: string;
  /** `<principal type>:<id>`: whose tab, or whose assistant. */
  who: string;
  /** Their name, the only thing about them that is ever shown. */
  name: string;
  state: PresenceState;
  assistant: boolean;
  /** When it is dropped unless it is said again. */
  until: number;
}

/** What is announced. Short keys: Postgres's limit on a notification is 8000 bytes. */
interface Announced {
  t: string;
  w: string;
  p: string;
  s: string;
  /** Null when it left. */
  st: PresenceState | null;
  by?: string;
  n?: string;
  a?: boolean;
}

/** One person in a draft, as the person asking is told. Never more than a name. */
export interface Present {
  /** Stable while they stay, to key the list: never their session or their id. */
  key: string;
  name: string;
  state: PresenceState;
  assistant: boolean;
  /** The one asking: in another tab, or their own assistant. */
  you: boolean;
}

const placeKey = (place: DraftPlace) =>
  `${place.tenantId}\u0000${place.workspaceId}\u0000${place.path}`;

/** A list key for a session that says nothing of the session: enough to tell two apart. */
const keyOf = (session: string) =>
  createHash("sha256").update(`presence:${session}`).digest("base64url").slice(0, 12);

export class Presence {
  readonly #drafts = new Map<string, { place: DraftPlace; entries: Map<string, Entry> }>();
  /** The assistant's presences this replica runs, said again on each heartbeat. */
  readonly #ours = new Map<
    string,
    { place: DraftPlace; entry: Omit<Entry, "until">; since: number }
  >();
  readonly #announce: (payload: string) => Promise<void>;
  readonly #changed: (place: DraftPlace) => void;
  #sweeper: NodeJS.Timeout | undefined;
  #repeater: NodeJS.Timeout | undefined;
  readonly #now: () => number;

  constructor(options: {
    /** Says it to every replica, this one included. */
    announce: (payload: string) => Promise<void>;
    /** Who is in a draft, or what they do there, changed. */
    changed: (place: DraftPlace) => void;
    now?: () => number;
  }) {
    this.#announce = options.announce;
    this.#changed = options.changed;
    this.#now = options.now ?? Date.now;
  }

  /** Who is in a draft now, as `asker` (`<type>:<id>`, in the tab `session`) is told. */
  list(place: DraftPlace, asker: { who: string; session?: string | undefined }): Present[] {
    const held = this.#drafts.get(placeKey(place));
    if (!held) return [];
    const now = this.#now();
    const out: Present[] = [];
    for (const entry of held.entries.values()) {
      if (entry.until <= now || entry.session === asker.session) continue;
      out.push({
        key: keyOf(entry.session),
        name: entry.name,
        state: entry.state,
        assistant: entry.assistant,
        you: entry.who === asker.who,
      });
    }
    // People first, by name, then the assistant: the same order in every tab.
    return out.sort(
      (a, b) =>
        Number(a.assistant) - Number(b.assistant) ||
        a.name.localeCompare(b.name) ||
        a.key.localeCompare(b.key),
    );
  }

  /** The editors open on a draft, other than the tab `session`: whose changes an Apply must wait for. */
  editors(place: DraftPlace, except?: string): { name: string; who: string }[] {
    const held = this.#drafts.get(placeKey(place));
    if (!held) return [];
    const now = this.#now();
    return [...held.entries.values()]
      .filter((one) => one.state === "editing" && one.until > now && one.session !== except)
      .map((one) => ({ name: one.name, who: one.who }));
  }

  /**
   * An editor is open (`editing` or `viewing`), said again on its heartbeat. Only the tab's own
   * principal may say anything for its session: another's session is refused with `false`.
   */
  async open(
    place: DraftPlace,
    tab: { session: string; who: string; name: string; state: "editing" | "viewing" },
  ): Promise<boolean> {
    const held = this.#drafts.get(placeKey(place))?.entries.get(tab.session);
    if (held && held.who !== tab.who) return false;
    await this.#say(place, { ...tab, assistant: false });
    return true;
  }

  /** The tab closed its editor. */
  async close(place: DraftPlace, tab: { session: string; who: string }): Promise<void> {
    const held = this.#drafts.get(placeKey(place))?.entries.get(tab.session);
    if (held && held.who !== tab.who) return;
    this.#apply({ ...this.#base(place, tab.session), st: null });
    await this.#send({ ...this.#base(place, tab.session), st: null });
  }

  /**
   * The assistant of `who`, in a conversation, reads a draft or prepares a change to it. Said
   * again by this replica until `assistantDone`, and dropped by the others if it stops.
   */
  async assistant(
    place: DraftPlace,
    chat: { conversationId: string; who: string; name: string },
    state: "reading" | "preparing",
  ): Promise<void> {
    const session = `assistant:${chat.conversationId}`;
    // One draft at a time: what it worked on before is left.
    for (const [key, ours] of this.#ours) {
      if (ours.entry.session === session && placeKey(ours.place) !== placeKey(place)) {
        this.#ours.delete(key);
        this.#apply({ ...this.#base(ours.place, session), st: null });
        await this.#send({ ...this.#base(ours.place, session), st: null });
      }
    }
    const entry = { session, who: chat.who, name: chat.name, state, assistant: true };
    this.#ours.set(`${session}\u0000${placeKey(place)}`, { place, entry, since: this.#now() });
    this.#repeat();
    await this.#say(place, entry);
  }

  /**
   * The assistant's reply in this conversation ended: it reads no draft. A change it prepared that
   * waits for the person (`keepPreparing`) stays shown, "preparing a change", until they decide it
   * and that reply ends, or for as long as a change may wait.
   */
  async assistantDone(
    conversationId: string,
    options: { keepPreparing?: boolean } = {},
  ): Promise<void> {
    const session = `assistant:${conversationId}`;
    for (const [key, ours] of [...this.#ours]) {
      if (ours.entry.session !== session) continue;
      if (options.keepPreparing && ours.entry.state === "preparing") continue;
      this.#ours.delete(key);
      this.#apply({ ...this.#base(ours.place, session), st: null });
      await this.#send({ ...this.#base(ours.place, session), st: null });
    }
  }

  /** What a replica heard on the channel, this one's own announcements included. */
  receive(payload: string) {
    let said: Announced;
    try {
      said = JSON.parse(payload);
    } catch {
      return;
    }
    if (typeof said?.t !== "string" || typeof said.s !== "string") return;
    this.#apply(said);
  }

  /** Stops the timers. */
  stop() {
    clearInterval(this.#sweeper);
    clearInterval(this.#repeater);
    this.#sweeper = undefined;
    this.#repeater = undefined;
  }

  #base(place: DraftPlace, session: string) {
    return { t: place.tenantId, w: place.workspaceId, p: place.path, s: session };
  }

  async #say(place: DraftPlace, entry: Omit<Entry, "until">) {
    const said: Announced = {
      ...this.#base(place, entry.session),
      st: entry.state,
      by: entry.who,
      n: entry.name,
      a: entry.assistant,
    };
    // Held here at once, so the editor that said it reads it back; the channel brings it again.
    this.#apply(said);
    await this.#send(said);
  }

  async #send(said: Announced) {
    try {
      await this.#announce(JSON.stringify(said));
    } catch {
      // Without the channel, this replica still knows; the others learn on the next heartbeat.
    }
  }

  #apply(said: Announced) {
    const place = { tenantId: said.t, workspaceId: said.w, path: said.p };
    const key = placeKey(place);
    let held = this.#drafts.get(key);
    if (said.st === null) {
      if (held?.entries.delete(said.s)) {
        if (held.entries.size === 0) this.#drafts.delete(key);
        this.#changed(place);
      }
      return;
    }
    if (!held) {
      held = { place, entries: new Map() };
      this.#drafts.set(key, held);
    }
    const before = held.entries.get(said.s);
    const entry: Entry = {
      session: said.s,
      who: said.by ?? "",
      name: said.n ?? "",
      state: said.st,
      assistant: said.a === true,
      until: this.#now() + EXPIRY_MS,
    };
    held.entries.set(said.s, entry);
    this.#sweep();
    // A heartbeat that changes nothing is not announced to the browsers.
    if (
      !before ||
      before.until <= this.#now() ||
      before.state !== entry.state ||
      before.name !== entry.name
    ) {
      this.#changed(place);
    }
  }

  /** Drops what expired, and announces the drafts it left. Runs while anything is held. */
  #sweep() {
    if (this.#sweeper) return;
    this.#sweeper = setInterval(() => {
      const now = this.#now();
      for (const [key, held] of this.#drafts) {
        let dropped = false;
        for (const [session, entry] of held.entries) {
          if (entry.until <= now) {
            held.entries.delete(session);
            dropped = true;
          }
        }
        if (held.entries.size === 0) this.#drafts.delete(key);
        if (dropped) this.#changed(held.place);
      }
      if (this.#drafts.size === 0) {
        clearInterval(this.#sweeper);
        this.#sweeper = undefined;
      }
    }, 1000);
    this.#sweeper.unref?.();
  }

  /** Says the assistant's presences again on each heartbeat, while it has any. */
  #repeat() {
    if (this.#repeater) return;
    this.#repeater = setInterval(() => {
      if (this.#ours.size === 0) {
        clearInterval(this.#repeater);
        this.#repeater = undefined;
        return;
      }
      const now = this.#now();
      for (const [key, { place, entry, since }] of [...this.#ours]) {
        // A change waits for the person at most this long; then it is not being prepared.
        if (now - since > ASSISTANT_MAX_MS) {
          this.#ours.delete(key);
          this.#apply({ ...this.#base(place, entry.session), st: null });
          void this.#send({ ...this.#base(place, entry.session), st: null });
          continue;
        }
        void this.#say(place, entry);
      }
    }, HEARTBEAT_MS);
    this.#repeater.unref?.();
  }
}
