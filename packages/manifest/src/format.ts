/**
 * "Beautify": an expression's maps and lists laid out one entry per line, and JSON indented. The
 * console's expression editor and its JSON boxes use these, and the CLI can.
 *
 * An expression is printed back from its tokens, not from the parse: cel-js drops comments and
 * its ranges leave out brackets around a part, so what lies between the literals is copied as it
 * was written. cel-js is asked only whether the expression parses, before and after, and the
 * result is given only when it parses to the same thing.
 */
import { Environment } from "@marcbachmann/cel-js";

/** A literal that fits in this many characters stays on one line. */
export const BEAUTIFY_WIDTH = 60;

const INDENT = "  ";

export type Beautified =
  | { ok: true; text: string }
  /** It does not parse: the text is left as it is, and `reason` says what is wrong. */
  | { ok: false; reason: string };

// --- tokens -----------------------------------------------------------------------------------

type Token =
  | { kind: "text" | "string" | "comment" | "comma" | "colon"; text: string; ws: string }
  | Group;

interface Group {
  kind: "group";
  open: "(" | "[" | "{";
  /** A map or list written out, which is laid out; anything else (a call, an index) is copied. */
  literal: boolean;
  ws: string;
  children: Token[];
  /** The space before the closing bracket, and the bracket ("" when the text ends first). */
  closeWs: string;
  close: string;
}

const CLOSES: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const PUNCTUATION = /[()[\]{},:]/;

