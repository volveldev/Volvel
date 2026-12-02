import type { JSONValue } from "@volvel/assistant";
import { type DocHit, type ProductDocs, productDocs } from "../docs/product-docs.js";
import type { Kernel } from "../kernel.js";
import { type ScreenContext, screenWords } from "./screen.js";
import type { AssistantTool, ToolSource } from "./tools.js";

/**
 * The assistant's tools that answer from the product's own documentation and from the screen the
 * person is on (#263). All three only read, so they run at once. The docs are public on the
 * instance, so anyone with the assistant has them; where the person is comes from what the
 * console sent with their message, and names what they look at without widening what any tool
 * may read.
 */

/** What both docs tools say when the console's build, and so the docs, is not on the instance. */
export const DOCS_NOT_INSTALLED = "The product's documentation is not installed on this instance.";

/** The most a search answers. */
export const SEARCH_MAX = 8;
/** The most of a page's Markdown that is sent. */
export const PAGE_MAX_BYTES = 40 * 1024;

/** The link that opens a page in the console's help panel, beside the screen the person is on. */
export const helpLink = (path: string) => `?help=${path}`;
/** The page's own address on the instance. */
export const docsLink = (url: string) => `/docs/${url}`;

const hitOf = (hit: DocHit) => ({
  title: hit.title,
  path: hit.path,
  help: helpLink(hit.path),
  docs: docsLink(hit.place),
  excerpt: hit.excerpt,
});

/** Cut to `max` bytes of UTF-8, never inside a character. */
function cut(text: string, max: number): { text: string; cut: boolean } {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= max) return { text, cut: false };
  return { text: bytes.subarray(0, max).toString("utf8").replace(/�+$/, ""), cut: true };
}

/** The pages nearest an address no page answers to: by its words, then by its last part. */
function nearest(docs: ProductDocs, address: string): DocHit[] {
  const words = address
    .replace(/[^a-z0-9]+/gi, " ")
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 1 && word !== "md" && word !== "docs" && word !== "help");
  const tries = [words.join(" "), ...words.slice().reverse()];
  const found = new Map<string, DocHit>();
  for (const query of tries) {
    if (query === "" || found.size >= 3) continue;
    for (const hit of docs.searchDocs(query, { limit: 3 }) ?? []) {
      if (found.size < 3 && !found.has(hit.path)) found.set(hit.path, hit);
    }
  }
  return [...found.values()];
}

export function docsTools(docs: ProductDocs): AssistantTool[] {
  return [
    {
      name: "search_docs",
      description:
        "Searches the product's own documentation: how Volvel works, its screens and its words. Use it for any question about the product, then read the best page with read_doc_page and link to it. Answers at most 8 pages, best first, each with its title, a `help` link that opens it in the console's help panel and a `docs` link to its page on the instance.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            minLength: 1,
            maxLength: 200,
            description: "A few words, as a person would search: `wait for an approval`.",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: SEARCH_MAX,
            description: `How many pages, at most ${SEARCH_MAX}.`,
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
      call: async (input) => {
        const query = String(input.query);
        const limit = Math.min(Number(input.limit ?? SEARCH_MAX), SEARCH_MAX);
        const hits = docs.searchDocs(query, { limit });
        if (!hits) return DOCS_NOT_INSTALLED;
        if (hits.length === 0) {
          return `Nothing in the product's documentation matches "${query}". Try fewer or other words.`;
        }
        return { pages: hits.map(hitOf) } as unknown as JSONValue;
      },
    },
    {
      name: "read_doc_page",
      description:
        "Reads one page of the product's documentation as Markdown, by the `path` search_docs gave (or its `/docs/` address). A page that moved is followed to where it is now. Link to the page in your answer with its `help` or `docs` link.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {
          path: {
            type: "string",
            minLength: 1,
            maxLength: 300,
            description: "The page's path, as search_docs gave it: `operate/approvals`.",
          },
        },
        required: ["path"],
        additionalProperties: false,
      },
      call: async (input) => {
        const asked = String(input.path);
        const page = docs.readDocPage(asked);
        if (page === undefined) return DOCS_NOT_INSTALLED;
        if (page === "missing") {
          const near = nearest(docs, asked);
          return {
            error: `There is no page "${asked}" in the product's documentation.${
              near.length > 0 ? " These are the nearest:" : " Search for it with search_docs."
            }`,
            nearest: near.map(hitOf),
          } as unknown as JSONValue;
        }
        const body = cut(page.markdown, PAGE_MAX_BYTES);
        return {
          title: page.title,
          path: page.path,
          help: helpLink(page.path),
          docs: docsLink(page.url),
          ...(page.movedFrom !== undefined
            ? { moved: `The page moved from "${page.movedFrom}"; this is where it is now.` }
            : {}),
          markdown: body.text,
          ...(body.cut
            ? { cut: "The page is longer than 40 KB, and only its start is here." }
            : {}),
        };
      },
    },
  ];
}

/** The tool that says where the person is: from the screen kept with their latest message. */
export function whereAmITool(
  kernel: Kernel,
  chat: { conversationId: string; tenantId: string },
): AssistantTool {
  return {
    name: "where_am_i",
    description:
      'Says where the person is in the console as they sent their latest message: the workspace, the area and screen, the object open (a flow, a script, a run…) and the step selected in the flow editor. Use it when they say "this", "here" or "what am I looking at". It reads nothing else: read the object itself with the other tools.',
    effect: "read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    call: async () => {
      const row = await kernel.db
        .selectFrom("assistant_message")
        .select(["context"])
        .where("conversation_id", "=", chat.conversationId)
        .where("tenant_id", "=", chat.tenantId)
        .where("role", "=", "user")
        .orderBy("seq", "desc")
        .limit(1)
        .executeTakeFirst();
      const screen = (row?.context ?? null) as ScreenContext | null;
      if (!screen || Object.keys(screen).length === 0) {
        return "The console did not say where the person is with their latest message. Ask them, or answer without it.";
      }
      const topic = screen.topic ? helpTopicPage(kernel, screen.topic) : undefined;
      return {
        where: screenWords(screen),
        ...(screen.workspaceSlug ? { workspace: screen.workspaceSlug } : {}),
        ...(screen.object
          ? {
              object: {
                kind: screen.object.kind,
                ref: screen.object.ref,
                ...(screen.object.title ? { title: screen.object.title } : {}),
              },
            }
          : {}),
        ...(screen.step ? { step: screen.step } : {}),
        ...(topic ? { help: topic } : {}),
      } as unknown as JSONValue;
    },
  };
}

/** The page of the help the screen's topic opens, with its links: what to read first about it. */
function helpTopicPage(kernel: Kernel, topic: string) {
  const here = productDocs(kernel.config).open();
  const path = here?.pkg.manifest.topics?.[topic];
  if (!here || !path) return undefined;
  const page = here.pkg.set.pages.get(path);
  if (!page) return undefined;
  return {
    title: page.frontmatter.title,
    path,
    help: helpLink(path),
  };
}

/** The docs tools, and where the person is: for everyone who has the assistant. */
export const docsAndScreenTools: ToolSource = async (kernel, _caller, _workspace, chat) => [
  ...docsTools(productDocs(kernel.config)),
  ...(chat ? [whereAmITool(kernel, chat)] : []),
];
