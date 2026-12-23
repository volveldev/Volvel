import { Button, Closing, Dialog, Notice, SelectField } from "@volvel/ui";
import { useState } from "react";
import { type ApiError, api, useLoad, useLoadOf } from "../api.ts";
import { ask, notify } from "../ask.tsx";
import { useNeeds } from "../kit/Can.tsx";
import { CollectionView } from "../kit/CollectionView.tsx";
import { Inspector, KeyValues, SectionLabel } from "../kit/layout.tsx";
import {
  askForResetLink,
  type LinkPurpose,
  type MadeLink,
  PasswordLinkDialog,
  RESET_LINK,
} from "../kit/PasswordLink.tsx";
import { useBackFromEmptyPage } from "../kit/paged.tsx";
import { noMatch, SearchBox } from "../kit/SearchBox.tsx";
import { StatePill, Tag } from "../kit/status.tsx";
import { Time } from "../kit/Time.tsx";
import { Truncate } from "../kit/Truncate.tsx";
import { useOnce } from "../kit/useOnce.ts";
import { CreateDialog } from "../ListScreen.tsx";
import { useUrlParam } from "../router.tsx";
import { AttributesDialog } from "./Groups.tsx";
import type { Framed } from "./Members.tsx";

interface EndUser {
  id: string;
  email: string;
  name: string;
  hasPassword: boolean;
  /** An identity provider that is on signs them in: they need no password and no invitation. */
  signsInWithProvider?: boolean;
  /** When the address was proved: a mailed link was used, or an identity provider vouched for it. */
  emailProvedAt?: string | null;
  /** Signed up where the instance sends mail, and has not used the mailed link: cannot sign in yet. */
  awaitingProof?: boolean;
  attributes: Record<string, string>;
  groups: string[];
  disabled: boolean;
  lastSignedInAt: string | null;
  createdAt: string;
}
/** A link that was just made, and what it is for. It is shown once. */
interface ShownLink extends MadeLink {
  email: string;
  purpose: LinkPurpose;
}

const PAGE = 50;

interface Address {
  id: string;
  hostname: string;
  enabled: boolean;
}
const THIS_INSTANCE = "This instance's own address";

