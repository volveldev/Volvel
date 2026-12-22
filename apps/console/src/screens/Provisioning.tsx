import { Button, CheckboxField, EmptyState, Facts, Notice, SelectField } from "@volvel/ui";
import { useEffect, useState } from "react";
import { api, useLoad } from "../api.ts";
import { ask, notify } from "../ask.tsx";
import { DataTable } from "../kit/DataTable.tsx";
import { daysChosen, expiryField } from "../kit/expiry.ts";
import { ErrorState, Loading } from "../kit/LoadState.tsx";
import { FilterChips, SectionLabel } from "../kit/layout.tsx";
import { OneTimeSecret } from "../kit/OneTimeSecret.tsx";
import { LoadMore, useSameList } from "../kit/paged.tsx";
import { RowActionsCell, RowStrip } from "../kit/rowActions.tsx";
import { SaveBar } from "../kit/SaveBar.tsx";
import { Mono, StatePill } from "../kit/status.tsx";
import { Time } from "../kit/Time.tsx";
import { CopyButton, type CreateConfig, CreateDialog, when } from "../ListScreen.tsx";
import { useUrlParam } from "../router.tsx";

interface Settings {
  subjectFrom: "externalId" | "userName" | null;
  groups: "sign_in" | "scim";
  createGroups: boolean;
}
interface Token {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
}
interface State {
  address: string;
  settings: Settings;
  tokens: Token[];
  users: { pushed: number; active: number };
  groups: number;
  lastPushAt: string | null;
}

/**
 * How a provider pushes the people and groups it holds, over SCIM: the
 * address and token to give it, how its pushes are taken, and what it has
 * pushed so far.
 */
