import { Button, SelectField, TextField } from "@volvel/ui";
import { useState } from "react";
import { api, useLoad } from "../api.ts";
import { ask, notify } from "../ask.tsx";
import { Can, useNeeds } from "../kit/Can.tsx";
import { DataTable } from "../kit/DataTable.tsx";
import { ListCollection } from "../kit/ListCollection.tsx";
import { ErrorState, Loading } from "../kit/LoadState.tsx";
import { KeyValues, SectionLabel } from "../kit/layout.tsx";
import { ObjectPage } from "../kit/ObjectPage.tsx";
import { RowActionsCell, RowStrip } from "../kit/rowActions.tsx";
import { StatePill } from "../kit/status.tsx";
import { Time } from "../kit/Time.tsx";
import { ListScreen, RemoveButton, removeItem } from "../ListScreen.tsx";
import { Link, match, navigate } from "../router.tsx";
import { type KeyRow, keyColumns, keyExpiryField, newKeyBody, showNewKey } from "./Account.tsx";
import { NotFound } from "./NotFound.tsx";

export type InstanceRole = "instance_reader" | "instance_operator";

/** What each role is called and what it lets the account do, in the words of the reader. */
export const INSTANCE_ROLES: Record<InstanceRole, { label: string; text: string }> = {
  instance_reader: {
    label: "Reads the instance",
    text: "Reads the instance, its health and every tenant's figures. Changes nothing.",
  },
  instance_operator: {
    label: "Operator's routine work",
    text: "Everything the reader does, and the routine work of an operator: pausing triggers and reading the instance audit log.",
  },
};

const roleOptions = Object.entries(INSTANCE_ROLES).map(([value, one]) => ({
  value,
  label: one.label,
  // Said under the field when this role is chosen.
  hint: one.text,
}));

const roleWords = (role: InstanceRole | null) =>
  role ? INSTANCE_ROLES[role].label : "No role: it can do nothing";

export interface InstanceAccount {
  id: string;
  name: string;
  description: string;
  role: InstanceRole | null;
  disabled: boolean;
  createdAt: string;
  keys: number;
  lastUsedAt: string | null;
  tenants: number;
}

interface InstanceAccountDetail extends InstanceAccount {
  bindings: {
    tenant: { id: string; slug: string; name: string };
    workspace: { id: string; slug: string } | null;
    role: { id: string; name: string };
  }[];
  grants: {
    id: string;
    tenant: { id: string; slug: string; name: string };
    role: string;
    reason: string;
    expiresAt: string;
  }[];
}

const BASE = "/instance/service-accounts";
const needs = { base: "/instance", permission: "binding:write", what: "the service accounts" };

export function InstanceAccounts({ path }: { path: string }) {
  const selected = match("/instance/service-accounts/:id", path)?.id;
  return selected ? <InstanceAccountPage key={selected} id={selected} /> : <InstanceAccountList />;
}

function InstanceAccountList() {
  return (
    <ListCollection<InstanceAccount>
      title="Service accounts"
      description="Keys for programs that work at the instance, such as a monitor or an agent, so no operator's own key is lent out. A service account never signs in, and what it does is recorded under its name."
      path={BASE}
      needs={needs}
      rowKey={(row) => row.id}
      search={(row) => `${row.name} ${row.description}`}
      columns={[
        {
          header: "Name",
          cell: (row) => (
            <span className="flex min-w-0 flex-col">
              <Link to={`${BASE}/${row.id}`} className="font-medium text-action">
                {row.name}
              </Link>
              {/* What it is for: the Role column says its role, at every width. */}
              {row.description ? (
                <span className="line-clamp-2 text-meta text-ink-muted">{row.description}</span>
              ) : null}
            </span>
          ),
        },
        { header: "Role", priority: 2, cell: (row) => roleWords(row.role) },
        {
          header: "State",
          cell: (row) => <StatePill state={row.disabled ? "off" : "on"} />,
        },
        {
          header: "Keys",
          priority: 3,
          cell: (row) => row.keys,
        },
        {
          header: "Last used",
          priority: 3,
          cell: (row) => (row.lastUsedAt ? <Time value={row.lastUsedAt} mode="ago" /> : "Never"),
        },
        {
          header: "Let into",
          priority: 3,
          cell: (row) =>
            row.tenants === 0 ? (
              <span className="text-ink-subtle">No tenant</span>
            ) : (
              `${row.tenants} ${row.tenants === 1 ? "tenant" : "tenants"}`
            ),
        },
      ]}
      empty={{
        title: "No service accounts yet",
        text: "Make one for each program that works at the instance, so each holds only the role it needs and can be turned off alone.",
      }}
      create={{
        action: "New service account",
        description:
          "It holds one role at the instance. It reaches inside a tenant only when an operator opens access for it, or the tenant lets it in.",
        fields: [
          { name: "name", label: "Name", placeholder: "monitor" },
          {
            name: "description",
            label: "What it is for",
            placeholder: "Checks the instance's health every minute",
            required: false,
          },
          {
            name: "role",
            label: "Role",
            options: roleOptions,
            pick: true,
            hint: "Choose what it may do. You can change it later.",
          },
        ],
        submit: ({ name, description, role }) =>
          api.post(BASE, { name, ...(description ? { description } : {}), role }),
        done: (made, values) => ({
          message: `${values.name} is made. Give it a key next.`,
          link: {
            label: "Create API key",
            href: `${BASE}/${(made as { id: string }).id}?tab=keys`,
          },
        }),
      }}
    />
  );
}

