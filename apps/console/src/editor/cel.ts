/**
 * The CEL language in Monaco, for the flow editor's expression fields. Loaded with Monaco, never
 * in the first script. It registers the language once; each field's model has its own scope,
 * found by the model's address, because a flow page has many editors at once (a step's, a
 * start filter's with `event`, a foreach's with `item`).
 *
 * What it says comes from `celCompletion.ts`, as plain functions: completions that list what is
 * there, a hover that says what a name is, and markers that underline what is wrong. There is no
 * code action: the editor shows, the person types.
 */
import { beautifyExpression, EXPRESSION_FUNCTIONS, EXPRESSION_NAMES } from "@volvel/manifest";
import {
  type CelItemKind,
  type CelMarker,
  type CelSource,
  celHover,
  celItems,
} from "./celCompletion.ts";
import { monaco } from "./monaco.ts";

export const CEL = "cel";
const OWNER = "volvel-cel";

/** The scope of each model, by its address. Set by the field that owns the model, deleted when it goes. */
const sources = new Map<string, () => CelSource | undefined>();
let registered = false;

/** Gives a model its scope. The returned function takes it away again. */
export function setCelScope(uri: monaco.Uri, source: () => CelSource | undefined): () => void {
  register();
  const key = uri.toString();
  sources.set(key, source);
  return () => {
    sources.delete(key);
  };
}

const KINDS: Record<CelItemKind, monaco.languages.CompletionItemKind> = {
  field: monaco.languages.CompletionItemKind.Field,
  step: monaco.languages.CompletionItemKind.Reference,
  start: monaco.languages.CompletionItemKind.Struct,
  function: monaco.languages.CompletionItemKind.Function,
  keyword: monaco.languages.CompletionItemKind.Keyword,
  value: monaco.languages.CompletionItemKind.EnumMember,
};

/** Characters that open a place for a field's allowed values: after `== `, an open quote, `[` or `, `. */
const VALUE_TRIGGERS = new Set([" ", "'", '"', ","]);

function register() {
  if (registered) return;
  registered = true;
  monaco.languages.register({ id: CEL });
  const functions = EXPRESSION_FUNCTIONS.map((one) => one.name);
  const roots = EXPRESSION_NAMES.map((one) => one.name);
  monaco.languages.setMonarchTokensProvider(CEL, {
    keywords: ["true", "false", "null", "in"],
    functions,
    roots,
    tokenizer: {
      root: [
        [/'(?:[^'\\]|\\.)*'/, "string.cel"],
        [/"(?:[^"\\]|\\.)*"/, "string.cel"],
        [/\d+(?:\.\d+)?(?:[eE][+-]?\d+)?[uU]?/, "number.cel"],
        [
          /[A-Za-z_][A-Za-z0-9_]*(?=\s*\()/,
          { cases: { "@functions": "function.cel", "@default": "identifier" } },
        ],
        [
          /[A-Za-z_][A-Za-z0-9_]*/,
          {
            cases: {
              "@keywords": "keyword.cel",
              "@roots": "root.cel",
              "@default": "identifier",
            },
          },
        ],
        [/[+\-*/%<>=!&|?:]+/, "operator.cel"],
        [/[()[\]{}.,]/, "delimiter"],
      ],
    },
  } as monaco.languages.IMonarchLanguage);
  monaco.languages.setLanguageConfiguration(CEL, {
    brackets: [
      ["(", ")"],
      ["[", "]"],
      ["{", "}"],
    ],
    autoClosingPairs: [
      { open: "(", close: ")" },
      { open: "[", close: "]" },
      { open: "{", close: "}" },
      { open: "'", close: "'", notIn: ["string"] },
      { open: '"', close: '"', notIn: ["string"] },
    ],
    surroundingPairs: [
      { open: "(", close: ")" },
      { open: "[", close: "]" },
      { open: "'", close: "'" },
      { open: '"', close: '"' },
    ],
  });

  monaco.languages.registerCompletionItemProvider(CEL, {
    triggerCharacters: [".", "?", "[", ...VALUE_TRIGGERS],
    provideCompletionItems(model, position, context) {
      const source = sources.get(model.uri.toString())?.();
      if (!source) return { suggestions: [] };
      const text = model.getValue();
      const all = celItems(text, model.getOffsetAt(position), source);
      // A space or a quote opens the list only where a field's values go, not after every word.
      const items =
        context.triggerCharacter && VALUE_TRIGGERS.has(context.triggerCharacter)
          ? all.filter((one) => one.kind === "value")
          : all;
      return {
        suggestions: items.map((one) => {
          const start = model.getPositionAt(one.range.start);
          const end = model.getPositionAt(one.range.end);
          return {
            label: {
              label: one.label,
              detail: one.detail ? `  ${one.detail}` : "",
              ...(one.sample ? { description: one.sample } : {}),
            },
            kind: KINDS[one.kind],
            detail: one.detail,
            documentation: { value: one.documentation },
            insertText: one.insertText,
            // The dot is part of what is replaced, so it is part of what is matched.
            filterText: one.insertText,
            sortText: one.sortText,
            range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
          };
        }),
      };
    },
  });

  // "Beautify", and Shift+Alt+F: the maps and lists one entry per line. One edit, so one undo.
  monaco.languages.registerDocumentFormattingEditProvider(CEL, {
    displayName: "Beautify",
    provideDocumentFormattingEdits(model) {
      const text = model.getValue();
      const result = beautifyExpression(text);
      if (!result.ok || result.text === text) return [];
      return [{ range: model.getFullModelRange(), text: result.text }];
    },
  });

  monaco.languages.registerHoverProvider(CEL, {
    provideHover(model, position) {
      const source = sources.get(model.uri.toString())?.();
      if (!source) return null;
      const said = celHover(model.getValue(), model.getOffsetAt(position), source);
      if (!said) return null;
      const start = model.getPositionAt(said.range.start);
      const end = model.getPositionAt(said.range.end);
      return {
        range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
        contents: [{ value: said.markdown }],
      };
    },
  });
}

/** Draws the checker's mistakes under the words they are about. Offsets, not lines. */
export function setCelMarkers(model: monaco.editor.ITextModel, markers: readonly CelMarker[]) {
  monaco.editor.setModelMarkers(
    model,
    OWNER,
    markers.map((one) => {
      const start = model.getPositionAt(one.range.start);
      const end = model.getPositionAt(one.range.end);
      return {
        startLineNumber: start.lineNumber,
        startColumn: start.column,
        endLineNumber: end.lineNumber,
        endColumn: end.column,
        message: one.message,
        severity:
          one.severity === "error" ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
      };
    }),
  );
}
