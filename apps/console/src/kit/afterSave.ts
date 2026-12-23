/**
 * A form can still be changed while its save is under way. These say what it holds once the save's
 * answer is in: a value that is still what was sent becomes `saved`, and one that was changed
 * meanwhile stays, so that Save is offered for it. Both give a state's updater:
 * `setName(savedUnlessChanged(sent, saved))`.
 */
export const savedUnlessChanged =
  <T>(sent: T, saved: T) =>
  (now: T): T =>
    alike(now, sent) ? saved : now;

/** The same for a form kept as one object, field by field. */
export const fieldsSavedUnlessChanged =
  <T extends object>(sent: T, saved: T) =>
  (now: T): T => {
    const held: Partial<T> = {};
    for (const key of Object.keys({ ...saved, ...now }) as (keyof T)[]) {
      const value = alike(now[key], sent[key]) ? saved[key] : now[key];
      if (value !== undefined) held[key] = value;
    }
    return held as T;
  };

const alike = (one: unknown, two: unknown) =>
  Object.is(one, two) || JSON.stringify(one) === JSON.stringify(two);