function InstanceAccountPage({ id }: { id: string }) {
  const account = useLoad<InstanceAccountDetail>(`${BASE}/${id}`);
  const may = useNeeds(needs);
  if (account.error) {
    if (account.error.status === 404) {
      return <NotFound home={BASE} homeLabel="Go to the service accounts" />;
    }
    return <ErrorState error={account.error} onRetry={account.reload} />;
  }
  if (!account.data) return <Loading />;
  const one = account.data;
  const keys = `${BASE}/${id}/api-keys`;
  const toggle = async () => {
    if (!one.disabled) {
      const sure = await ask.confirm({
        title: `Turn off ${one.name}?`,
        text: "None of its keys works while it is off. Turning it on again brings them back.",
        action: "Turn off",
        danger: true,
      });
      if (!sure) return;
    }
    await api.patch(`${BASE}/${id}`, { disabled: !one.disabled }).then(() => {
      notify.success(`${one.name} is ${one.disabled ? "on" : "off"}.`);
      account.reload();
    }, notify.error);
  };
  return (
    <ObjectPage
      eyebrow="Service account of the instance"
      title={one.name}
      state={<StatePill state={one.disabled ? "off" : "on"} />}
      line={may.line}
      meta={
        <p className="m-0 mt-2 text-ink-muted">
          {one.description || "What it is for is not said."} {roleWords(one.role)}.
        </p>
      }
      actions={
        <fieldset disabled={!may.can} className="contents">
          <Button size="small" onClick={toggle}>
            {one.disabled ? "Turn on" : "Turn off"}
          </Button>
          <RemoveButton
            label="Delete"
            confirm={`Delete ${one.name}? This removes its keys, its places in tenants and its access grants. It cannot be undone.`}
            run={() => api.delete(`${BASE}/${id}`)}
            onDone={() => navigate(BASE)}
          />
        </fieldset>
      }
      tabs={[
        {
          id: "identity",
          label: "Identity",
          content: (
            <div className="max-w-xl">
              <Can {...needs}>
                <IdentityForm account={one} onSaved={account.reload} />
              </Can>
            </div>
          ),
        },
        {
          id: "keys",
          label: "Keys",
          content: (
            <ListScreen<KeyRow>
              as="section"
              title="Keys"
              needs={{ ...needs, what: "this account's keys" }}
              description="A key acts as the service account, with its role at the instance and whatever tenants have let it into."
              path={keys}
              rowKey={(row) => row.id}
              columns={keyColumns}
              empty={{ title: "No keys yet", text: "It cannot be used until it has a key." }}
              create={{
                action: "Create API key",
                fields: [
                  { name: "name", label: "Name", placeholder: "Monitor on the metrics host" },
                  keyExpiryField,
                ],
                submit: (values) => api.post(keys, newKeyBody(values)),
                afterCreate: (made, dismiss) => showNewKey(made, dismiss, one.name),
              }}
              rowActions={(row, reload) =>
                row.revokedAt ? null : (
                  <RowStrip
                    label={row.name}
                    menu={[
                      removeItem({
                        label: "Revoke",
                        confirm: `Revoke the key "${row.name}"?`,
                        run: () => api.delete(`${keys}/${row.id}`),
                        onDone: () => {
                          reload();
                          account.reload();
                        },
                      }),
                    ]}
                  />
                )
              }
            />
          ),
        },
        {
          id: "tenants",
          label: "Tenants",
          content: <TenantsLetIn account={one} onChanged={account.reload} mayEnd={may.can} />,
        },
      ]}
    />
  );
}

