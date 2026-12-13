/**
 * Holds the page still while a picture is open larger (#792, #804), and gives back what lets it go.
 *
 * The page (`<html>`) and every box around `from` that scrolls get `overflow: hidden`, so the
 * wheel, touch, the keys and a scroll bar move none of them. Where one showed a scroll bar,
 * `scrollbar-gutter: stable` keeps the bar's room, so nothing moves sideways. Their scroll
 * positions stay as they were. Letting go puts back their own styles.
 *
 * One rule for both copies of the larger view: the served site's script (`ENHANCE_SCRIPT` in
 * `enhance.ts`) carries this function's own source, and the kit's `DocZoom` imports it. Both let
 * go when the close starts. So it refers to nothing outside itself and defines no inner
 * functions: a bundler may rename or wrap those, and the served copy must run as written.
 */
export function holdScroll(from: Element | null): () => void {
  const root = document.documentElement;
  const boxes: HTMLElement[] = [];
  for (let node = from?.parentElement ?? null; node; node = node.parentElement) {
    if (node === root || node === document.body) continue;
    const style = getComputedStyle(node);
    if (/(auto|scroll|overlay)/.test(`${style.overflowX} ${style.overflowY}`)) boxes.push(node);
  }
  boxes.push(root);
  const kept: [HTMLElement, string, string][] = [];
  for (const node of boxes) {
    const bar =
      node === root
        ? window.innerWidth > root.clientWidth
        : node.offsetWidth -
            node.clientWidth -
            (Number.parseFloat(getComputedStyle(node).borderLeftWidth) || 0) -
            (Number.parseFloat(getComputedStyle(node).borderRightWidth) || 0) >
          0.5;
    kept.push([node, node.style.overflow, node.style.scrollbarGutter]);
    if (bar) node.style.scrollbarGutter = "stable";
    node.style.overflow = "hidden";
  }
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    for (const [node, overflow, gutter] of kept.reverse()) {
      node.style.overflow = overflow;
      node.style.scrollbarGutter = gutter;
    }
  };
}
