import { useRef, useState } from "react";

/**
 * Work that goes on once at a time, however often it is asked for: a second press of a button, or
 * its item in a menu, while the first is answered does nothing (#1233). Says whether it goes on,
 * for the button's `loading`. The work handles its own errors.
 */
export function useOnce<A extends unknown[]>(
  work: (...given: A) => Promise<void>,
): [(...given: A) => Promise<void>, boolean] {
  const going = useRef(false);
  const [busy, setBusy] = useState(false);
  const once = async (...given: A) => {
    if (going.current) return;
    going.current = true;
    setBusy(true);
    try {
      await work(...given);
    } finally {
      going.current = false;
      setBusy(false);
    }
  };
  return [once, busy];
}
