/**
 * The parser's mistakes in plain words. cel-js says "Expected IDENTIFIER, got EOF"; a person reads
 * `"trigger." needs a name after the dot`. Each of the parser's codes is mapped here, and anything
 * it may say that is not is "this isn't a complete expression yet". The words are a checker
 * message's: lowercase first, code in double quotes, no full stop.
 */

import { lastLineHas } from "./last-line.js";

/** What the parser threw: its code, its words, and where. */
export interface ParserError {
  code?: string | undefined;
  message?: string | undefined;
  range?: { start: number; end: number } | undefined;
}

/** What is said when the parser's mistake is not one this table knows. */
export const INCOMPLETE = "this isn't a complete expression yet";

/** The parser's names for what closes a bracket, and what opens it. */
const CLOSERS: Record<string, [open: string, close: string]> = {
  RPAREN: ["(", ")"],
  RBRACKET: ["[", "]"],
  RBRACE: ["{", "}"],
};

/** The operators an expression may end on by mistake, as the parser names them. */
const OPERATORS = /(?:==|!=|<=|>=|&&|\|\||[-+*/%<>!?:,]|\bin)\s*$/;

/** A path just before `end`: `trigger`, `quote.lines`, `steps.x.output`. */
const CHAIN = /[A-Za-z_][A-Za-z0-9_]*(?:\.\??[A-Za-z_][A-Za-z0-9_]*)*$/;

const quoted = (text: string) => `"${text}"`;

/** The words for what the parser could not read in `expression`. */
export function plainParseError(expression: string, error: ParserError): string {
  const message = ((error.message ?? "").split("\n")[0] ?? "").trim();
  const start = Math.max(0, Math.min(error.range?.start ?? expression.length, expression.length));
  const end = Math.max(start, Math.min(error.range?.end ?? start, expression.length));
  const at = expression.slice(start, end).trim();
  const before = expression.slice(0, start).trimEnd();
  const code = error.code ?? "";

  if (code === "expected_token") {
    const [, wanted = "", got = ""] = /^Expected (\w+), got (\w+)/.exec(message) ?? [];
    if (wanted === "IDENTIFIER") {
      const dot = before.endsWith(".?") ? ".?" : before.endsWith(".") ? "." : "";
      if (dot) {
        const receiver = before.slice(0, before.length - dot.length).match(CHAIN)?.[0];
        return receiver
          ? `${quoted(`${receiver}${dot}`)} needs a name after the dot`
          : "a dot needs a name after it";
      }
      return "a name is missing here";
    }
    const closer = CLOSERS[wanted];
    if (closer) return `a ${quoted(closer[0])} is not closed: end it with ${quoted(closer[1])}`;
    if (wanted === "COLON") return `a key in ${quoted("{…}")} needs a ${quoted(":")} and its value`;
    if (got !== "EOF" && at) return `${quoted(at)} is not expected here`;
    return INCOMPLETE;
  }
  if (code === "unexpected_token") {
    if (/EOF$/.test(message) || at === "") {
      const operator = before.match(OPERATORS)?.[0]?.trim();
      if (operator && operator !== ",") return `${quoted(operator)} needs a value after it`;
      return INCOMPLETE;
    }
    return `${quoted(at)} is not expected here`;
  }
  if (code === "unexpected_character") {
    // Something left over after a whole expression (`a b`): the parser quotes it.
    if (lastLineHas(message, ": '", "'") && /^[\w'"]/.test(at))
      return `${quoted(at)} is not expected here`;
    const character = at || (/:\s*'?(.)'?$/.exec(message)?.[1] ?? "");
    return character ? `${quoted(character)} can't be used in an expression` : INCOMPLETE;
  }
  if (code === "unterminated_string" || code === "unterminated_triple_quoted_string") {
    return "a text value is not closed: end it with the quote it starts with";
  }
  if (code === "newline_in_string") {
    return `text in quotes stays on one line: write ${quoted("\\n")} for a new line`;
  }
  if (/^invalid_(number|integer|hex_integer|exponent)$/.test(code)) {
    return at ? `${quoted(at)} is not a number` : "this number is not written right";
  }
  if (code === "reserved_identifier") {
    const name = at || (/:\s*(\S+)$/.exec(message)?.[1] ?? "");
    return `${quoted(name)} is a reserved word: it can't be used as a name`;
  }
  if (/escape|surrogate/.test(code)) {
    return at ? `${quoted(at)} is not something text can hold after a ${quoted("\\")}` : INCOMPLETE;
  }
  return INCOMPLETE;
}

/**
 * Whether a checker's sentence is one of the parser's, in this table's words: the expression
 * could not be read, as against read and found wrong. The console sorts a refusal by it.
 */
export const PARSE_SENTENCE =
  /needs a name after the dot|a dot needs a name after it|^a name is missing here|is not closed: end it with|needs a ":" and its value|is not expected here$|needs a value after it$|can't be used in an expression$|^a text value is not closed|^text in quotes stays on one line|is not a number$|^this number is not written right|is a reserved word: it can't be used as a name|is not something text can hold after|^this isn't a complete expression yet/;