/** Where a string starting at `at` ends, quotes included; or undefined when `at` starts none. */
function stringEnd(source: string, at: number): number | undefined {
  const prefix = /^[rRbB]{0,2}(?="|')/.exec(source.slice(at, at + 3));
  if (!prefix) return undefined;
  // `r'…'` only where the letters are not the end of a longer name.
  if (prefix[0] !== "" && at > 0 && /[A-Za-z0-9_]/.test(source[at - 1] as string)) {
    return undefined;
  }
  const raw = /r/i.test(prefix[0]);
  let i = at + prefix[0].length;
  const quote = source.startsWith(source[i]?.repeat(3) ?? "", i)
    ? (source[i] as string).repeat(3)
    : (source[i] as string);
  i += quote.length;
  while (i < source.length) {
    if (!raw && source[i] === "\\") {
      i += 2;
      continue;
    }
    if (source.startsWith(quote, i)) return i + quote.length;
    i += 1;
  }
  return source.length;
}

/** Whether a `[` or `{` after `before` writes a list or map, rather than indexing what is before it. */
function opensLiteral(before: Token | undefined): boolean {
  if (!before) return true;
  if (before.kind === "group" || before.kind === "string") return false;
  if (before.kind === "text") {
    const word = /[A-Za-z0-9_]+$/.exec(before.text)?.[0];
    return word === undefined || word === "in";
  }
  return true;
}

/** The expression as nested groups of tokens, each with the space written before it. */
function tokenize(source: string): Token[] {
  const root: Token[] = [];
  const stack: { group?: Group; into: Token[] }[] = [{ into: root }];
  let ws = "";
  let i = 0;
  const top = () => stack[stack.length - 1] as { group?: Group; into: Token[] };
  const push = (token: Token) => {
    top().into.push(token);
    ws = "";
  };
  const significant = () => {
    const into = top().into;
    for (let k = into.length - 1; k >= 0; k -= 1) {
      if (into[k]?.kind !== "comment") return into[k];
    }
    return undefined;
  };
  while (i < source.length) {
    const char = source[i] as string;
    if (/\s/.test(char)) {
      ws += char;
      i += 1;
      continue;
    }
    if (source.startsWith("//", i)) {
      const end = source.indexOf("\n", i);
      const stop = end < 0 ? source.length : end;
      push({ kind: "comment", text: source.slice(i, stop).trimEnd(), ws });
      i = stop;
      continue;
    }
    const ends = stringEnd(source, i);
    if (ends !== undefined) {
      push({ kind: "string", text: source.slice(i, ends), ws });
      i = ends;
      continue;
    }
    if (char === "(" || char === "[" || char === "{") {
      const group: Group = {
        kind: "group",
        open: char,
        literal: char !== "(" && opensLiteral(significant()),
        ws,
        children: [],
        closeWs: "",
        close: "",
      };
      push(group);
      stack.push({ group, into: group.children });
      i += 1;
      continue;
    }
    if (char === ")" || char === "]" || char === "}") {
      const open = top().group;
      if (open && CLOSES[open.open] === char) {
        open.closeWs = ws;
        open.close = char;
        ws = "";
        stack.pop();
      } else {
        push({ kind: "text", text: char, ws });
      }
      i += 1;
      continue;
    }
    if (char === ",") {
      push({ kind: "comma", text: ",", ws });
      i += 1;
      continue;
    }
    if (char === ":") {
      push({ kind: "colon", text: ":", ws });
      i += 1;
      continue;
    }
    let end = i + 1;
    while (
      end < source.length &&
      !/\s/.test(source[end] as string) &&
      !PUNCTUATION.test(source[end] as string) &&
      !source.startsWith("//", end) &&
      stringEnd(source, end) === undefined
    ) {
      end += 1;
    }
    push({ kind: "text", text: source.slice(i, end), ws });
    i = end;
  }
  // What was left open keeps the space at the end inside it.
  const last = top().group;
  if (last) last.closeWs = ws;
  return root;
}

// --- printing ---------------------------------------------------------------------------------

/** One entry of a literal: the comments before it, its tokens, and the comments after it. */
interface Entry {
  before: string[];
  body: Token[];
  /** Each with whether it was on a line of its own, or on the entry's line. */
  after: { text: string; own: boolean }[];
}

/** A literal's entries, split at its commas. A comment just after a comma, on its line, belongs to the entry before. */
function entriesOf(group: Group): { entries: Entry[]; dangling: string[] } {
  const parts: Token[][] = [[]];
  for (const token of group.children) {
    if (token.kind === "comma") parts.push([]);
    else (parts[parts.length - 1] as Token[]).push(token);
  }
  const entries: Entry[] = [];
  let dangling: string[] = [];
  parts.forEach((tokens, at) => {
    let start = 0;
    const before: string[] = [];
    while (tokens[start]?.kind === "comment") {
      const comment = tokens[start] as { text: string; ws: string };
      const previous = entries[entries.length - 1];
      if (at > 0 && previous && start === 0 && !comment.ws.includes("\n")) {
        previous.after.push({ text: comment.text, own: false });
      } else before.push(comment.text);
      start += 1;
    }
    let end = tokens.length;
    while (end > start && tokens[end - 1]?.kind === "comment") end -= 1;
    const body = tokens.slice(start, end);
    const after = tokens.slice(end).map((one) => {
      const { text, ws } = one as { text: string; ws: string };
      return { text, own: ws.includes("\n") };
    });
    if (body.length === 0) {
      // A comma at the end, or nothing at all: what comments there are go before the bracket.
      dangling = [...dangling, ...before, ...after.map((one) => one.text)];
      return;
    }
    if (dangling.length > 0) {
      before.unshift(...dangling);
      dangling = [];
    }
    entries.push({ before, body, after });
  });
  return { entries, dangling };
}

/** Where the map entry's colon is, when its key can be told from its value: no `?` before it. */
function keyColon(body: Token[]): number {
  for (let at = 0; at < body.length; at += 1) {
    const token = body[at] as Token;
    if (token.kind === "colon") return at;
    if (token.kind !== "group" && token.kind !== "string" && token.text.includes("?")) return -1;
  }
  return -1;
}

class Printer {
  out = "";

  /** The space at the start of the line being written. */
  indent(): string {
    const line = this.out.slice(this.out.lastIndexOf("\n") + 1);
    return /^[ \t]*/.exec(line)?.[0] ?? "";
  }

  /** Tokens as written, with each literal in them laid out. The first token's space is left out when `trim`. */
  sequence(tokens: Token[], trim: boolean) {
    tokens.forEach((token, at) => {
      const ws = trim && at === 0 ? "" : token.ws;
      this.out += ws;
      if (token.kind === "group") this.group(token);
      else this.out += token.text;
    });
  }

  /** A map entry as `key: value`, anything else as written. */
  entry(body: Token[], map: boolean) {
    const colon = map ? keyColon(body) : -1;
    // A comment before the colon would hide it: that entry is copied as written.
    if (colon <= 0 || colon === body.length - 1 || body[colon - 1]?.kind === "comment") {
      this.sequence(body, true);
      return;
    }
    this.sequence(body.slice(0, colon), true);
    this.out += ": ";
    this.sequence(body.slice(colon + 1), true);
  }

  group(group: Group) {
    if (!group.literal || group.close === "") {
      this.out += group.open;
      this.sequence(group.children, false);
      this.out += group.closeWs + group.close;
      return;
    }
    const map = group.open === "{";
    const { entries, dangling } = entriesOf(group);
    if (entries.length === 0 && dangling.length === 0) {
      this.out += group.open + group.close;
      return;
    }
    const flat = this.flat(entries, dangling, map, group);
    if (flat !== undefined && flat.length <= BEAUTIFY_WIDTH) {
      this.out += flat;
      return;
    }
    const outer = this.indent();
    const inner = outer + INDENT;
    this.out += group.open;
    entries.forEach((one, at) => {
      for (const comment of one.before) this.out += `\n${inner}${comment}`;
      this.out += `\n${inner}`;
      this.entry(one.body, map);
      if (at < entries.length - 1) this.out += ",";
      for (const comment of one.after) {
        this.out += comment.own ? `\n${inner}${comment.text}` : ` ${comment.text}`;
      }
    });
    for (const comment of dangling) this.out += `\n${inner}${comment}`;
    this.out += `\n${outer}${group.close}`;
  }

  /** The literal on one line, or undefined when it has a comment or a part written over lines. */
  flat(entries: Entry[], dangling: string[], map: boolean, group: Group): string | undefined {
    if (flats.has(group)) return flats.get(group);
    let line: string | undefined;
    const commented = entries.some((one) => one.before.length + one.after.length > 0);
    if (dangling.length === 0 && !commented) {
      const printer = new Printer();
      printer.out += group.open;
      entries.forEach((one, at) => {
        if (at > 0) printer.out += ", ";
        printer.entry(one.body, map);
      });
      printer.out += group.close;
      if (!printer.out.includes("\n")) line = printer.out;
    }
    flats.set(group, line);
    return line;
  }
}

/** Each literal's one-line form, worked out once: it does not depend on where the literal is. */
const flats = new WeakMap<Group, string | undefined>();

// --- the two formatters -----------------------------------------------------------------------

let parser: Environment | undefined;

/** The engine's own settings, so what parses here is what it runs. */
function parsed(expression: string): unknown {
  parser ??= new Environment({
    unlistedVariablesAreDyn: true,
    homogeneousAggregateLiterals: false,
    enableOptionalTypes: true,
  });
  return parser.parse(expression).ast;
}

/** The parse without where each part was: two expressions that differ only in layout give the same. */
function shape(ast: unknown): string {
  return JSON.stringify(ast, (key, value) =>
    key === "pos" || key === "start" || key === "end" || key === "input" || key === "parent"
      ? undefined
      : typeof value === "bigint"
        ? `${value}n`
        : value,
  );
}

const firstLine = (error: unknown) =>
  ((error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "").trim();

/**
 * A CEL expression with its maps and lists one entry per line, indented by two spaces, without a
 * comma after the last; a literal that fits in {@link BEAUTIFY_WIDTH} characters on one line.
 * Everything else (strings, numbers, operators, comments) is kept as written. Beautifying twice
 * gives the same text. An expression that does not parse is not changed.
 */
export function beautifyExpression(expression: string): Beautified {
  if (expression.trim() === "") return { ok: true, text: expression };
  let before: unknown;
  try {
    before = parsed(expression);
  } catch (error) {
    return { ok: false, reason: firstLine(error) };
  }
  const printer = new Printer();
  printer.sequence(tokenize(expression.trim()), true);
  const text = printer.out;
  try {
    if (shape(parsed(text)) === shape(before)) return { ok: true, text };
  } catch {
    // Laid out wrong: never given back.
  }
  return { ok: true, text: expression };
}

/**
 * JSON indented by two spaces, one member or element per line, as `JSON.stringify(value, null, 2)`
 * lays it out, but with numbers, escapes and repeated keys kept as written. Text that is not JSON
 * is not changed.
 */
export function beautifyJson(text: string): Beautified {
  if (text.trim() === "") return { ok: true, text };
  try {
    JSON.parse(text);
  } catch (error) {
    return { ok: false, reason: firstLine(error) };
  }
  let out = "";
  let depth = 0;
  const newline = () => `\n${INDENT.repeat(depth)}`;
  const source = text.trim();
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i] as string;
    if (char === '"') {
      let end = i + 1;
      while (source[end] !== '"') end += source[end] === "\\" ? 2 : 1;
      out += source.slice(i, end + 1);
      i = end;
    } else if (char === "{" || char === "[") {
      // An empty one stays as `{}`.
      const rest = source.slice(i + 1).trimStart();
      if (rest[0] === (char === "{" ? "}" : "]")) {
        out += char === "{" ? "{}" : "[]";
        i = source.indexOf(rest[0] as string, i + 1);
      } else {
        depth += 1;
        out += char + newline();
      }
    } else if (char === "}" || char === "]") {
      depth -= 1;
      out += newline() + char;
    } else if (char === ",") out += `,${newline()}`;
    else if (char === ":") out += ": ";
    else if (!/\s/.test(char)) out += char;
  }
  return { ok: true, text: out };
}
