export function Bad({ html }: { html: string }) {
  // ruleid: no-raw-html
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
}

export function draw(box: HTMLElement, svg: string) {
  // ruleid: no-raw-html
  box.innerHTML = svg;
  // ruleid: no-raw-html
  box.insertAdjacentHTML("beforeend", svg);
}

export function Good({ text }: { text: string }) {
  // ok: no-raw-html
  return <div>{text}</div>;
}

export function read(box: HTMLElement) {
  // ok: no-raw-html
  return box.innerHTML.length;
}