export function Provisioning({
  root,
  instance,
  audience,
}: {
  /** The provider's provisioning route. */
  root: string;
  /** The instance's own provider, which has no groups to push to. */
  instance: boolean;
  audience: "members" | "end_users";
}) {
  const state = useLoad<State>(root);
  const [settings, setSettings] = useState<Settings>();
  const [made, setMade] = useState<{ name: string; token: string }>();
  const [busy, setBusy] = useState(false);
  const [making, setMaking] = useState(false);
  useEffect(() => {
    if (state.data) setSettings(state.data.settings);
  }, [state.data]);

  if (state.error) return <ErrorState error={state.error} onRetry={state.reload} />;
  if (!state.data || !settings) return <Loading />;
  const { data } = state;
  const dirty = JSON.stringify(settings) !== JSON.stringify(data.settings);
  const who = audience === "members" ? "member" : "end user";

  const makeToken: CreateConfig = {
    action: "Create token",
    description:
      "Name it after what will use it, such as the directory's name. The token is shown once.",
    fields: [{ name: "name", label: "Name", placeholder: "Okta" }, expiryField("token")],
    submit: async (values) => {
      const days = daysChosen(values);
      const created = await api.post<Token & { token: string }>(`${root}/tokens`, {
        name: (values.name ?? "").trim(),
        ...(days ? { expiresInDays: days } : {}),
      });
      setMade({ name: created.name, token: created.token });
      state.reload();
      return created;
    },
    done: () => "Made. Copy the token now: it is not shown again.",
  };
  const save = async () => {
    setBusy(true);
    try {
      await api.put(root, settings);
      notify.success("Saved how pushes are taken.");
      state.reload();
    } catch (error) {
      notify.error(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <p className="m-0 max-w-3xl text-ink-muted">
        The provider can push the people it holds, and say when one has left, without waiting for
        them to sign in. Give it the address below as its SCIM 2.0 base address, and a token as its
        bearer token.
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0">
          <span className="block text-body-sm text-ink-muted">SCIM base address</span>
          <code className="font-mono text-code break-all">{data.address}</code>
        </span>
        <CopyButton value={data.address} label="Copy the address" />
      </div>

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="m-0 text-emphasis font-semibold">Tokens</h3>
          <Button variant="primary" onClick={() => setMaking(true)}>
            Create token
          </Button>
        </div>
        {made ? (
          <Notice tone="attention">
            <p className="m-0 mb-1 font-medium">The token “{made.name}”</p>
            <OneTimeSecret value={made.token} noun="token" onDone={() => setMade(undefined)} />
          </Notice>
        ) : null}
        <CreateDialog
          config={makeToken}
          open={making}
          onClose={() => setMaking(false)}
          onCreated={() => setMaking(false)}
        />
        <DataTable<Token>
          variant="static"
          framed
          label="Provisioning tokens"
          rows={data.tokens}
          rowKey={(row) => row.id}
          empty={
            <EmptyState title="No tokens yet">
              Nothing can be pushed until the provider has a token.
            </EmptyState>
          }
          columns={[
            { header: "Name", cell: (row) => row.name },
            {
              header: "Begins",
              priority: 3,
              cell: (row) => <code className="font-mono text-code">{row.prefix}…</code>,
            },
            {
              header: "Made",
              priority: 3,
              cell: (row) => <Time value={row.createdAt} mode="ago" />,
            },
            {
              header: "Expires",
              priority: 2,
              cell: (row) => (row.expiresAt ? <Time value={row.expiresAt} mode="ago" /> : "Never"),
            },
            {
              header: "Last used",
              priority: 2,
              cell: (row) => (row.lastUsedAt ? when(row.lastUsedAt) : "Never"),
            },
            {
              header: "Status",
              cell: (row) =>
                row.expiresAt && new Date(row.expiresAt) <= new Date() ? (
                  <StatePill state="expired" />
                ) : (
                  <StatePill state="active" />
                ),
            },
            {
              header: "",
              align: "end",
              // Revoke is in the ⋯, which shows on hover and on focus (#860).
              cell: (row) => (
                <RowActionsCell>
                  <RowStrip
                    label={row.name}
                    menu={[
                      {
                        label: "Revoke",
                        danger: true,
                        onSelect: async () => {
                          const sure = await ask.confirm({
                            title: `Revoke the token “${row.name}”?`,
                            text: "Pushes made with it are refused from now on. Whatever was pushed stays as it is.",
                            action: "Revoke",
                            danger: true,
                          });
                          if (!sure) return;
                          await api.delete(`${root}/tokens/${row.id}`).then(() => {
                            notify.success("Revoked. The directory can no longer use that token.");
                            state.reload();
                          }, notify.error);
                        },
                      },
                    ]}
                  />
                </RowActionsCell>
              ),
            },
          ]}
        />
      </section>

      <section className="flex max-w-xl flex-col gap-3">
        <h3 className="m-0 text-emphasis font-semibold">How pushes are taken</h3>
        <SelectField
          name="subject-from"
          label="The name the provider signs a person in by is pushed as"
          value={settings.subjectFrom ?? ""}
          options={[
            { value: "", label: "Not pushed: tie each person at their first sign-in" },
            { value: "externalId", label: "externalId" },
            { value: "userName", label: "userName" },
          ]}
          hint={`With one chosen, a pushed ${who} is tied to the provider at once. It must be the very value a sign-in gives as the subject, or the name ID.`}
          onChange={(value) =>
            setSettings({
              ...settings,
              subjectFrom: value === "externalId" || value === "userName" ? value : null,
            })
          }
        />
        {instance ? null : (
          <>
            <SelectField
              name="groups-from"
              label="A person's groups come from"
              value={settings.groups}
              options={[
                { value: "sign_in", label: "What each sign-in says" },
                { value: "scim", label: "The groups the provider pushes" },
              ]}
              hint="Either way, the Groups tab says which of the provider's groups is which group here."
              onChange={(value) =>
                setSettings({ ...settings, groups: value === "scim" ? "scim" : "sign_in" })
              }
            />
            {settings.groups === "scim" ? (
              <CheckboxField
                name="create-groups"
                label="Make a group here for each pushed group that nothing maps yet"
                checked={settings.createGroups}
                onChange={(createGroups) => setSettings({ ...settings, createGroups })}
              />
            ) : null}
          </>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="m-0 text-emphasis font-semibold">What has been pushed</h3>
        <Facts
          facts={[
            { label: "People", value: String(data.users.pushed) },
            { label: "Of them, turned off", value: String(data.users.pushed - data.users.active) },
            ...(instance ? [] : [{ label: "Groups", value: String(data.groups) }]),
            {
              label: "Last change",
              value: data.lastPushAt ? <Time value={data.lastPushAt} /> : "Never",
            },
          ]}
        />
        <p className="m-0 max-w-3xl text-body-sm text-ink-muted">
          {audience === "members"
            ? instance
              ? "A person the provider turns off has their account disabled everywhere: their sessions end and their API keys stop working."
              : "A person the provider turns off is suspended in this tenant. They keep their account, what they hold in other tenants, and what they held here for if they come back."
            : "A person the provider turns off is disabled, and whatever they were signed in to ends."}{" "}
          A push never deletes an account.
        </p>
      </section>
      <Pushed root={root} />
      <SaveBar
        dirty={dirty}
        saving={busy}
        onSave={() => void save()}
        onDiscard={() => setSettings(data.settings)}
        what="how pushes are taken"
      />
    </div>
  );
}

interface PushedPerson {
  userName: string;
  email: string;
  displayName: string | null;
  active: boolean;
  updatedAt: string;
}
interface Refusal {
  method: string;
  resource: string;
  status: number;
  reason: string;
  at: string;
}

/** Who the provider has pushed, and the pushes that were refused with why. */
function Pushed({ root }: { root: string }) {
  const pushed = useLoad<{
    people: PushedPerson[];
    refusals: Refusal[];
    nextCursor: string | null;
  }>(`${root}/pushed?limit=200`);
  // The pages after the first, which a reload of the first drops.
  const [more, setMore] = useState<{ people: PushedPerson[]; nextCursor: string | null }>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<Error>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new first page resets
  useEffect(() => setMore(undefined), [pushed.data]);
  const nextCursor = more ? more.nextCursor : (pushed.data?.nextCursor ?? null);
  const asked = useSameList(pushed.data);
  const loadMore = async () => {
    if (!nextCursor) return;
    const same = asked();
    setLoadingMore(true);
    setMoreError(undefined);
    try {
      const next = await api.get<{ people: PushedPerson[]; nextCursor: string | null }>(
        `${root}/pushed?limit=200&cursor=${encodeURIComponent(nextCursor)}`,
      );
      if (!same()) return;
      setMore((current) => ({
        people: [...(current?.people ?? []), ...next.people],
        nextCursor: next.nextCursor,
      }));
    } catch (error) {
      setMoreError(error instanceof Error ? error : new Error(String(error)));
    } finally {
      setLoadingMore(false);
    }
  };
  const [filter, setFilter] = useUrlParam<"all" | "active" | "off">("people", "all");
  if (pushed.error) return <ErrorState error={pushed.error} onRetry={pushed.reload} />;
  const people = [...(pushed.data?.people ?? []), ...(more?.people ?? [])];
  const refusals = pushed.data?.refusals ?? [];
  const shown = people.filter((person) =>
    filter === "all" ? true : filter === "active" ? person.active : !person.active,
  );
  return (
    <>
      <section className="flex flex-col gap-3">
        <SectionLabel>People pushed</SectionLabel>
        <FilterChips
          label="Show"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: "All", count: people.length },
            { value: "active", label: "Active", count: people.filter((p) => p.active).length },
            { value: "off", label: "Turned off", count: people.filter((p) => !p.active).length },
          ]}
        />
        <DataTable<PushedPerson>
          variant="static"
          framed
          label="People pushed"
          rows={shown}
          rowKey={(row) => row.userName}
          empty={<EmptyState title="Nobody pushed yet">The provider has pushed nobody.</EmptyState>}
          columns={[
            {
              header: "Person",
              cell: (row) => (
                <span className="flex min-w-0 flex-col">
                  <span>{row.displayName ?? row.email}</span>
                  <Mono className="text-ink-subtle">{row.userName}</Mono>
                </span>
              ),
            },
            {
              header: "Email",
              priority: 2,
              truncate: true,
              cell: (row) => (row.displayName ? row.email : "—"),
            },
            {
              header: "State",
              cell: (row) =>
                row.active ? <StatePill state="active" /> : <StatePill state="off" />,
            },
            {
              header: "Last change",
              priority: 2,
              cell: (row) => <Time value={row.updatedAt} mode="ago" />,
            },
          ]}
        />
        <LoadMore
          shown={people.length}
          hasMore={nextCursor !== null}
          loading={loadingMore}
          error={moreError}
          noun="people"
          onMore={() => void loadMore()}
        />
      </section>
      <section className="flex flex-col gap-3">
        <SectionLabel>Refused pushes</SectionLabel>
        {refusals.length === 0 ? (
          <p className="m-0 text-ink-muted">No push has been refused.</p>
        ) : (
          <>
            <p className="m-0 max-w-3xl text-meta text-ink-muted">
              The newest refusals and why. Nothing a refused push carried is kept: fix it at the
              provider, and its next push is taken.
            </p>
            <DataTable<Refusal>
              variant="static"
              framed
              label="Refused pushes"
              rows={refusals}
              empty={null}
              rowKey={(row) => `${row.at} ${row.method} ${row.resource}`}
              columns={[
                { header: "When", cell: (row) => <Time value={row.at} mode="ago" /> },
                {
                  header: "Push",
                  priority: 2,
                  cell: (row) => (
                    <Mono>
                      {row.method} {row.resource}
                    </Mono>
                  ),
                },
                {
                  header: "Answer",
                  priority: 2,
                  cell: (row) => <StatePill state="failed">{String(row.status)}</StatePill>,
                },
                { header: "Why", priority: 3, cell: (row) => row.reason },
              ]}
            />
          </>
        )}
      </section>
    </>
  );
}
