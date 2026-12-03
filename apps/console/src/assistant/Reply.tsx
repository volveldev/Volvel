import { parse, registry } from "@volvel/markup";
import type { Components } from "@volvel/markup/react";
import { Doc } from "@volvel/ui";
import { ExternalLink } from "lucide-react";
import { useMemo } from "react";
import remend from "remend";
import { openHelpFromChat } from "../help/store.ts";
import { navigate } from "../router.tsx";

/**
 * Closes what a reply still being written leaves open (#289): an unclosed `**`, a backtick, a code
 * fence, a half-written link, so the text so far is drawn as it will end and not as raw marks.
 * A link whose address is not whole yet is its words alone, so the link filter never sees half a
 * URL. Only the streaming tail is repaired: once the reply ends, the stored text is read as it is.
 */
export function repairStreaming(text: string): string {
  return remend(text, { linkMode: "text-only" });
}

/** No component may be drawn in a reply: `::name` is shown as words, never run. */
const NO_COMPONENTS = registry([]);

/** Where a link in a reply goes: the help beside the work, a screen of the console, or elsewhere. */
function ReplyLink({
  href,
  external,
  title,
  children,
}: Parameters<NonNullable<Components["link"]>>[0]) {
  const className = "text-action underline underline-offset-2 hover:no-underline";
  if (external) {
    // A link that leaves the instance says so, to the eye and to a screen reader.
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        title={title ?? href}
        className={className}
      >
        {children}
        <ExternalLink aria-hidden="true" size={14} className="ml-0.5 inline align-text-bottom" />
        <span className="sr-only"> (opens another site)</span>
      </a>
    );
  }
  const help = /^\?help=(.+)$/.exec(href)?.[1];
  const inConsole = href.startsWith("/") && !href.startsWith("//") && !href.startsWith("/docs");
  return (
    <a
      href={href}
      {...(title ? { title } : {})}
      className={className}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        if (help) {
          // A page of the help opens in the slot's Help tab, beside the screen.
          event.preventDefault();
          // docs:dynamic a page the assistant linked to: pageFor answers for one it does not know
          openHelpFromChat(decodeURIComponent(help));
        } else if (inConsole) {
          event.preventDefault();
          navigate(href);
        }
      }}
    >
      {children}
    </a>
  );
}

const COMPONENTS: Components = { link: ReplyLink };

/**
 * The assistant's words, read by `@volvel/markup` as everything else is: no picture is loaded, no
 * HTML is markup, no component is drawn, and a link is one only when `safeHref` lets it be.
 * Nothing the model wrote is fetched by the browser.
 */
export function ReplyText({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const source = streaming ? repairStreaming(text) : text;
  const tree = useMemo(() => parse(source), [source]);
  return (
    <div className="vx-reply min-w-0 text-body-sm [overflow-wrap:anywhere]">
      <Doc
        tree={tree}
        profile="description"
        registry={NO_COMPONENTS}
        headingTop={3}
        image={() => null}
        components={COMPONENTS}
      />
    </div>
  );
}
