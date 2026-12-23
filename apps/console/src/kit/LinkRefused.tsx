import { Button } from "@volvel/ui";
import type { ReactNode } from "react";
import type { ApiError } from "../api.ts";
import { failureText } from "../ask.tsx";

/** Why a mailed link's page has nothing to do: the link is of no more use, or it could not be looked at this time. */
export interface Refused {
  title: string;
  text: string;
  /** Whether opening it again may work. */
  again: boolean;
}

/**
 * What a mailed link's refusal says. `gone` is for a link that is used, over or not one; `links` is
 * what the limit counts, in words: "Password links".
 */
export function refusedLink(
  error: ApiError,
  { gone, links }: { gone: { title: string; text: string }; links: string },
): Refused {
  if (error.status === 410 || error.status === 400) return { ...gone, again: false };
  if (error.status === 429) {
    return { title: "Too many tries", text: `${tooManyLinks(links)} then try again.`, again: true };
  }
  return { title: "The link could not be checked", text: failureText(error), again: true };
}

/**
 * The start of what a page says past the limit, up to what to do then. The limit counts in windows
 * of one minute, so a minute from now is always past its end.
 */
export const tooManyLinks = (links: string) =>
  `${links} were used too many times from your network in one minute. Wait one minute,`;

/** A refused link's page: why, a way to try again where that may work, and the way on (`children`). */
export function LinkRefused({
  refused,
  onAgain,
  heading,
  children,
}: {
  refused: Refused;
  onAgain: () => void;
  /** The size of the page's own headings. */
  heading: "text-title" | "text-display-lg";
  children: ReactNode;
}) {
  return (
    <>
      <h1 className={`m-0 ${heading}`}>{refused.title}</h1>
      <p className="m-0 text-ink-muted">{refused.text}</p>
      {refused.again ? (
        <div>
          <Button onClick={onAgain}>Try again</Button>
        </div>
      ) : null}
      <p className="m-0">{children}</p>
    </>
  );
}