/** Which of the tenant's addresses a link is built on. Asked only when there is a choice. */
function AddressDialog({
  asked,
  addresses,
  onClose,
  onChosen,
}: {
  asked: { email: string; purpose: LinkPurpose } | undefined;
  addresses: Address[];
  onClose: () => void;
  onChosen: (domainId: string | undefined) => void;
}) {
  const [chosen, setChosen] = useState("");
  // It stands in for the question a reset link asks where there is no address to choose.
  const reset = asked?.purpose === "reset";
  return (
    <Dialog
      open={asked !== undefined}
      onClose={onClose}
      title={reset ? RESET_LINK.title(asked.email) : "Invitation link"}
      description={
        reset
          ? RESET_LINK.text
          : `Whoever opens it lands on the address you choose. For ${asked?.email ?? "them"}.`
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          onChosen(chosen || undefined);
        }}
      >
        <SelectField
          name="domainId"
          label="On which address"
          options={[
            { value: "", label: THIS_INSTANCE },
            ...addresses.map((one) => ({ value: one.id, label: one.hostname })),
          ]}
          value={chosen}
          hint="The tenant's own hostnames that are enabled. The link works on the one you pick."
          onChange={setChosen}
        />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary">
            {reset ? RESET_LINK.action : "Create link"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const failed = (error: unknown) => {
  const failure = error as ApiError;
  return [failure.message, ...(failure.fields ?? []).map((field) => field.message)].join(" ");
};

function Status({ user }: { user: EndUser }) {
  if (user.disabled) return <StatePill state="disabled" />;
  if (user.awaitingProof) return <StatePill state="awaiting_proof" />;
  // Invited until they have used the invitation, or signed in with a provider.
  if (!user.hasPassword && !user.signsInWithProvider && !user.lastSignedInAt)
    return <StatePill state="invited" />;
  return <StatePill state="active" />;
}

export function EndUsers({ base, framed }: { base: string; framed?: Framed }) {
  const [search, setSearch] = useUrlParam("q", "");
  // The cursor of each page opened so far, so that Previous can go back.
  const [trail, setTrail] = useState<(string | null)[]>([null]);
  const [inviting, setInviting] = useState(false);
  const [link, setLink] = useState<ShownLink>();
  const [attributesOf, setAttributesOf] = useState<EndUser>();
  /** What was refused, and for whom: said in their panel while it is open. */
  const [problem, setProblem] = useState<{ of: string; text: string }>();
  const [selected, setSelected] = useUrlParam("user", undefined, { push: true });
  const [addressFor, setAddressFor] = useState<{
    user: EndUser;
    purpose: LinkPurpose;
  }>();
  // Someone who may not read the domains has no choice to make: links are built as they always were.
  const domains = useLoad<{ items: Address[] }>(`${base}/domains`);
  const addresses = (domains.data?.items ?? []).filter((one) => one.enabled);

  const query = new URLSearchParams({ limit: String(PAGE) });
  const cursor = trail[trail.length - 1];
  if (cursor) query.set("cursor", cursor);
  if (search.trim()) query.set("search", search.trim());
  const page = useLoad<{ items: EndUser[]; nextCursor: string | null }>(
    `${base}/end-users?${query}`,
  );
  const rows = page.data?.items ?? [];
  const previous = () => setTrail((current) => current.slice(0, -1));
  const goingBack = useBackFromEmptyPage(page, cursor, previous);

  const act = async (user: EndUser, run: () => Promise<unknown>) => {
    setProblem(undefined);
    try {
      await run();
      page.reload();
    } catch (error) {
      setProblem({ of: user.id, text: failed(error) });
    }
  };
  const [makeLinkOn, makingLink] = useOnce(
    (user: EndUser, purpose: LinkPurpose, domainId?: string) =>
      act(user, async () => {
        const made = await api.post<MadeLink>(`${base}/end-users/${user.id}/links`, {
          purpose,
          ...(domainId ? { domainId } : {}),
        });
        setLink({ ...made, email: user.email, purpose });
      }),
  );
  const makeLink = async (user: EndUser, purpose: LinkPurpose) => {
    if (addresses.length > 0) return setAddressFor({ user, purpose });
    if (purpose === "reset" && !(await askForResetLink(user.email))) return;
    return makeLinkOn(user, purpose);
  };
  const actions = (user: EndUser) => [
    {
      label: "Rename",
      onSelect: async () => {
        const name = await ask.prompt({
          title: `Rename ${user.email}`,
          text: "The name is what people see beside their email. Their email, what they were given and their sign-in are not touched.",
          label: "Name",
          initial: user.name,
          action: "Rename",
          required: false,
        });
        if (name === null || name.trim() === user.name) return;
        return act(user, async () => {
          await api.patch(`${base}/end-users/${user.id}`, { name: name.trim() });
          notify.success(name.trim() ? `Now called ${name.trim()}.` : "Their name is cleared.");
        });
      },
    },
    {
      label: "Attributes",
      onSelect: () => setAttributesOf({ ...user, attributes: user.attributes ?? {} }),
    },
    // A disabled account cannot be sent a link: enable it first.
    ...(user.disabled
      ? []
      : user.hasPassword
        ? [
            {
              label: RESET_LINK.action,
              busy: makingLink,
              onSelect: () => makeLink(user, "reset"),
            },
          ]
        : // Someone a provider signs in has no password to set: a link would add one beside it.
          // When their provider is removed or off, a link is their only way back in.
          user.signsInWithProvider
          ? []
          : [
              {
                label: "New invitation link",
                busy: makingLink,
                onSelect: () => makeLink(user, "invite"),
              },
            ]),
    user.disabled
      ? {
          label: "Enable",
          onSelect: () =>
            act(user, async () => {
              await api.patch(`${base}/end-users/${user.id}`, { disabled: false });
              notify.success(`${user.email} can sign in again.`);
            }),
        }
      : {
          label: "Disable",
          onSelect: async () => {
            const sure = await ask.confirm({
              title: `Disable ${user.email}?`,
              text: "They are signed out of every app now and cannot sign in until you enable them again. What they were given is kept.",
              action: "Disable",
              danger: true,
            });
            if (!sure) return;
            return act(user, async () => {
              await api.patch(`${base}/end-users/${user.id}`, { disabled: true });
              notify.success(`${user.email} can no longer sign in.`);
            });
          },
        },
    {
      label: "Delete",
      onSelect: async () => {
        const sure = await ask.confirm({
          title: `Delete ${user.email}?`,
          text: "They can no longer sign in, and access given to them is removed. Their rows in tables are kept.",
          action: "Delete",
          danger: true,
        });
        if (!sure) return;
        return act(user, () => api.delete(`${base}/end-users/${user.id}`));
      },
    },
  ];

  const listed = rows.find((row) => row.id === selected);
  // A link to someone past the pages loaded opens them all the same: they are read by themselves.
  // Closed, it gives nothing: a read kept from before would keep the panel open (#856).
  const alone = useLoadOf<EndUser>(
    selected && page.data && !listed ? `${base}/end-users/${selected}` : null,
  );
  const chosen = listed ?? alone.data;
  const pages =
    trail.length > 1 || page.data?.nextCursor ? (
      <div className="flex items-center gap-2 text-meta text-ink-muted">
        <span>Page {trail.length}</span>
        <Button size="small" disabled={trail.length <= 1} onClick={previous}>
          Previous
        </Button>
        <Button
          size="small"
          disabled={!page.data?.nextCursor}
          // While a page is read, what is shown is the page before it, and so is its cursor.
          loading={page.stale === true}
          onClick={() =>
            setTrail((current) => [...current, page.data?.nextCursor as string | null])
          }
        >
          Next
        </Button>
      </div>
    ) : null;

  const may = useNeeds({ base, permission: "end_user:write", what: "this tenant's end users" });
  return (
    <>
      <CollectionView<EndUser>
        title="End users"
        description="The people who sign in to this tenant's portal and apps: the client's own customers. They belong to this tenant alone, separate from members, and never see the console."
        actions={
          <Button variant="primary" onClick={() => setInviting(true)}>
            Invite an end user
          </Button>
        }
        toolbar={
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <SearchBox
                label="Find an end user"
                placeholder="Find by name or email"
                value={search}
                onChange={(value) => {
                  setSearch(value);
                  setTrail([null]);
                }}
                width="w-72"
              />
              {pages}
            </div>
            {problem && problem.of !== chosen?.id ? (
              <Notice tone="danger">{problem.text}</Notice>
            ) : null}
            {framed?.tabs}
          </div>
        }
        needs={{ base, permission: "end_user:write", what: "this tenant's end users" }}
        label="End users"
        rows={page.data && !goingBack ? rows : undefined}
        error={page.error}
        onRetry={page.reload}
        rowKey={(row) => row.id}
        selected={selected}
        onSelect={(row) => setSelected(row.id)}
        columns={[
          {
            header: "Email",
            cell: (row) => (
              <span className="flex min-w-0 flex-col">
                <Truncate className="font-medium">{row.email}</Truncate>
                {/* Under the address, not a column of its own: on a phone it is not cut off. */}
                {row.awaitingProof ? null : (
                  <span className="text-meta">
                    <StatePill state={row.emailProvedAt ? "email_proved" : "email_unproved"} />
                  </span>
                )}
                {row.name ? (
                  <span className="text-meta text-ink-muted md:hidden">{row.name}</span>
                ) : null}
              </span>
            ),
          },
          { header: "Name", priority: 3, cell: (row) => row.name },
          { header: "Status", cell: (row) => <Status user={row} /> },
          {
            header: "Groups",
            priority: 2,
            cell: (row) => (
              <span className="flex flex-wrap gap-1">
                {(row.groups ?? []).map((group) => (
                  <Tag key={group}>{group}</Tag>
                ))}
              </span>
            ),
          },
          {
            header: "Last signed in",
            priority: 3,
            cell: (row) =>
              row.lastSignedInAt ? (
                <Time value={row.lastSignedInAt} mode="ago" />
              ) : (
                <span className="text-ink-muted">Never</span>
              ),
          },
        ]}
        empty={
          search.trim()
            ? noMatch("end users", search, () => {
                setSearch(undefined);
                setTrail([null]);
              })
            : {
                title: "No end users yet",
                text: "Invite someone by email. They get a link to choose a password, and can then open the apps that are open to them.",
              }
        }
        inspector={
          <Inspector
            open={chosen !== undefined}
            label="End user"
            eyebrow="End user"
            title={chosen?.email}
            onClose={() => setSelected(undefined)}
            footer={
              chosen ? (
                <>
                  {/* Beside the buttons, not on the page: on a phone the panel covers the page. */}
                  {problem?.of === chosen.id ? (
                    <div className="basis-full">
                      <Notice tone="danger">{problem.text}</Notice>
                    </div>
                  ) : null}
                  <fieldset disabled={!may.can} className="contents">
                    {actions(chosen).map((action) => (
                      <Button
                        key={action.label}
                        size="small"
                        loading={"busy" in action && action.busy}
                        variant={action.label === "Delete" ? "danger" : "secondary"}
                        onClick={action.onSelect}
                      >
                        {action.label}
                      </Button>
                    ))}
                  </fieldset>
                </>
              ) : null
            }
          >
            {chosen ? (
              <div className="flex flex-col gap-5">
                <KeyValues
                  rows={[
                    { label: "Name", value: chosen.name || "Not given" },
                    { label: "Status", value: <Status user={chosen} /> },
                    {
                      label: "Email address",
                      value: chosen.emailProvedAt ? (
                        <StatePill
                          state="email_proved"
                          detail={<Time value={chosen.emailProvedAt} mode="stamp" />}
                        />
                      ) : (
                        <StatePill
                          state={chosen.awaitingProof ? "awaiting_proof" : "email_unproved"}
                        />
                      ),
                    },
                    {
                      label: "Last signed in",
                      value: chosen.lastSignedInAt ? (
                        <Time value={chosen.lastSignedInAt} mode="stamp" />
                      ) : (
                        "Never"
                      ),
                    },
                    { label: "Added", value: <Time value={chosen.createdAt} mode="stamp" /> },
                    {
                      label: "Groups",
                      value:
                        (chosen.groups ?? []).length > 0 ? (
                          <span className="flex flex-wrap gap-1">
                            {chosen.groups.map((group) => (
                              <Tag key={group}>{group}</Tag>
                            ))}
                          </span>
                        ) : (
                          "None"
                        ),
                    },
                  ]}
                />
                <div className="flex flex-col gap-2">
                  <SectionLabel>Attributes</SectionLabel>
                  {Object.keys(chosen.attributes ?? {}).length === 0 ? (
                    <p className="m-0 text-ink-muted">
                      None. A table's rules can match facts such as which customer they belong to.
                    </p>
                  ) : (
                    <KeyValues
                      rows={Object.entries(chosen.attributes).map(([name, value]) => ({
                        label: name,
                        value,
                        mono: true,
                      }))}
                    />
                  )}
                </div>
              </div>
            ) : null}
          </Inspector>
        }
      />
      <CreateDialog
        config={{
          action: "Invite an end user",
          description:
            "They get a link to choose their password. Inviting gives no access by itself: open an app to them under Access or in the repository.",
          fields: [
            { name: "email", label: "Email", type: "email" },
            { name: "name", label: "Name", required: false },
            ...(addresses.length > 0
              ? [
                  {
                    name: "domainId",
                    label: "On which address",
                    options: [
                      { value: "", label: THIS_INSTANCE },
                      ...addresses.map((one) => ({ value: one.id, label: one.hostname })),
                    ],
                    hint: "The link they are given opens on this address.",
                  },
                ]
              : []),
          ],
          submit: ({ email, name, domainId }) =>
            api.post(`${base}/end-users`, {
              email,
              ...(name ? { name } : {}),
              ...(domainId ? { domainId } : {}),
            }),
        }}
        open={inviting}
        onClose={() => setInviting(false)}
        onCreated={(result) => {
          const made = result as { endUser: EndUser; invitation: MadeLink };
          setInviting(false);
          setLink({ ...made.invitation, email: made.endUser.email, purpose: "invite" });
          page.reload();
        }}
      />
      <PasswordLinkDialog link={link} onClose={() => setLink(undefined)} />
      <AddressDialog
        asked={
          addressFor ? { email: addressFor.user.email, purpose: addressFor.purpose } : undefined
        }
        addresses={addresses}
        onClose={() => setAddressFor(undefined)}
        onChosen={(domainId) => {
          const asked = addressFor;
          setAddressFor(undefined);
          if (asked) void makeLinkOn(asked.user, asked.purpose, domainId);
        }}
      />
      <Closing subject={attributesOf}>
        {(attributesOf, shown) => (
          <AttributesDialog
            open={shown}
            key={attributesOf.id}
            base={base}
            user={attributesOf}
            onClose={() => setAttributesOf(undefined)}
            onSaved={() => {
              setAttributesOf(undefined);
              page.reload();
            }}
          />
        )}
      </Closing>
    </>
  );
}
