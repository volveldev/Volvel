import { Button } from "@volvel/ui";
import { useState } from "react";
import { api } from "../api.ts";
import { notify } from "../ask.tsx";
import { type Needs, useNeeds } from "./Can.tsx";
import { askForResetLink, type MadeLink, PasswordLinkDialog, RESET_LINK } from "./PasswordLink.tsx";

/**
 * "Make a password reset link" for a member: the one way a member's password is reset. It asks
 * first, says what happens, and then either says the link was emailed or shows it once to copy.
 * `path` is the route that makes it: a tenant's for its members, the instance's for any member.
 * `blocked` is why the server would refuse this one member's link, when that is known: the button
 * is off and says it.
 */
export function MemberResetLink({
  path,
  email,
  needs,
  blocked,
}: {
  path: string;
  email: string;
  needs: Needs;
  blocked?: string | undefined;
}) {
  const may = useNeeds(needs);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<MadeLink>();
  const reason = may.reason ?? blocked;
  const make = async () => {
    if (!(await askForResetLink(email))) return;
    setBusy(true);
    try {
      setMade(await api.post<MadeLink>(path, {}));
    } catch (error) {
      notify.error(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        size="small"
        loading={busy}
        disabled={!may.can || blocked !== undefined}
        {...(reason ? { tooltip: reason } : {})}
        onClick={() => void make()}
      >
        {RESET_LINK.action}
      </Button>
      <PasswordLinkDialog
        link={made ? { ...made, email, purpose: "reset" } : undefined}
        onClose={() => setMade(undefined)}
      />
    </>
  );
}
