/**
 * Text that Volvel's database cannot hold: a null character (code 0), and half of a character (a
 * lone surrogate, as `text.slice(0, n)` leaves it). A build refuses it in a resource, and so does
 * the control plane, by this one check.
 */
export const isOddText = (text: string): boolean => text.includes("\u0000") || !text.isWellFormed();

/** What is said of such text, after the place it is at. */
export const ODD_TEXT = "has a null character, or half of a character";

/**
 * Where a value has such text, at most `most` places: each as the fields and the indexes that lead
 * to it. A field whose own name is odd is a place too, the last of its path.
 */
export function oddTextPlaces(value: unknown, most: number): (string | number)[][] {
  const found: (string | number)[][] = [];
  const at: (string | number)[] = [];
  const walk = (one: unknown): void => {
    if (found.length >= most) return;
    if (typeof one === "string") {
      if (isOddText(one)) found.push([...at]);
    } else if (Array.isArray(one)) {
      for (const [index, item] of one.entries()) {
        at.push(index);
        walk(item);
        at.pop();
      }
    } else if (typeof one === "object" && one !== null) {
      for (const [key, item] of Object.entries(one)) {
        at.push(key);
        // What is under an odd name is not looked at: its place could not be said.
        if (!isOddText(key)) walk(item);
        else if (found.length < most) found.push([...at]);
        at.pop();
      }
    }
  };
  walk(value);
  return found;
}

/** How many places of one resource are named. The rest are found when these are changed. */
const MOST_PLACES = 10;

/**
 * Such text of a resource, as problems with it: in its title, its body, or any other field. The
 * place is written without the odd characters, since it is said back.
 */
export function oddTextProblems(resource: object): { path: string; message: string }[] {
  return oddTextPlaces(resource, MOST_PLACES).map((place) => ({
    path: `/${place.join("/")}`.replaceAll("\u0000", "\ufffd").toWellFormed(),
    message: `${ODD_TEXT}. Remove it.`,
  }));
}
