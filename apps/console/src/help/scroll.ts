import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { keepPlace, placeOf } from "./store.ts";

/** Within this of the end, the person is at the end: a chat follows what arrives. */
const AT_END = 24;

/**
 * The one region of a slot's tab that scrolls (#385): the help's page, or the chat's messages.
 * The panel around it never scrolls, so its header, tabs and title bar stay at the top and the
 * composer at the bottom.
 *
 * It keeps its place under `key`, for the page's session: shown again (another tab, the Chats
 * list, the slot closed and opened), it is where the person left it. A region that `follow`s, the
 * chat, starts at its end and keeps to it while the person is there, and lets go as soon as they
 * scroll up. One that does not, the help, starts where `start` puts it, at the top otherwise.
 *
 * `key` undefined: nothing is kept or put back, as while the help shows search results.
 */
export function useKeptScroll({
  key,
  shown,
  ready,
  follow = false,
  start,
}: {
  key: string | undefined;
  /** Whether the region is on screen now: a hidden tab has no size, and keeps what it had. */
  shown: boolean;
  /** Whether what it shows is there to scroll, so a place is put back once it can be reached. */
  ready: boolean;
  follow?: boolean;
  /** Where a region not seen before starts, when not at the top (the help's heading). */
  start?: (region: HTMLElement) => void;
}) {
  const region = useRef<HTMLElement | null>(null);
  const content = useRef<HTMLElement | null>(null);
  /** The key whose place is on screen: until then, a scroll is not the person's. */
  const restored = useRef<string | undefined>(undefined);
  const following = useRef(follow);
  /** Where the region was at its last scroll, or where it was put: a scroll up from it is the person's. */
  const lastTop = useRef(0);
  const [atEnd, setAtEnd] = useState(true);
  const keyNow = useRef(key);
  keyNow.current = key;

  const measure = useCallback(() => {
    const node = region.current;
    if (!node || node.clientHeight === 0) return undefined;
    return node.scrollHeight - node.scrollTop - node.clientHeight <= AT_END;
  }, []);

  // Shown, ready, or another key: put its place back, once.
  useLayoutEffect(() => {
    const node = region.current;
    if (!shown || key === undefined || !node) {
      restored.current = undefined;
      return;
    }
    if (!ready || restored.current === key) return;
    const place = placeOf(key);
    if (follow && (place === undefined || place.bottom)) {
      node.scrollTop = node.scrollHeight;
      following.current = true;
    } else if (place) {
      node.scrollTop = place.top;
      following.current = false;
    } else {
      node.scrollTop = 0;
      start?.(node);
      following.current = false;
    }
    restored.current = key;
    lastTop.current = node.scrollTop;
    setAtEnd(measure() ?? true);
  });

  // The person's own scrolling: where they are is kept, and whether a chat follows.
  useEffect(() => {
    const node = region.current;
    if (!node) return;
    const onScroll = () => {
      const end = measure();
      const at = keyNow.current;
      if (end === undefined || at === undefined || restored.current !== at) return;
      // Only a scroll up lets go of a chat that follows. Its own move to the end is said by a scroll
      // event only at the next frame, after what was just sent has grown it: that is not the end
      // any more, and the reply would be left below (#642).
      const down = node.scrollTop >= lastTop.current;
      lastTop.current = node.scrollTop;
      const keep = end || (follow && following.current && down);
      keepPlace(at, { top: node.scrollTop, bottom: keep });
      following.current = follow && keep;
      setAtEnd(keep);
    };
    node.addEventListener("scroll", onScroll, { passive: true });
    return () => node.removeEventListener("scroll", onScroll);
  });

  // What it holds grew or shrank: a chat at its end stays there; otherwise only "at the end" is asked again.
  useEffect(() => {
    const node = region.current;
    const inner = content.current;
    if (!node || !inner || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (node.clientHeight === 0 || restored.current === undefined) return;
      // Text being selected in it holds it still: following would move the words under the pointer.
      const selection = typeof getSelection === "function" ? getSelection() : null;
      const selecting =
        selection !== null &&
        !selection.isCollapsed &&
        selection.anchorNode !== null &&
        node.contains(selection.anchorNode);
      if (follow && following.current && !selecting) {
        node.scrollTop = node.scrollHeight;
        lastTop.current = node.scrollTop;
      } else setAtEnd(measure() ?? true);
    });
    observer.observe(inner);
    return () => observer.disconnect();
  });

  /** Goes to the end, and a chat follows from there. */
  const toEnd = useCallback(
    (behavior: ScrollBehavior = "auto") => {
      const node = region.current;
      if (!node) return;
      following.current = follow;
      if (typeof node.scrollTo === "function") node.scrollTo({ top: node.scrollHeight, behavior });
      else node.scrollTop = node.scrollHeight;
      // Where it starts from, for a smooth move: each of its scrolls is down from here.
      lastTop.current = node.scrollTop;
      setAtEnd(true);
    },
    [follow],
  );

  return {
    /** The element that scrolls. */
    regionRef: useCallback((node: HTMLElement | null) => {
      region.current = node;
    }, []),
    /** What it holds, watched for growing. */
    contentRef: useCallback((node: HTMLElement | null) => {
      content.current = node;
    }, []),
    /** Whether the end is in view. */
    atEnd,
    toEnd,
  };
}
