import { Button, Dialog } from "@volvel/ui";
import { ask } from "../ask.tsx";
import { OneTimeSecret } from "./OneTimeSecret.tsx";
import { Time } from "./Time.tsx";

/** A one-time password link as the server answers it, a member's and an end user's alike. */
export interface MadeLink {
  /** Null when the link was emailed to the person: then only they have it. */
  url: string | null;
  expiresAt: string;
  emailed: boolean;
  /** The provider an end user must sign in with: the link then leads there, and sets no password. */
  signsInWith?: string | null;
}

/** `reset` for an account that has a password, `invite` for one that has none yet. */
export type LinkPurpose = "invite" | "reset";

/** What a password reset link is called and does, wherever one is made: for a member or an end user. */
export const RESET_LINK = {
  action: "Create a password reset link",
  title: (email: string) => `Create a password reset link for ${email}?`,
  text: "Whoever opens the link chooses a new password for them, once, within two hours. Using it ends all their other sign-ins, and a link made before this one stops working. Nobody sees the password. Where this instance sends mail the link is emailed to them; where it does not, you are shown it once to pass on.",
};

/** Asks before a reset link is made, saying what it does. */
export const askForResetLink = (email: string) =>
  ask.confirm({ title: RESET_LINK.title(email), text: RESET_LINK.text, action: RESET_LINK.action });

/**
 * A password link that was just made: said to be emailed, or shown once to copy where the instance
 * sends no mail. The one dialog for a member's reset link, an end user's and an invitation (#935).
 */
export function PasswordLinkDialog({
  link,
  onClose,
}: {
  link: (MadeLink & { email: string; purpose: LinkPurpose }) | undefined;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={link !== undefined}
      onClose={onClose}
      title={link?.purpose === "invite" ? "Invitation link" : "Password reset link"}
      {...(link
        ? {
            description: link.signsInWith
              ? `${link.email} signs in with ${link.signsInWith}: passwords are turned off for them. The link opens a page that sends them there.`
              : `Whoever opens it chooses ${link.purpose === "invite" ? "the" : "a new"} password for ${link.email}.`,
          }
        : {})}
    >
      {link ? (
        <div className="flex flex-col gap-3">
          {link.url ? (
            <OneTimeSecret value={link.url} noun="link" focusCopy>
              <p className="m-0">
                This instance sends no mail, so pass the link on yourself. It works once, until{" "}
                <Time value={link.expiresAt} mode="stamp" zone />.
              </p>
            </OneTimeSecret>
          ) : (
            <p className="m-0 [overflow-wrap:anywhere]">
              It was emailed to {link.email}. It works once, until{" "}
              <Time value={link.expiresAt} mode="stamp" zone />. The link is not shown here.
            </p>
          )}
          <div className="flex justify-end">
            <Button
              variant="primary"
              {...(link.url ? {} : { "data-autofocus": "" })}
              onClick={onClose}
            >
              Done
            </Button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