/** Its name, what it is for and its role, changed in place. */
function IdentityForm({ account, onSaved }: { account: InstanceAccount; onSaved: () => void }) {
  const [name, setName] = useState(account.name);
  const [text, setText] = useState(account.description);
  const [role, setRole] = useState<string>(account.role ?? "");
  const [busy, setBusy] = useState(false);
  const changed =
    name.trim() !== account.name ||
    text.trim() !== account.description ||
    (role !== "" && role !== account.role);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (event) => {
        event.preventDefault();
        if (name.trim() === "") return;
        setBusy(true);
        try {
          await api.patch(`${BASE}/${account.id}`, {
            ...(name.trim() !== account.name ? { name: name.trim() } : {}),
            ...(text.trim() !== account.description ? { description: text.trim() } : {}),
            ...(role !== "" && role !== account.role ? { role } : {}),
          });
          notify.success(`${name.trim()} is saved.`);
          onSaved();
        } catch (error) {
          notify.error(error);
        } finally {
          setBusy(false);
        }
      }}
    >
      <KeyValues
        rows={[
          { label: "Created", value: <Time value={account.createdAt} mode="stamp" /> },
          { label: "ID", value: account.id, mono: true },
        ]}
      />
      <TextField name="name" label="Name" value={name} onChange={setName} />
      <TextField
        name="description"
        label="What it is for"
        hint="A sentence, so whoever finds its key later knows what breaks if it is revoked."
        value={text}
        required={false}
        onChange={setText}
      />
      <SelectField
        name="role"
        label="Role"
        value={role}
        options={[...(account.role ? [] : [{ value: "", label: "Select…" }]), ...roleOptions]}
        hint={
          role ? INSTANCE_ROLES[role as InstanceRole].text : "It can do nothing without a role."
        }
        onChange={setRole}
      />
      <div>
        <Button type="submit" size="small" variant="primary" loading={busy} disabled={!changed}>
          Save
        </Button>
      </div>
    </form>
  );
}

/** Where it is let in: by an operator for a time, or by the tenant itself until the tenant says otherwise. */
function TenantsLetIn({
  account,
  onChanged,
  mayEnd,
}: {
  account: InstanceAccountDetail;
  onChanged: () => void;
  mayEnd: boolean;
}) {
  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <SectionLabel>Let in by the tenant</SectionLabel>
        <p className="m-0 text-ink-muted">
          A tenant's admin gave it a role there. It stays until the tenant takes it away; you cannot
          end it from here.
        </p>
        <DataTable
          variant="static"
          label="Tenants that let it in"
          rows={account.bindings}
          rowKey={(row) => `${row.tenant.id}:${row.workspace?.id ?? ""}:${row.role.id}`}
          columns={[
            {
              header: "Tenant",
              cell: (row) => (
                <Link to={`/t/${row.tenant.id}/members`} className="font-medium text-action">
                  {row.tenant.name}
                </Link>
              ),
            },
            {
              header: "Where",
              priority: 2,
              cell: (row) => (row.workspace ? `Workspace ${row.workspace.slug}` : "Whole tenant"),
            },
            { header: "Role", cell: (row) => row.role.name },
          ]}
          empty={{
            title: "No tenant has let it in",
            text: "A tenant's admin can give it a role from the tenant's Members & access screen.",
          }}
        />
      </section>
      <section className="flex flex-col gap-2">
        <SectionLabel>Operator access open now</SectionLabel>
        <p className="m-0 text-ink-muted">
          Opened by an operator with a reason and an end. The tenant sees each one.
        </p>
        <DataTable
          variant="static"
          label="Operator access grants"
          rows={account.grants}
          rowKey={(row) => row.id}
          columns={[
            {
              header: "Tenant",
              cell: (row) => (
                <Link
                  to={`/t/${row.tenant.id}/operator-access`}
                  className="font-medium text-action"
                >
                  {row.tenant.name}
                </Link>
              ),
            },
            { header: "Reason", priority: 2, cell: (row) => row.reason },
            { header: "Role", priority: 3, cell: (row) => row.role },
            {
              header: "Ends",
              cell: (row) => <Time value={row.expiresAt} mode="ago" />,
            },
            {
              header: "",
              align: "end",
              // End access is in the ⋯, which shows on hover and on focus (#860).
              cell: (row) => (
                <RowActionsCell>
                  <fieldset disabled={!mayEnd} className="contents">
                    <RowStrip
                      label={row.tenant.name}
                      menu={[
                        removeItem({
                          label: "End access",
                          confirm: `End ${account.name}'s access to ${row.tenant.name} now?`,
                          run: () =>
                            api.delete(`/tenants/${row.tenant.id}/access-grants/${row.id}`),
                          onDone: onChanged,
                        }),
                      ]}
                    />
                  </fieldset>
                </RowActionsCell>
              ),
            },
          ]}
          empty={{
            title: "No operator access open",
            text: "Open it from a tenant's Operator access screen, choosing this account.",
          }}
        />
      </section>
    </div>
  );
}
