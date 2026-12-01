---
title: Rule rows by group or attribute
description: "Show each customer only their rows, or a clinic's staff only that clinic's rows, with a table's rules for who sees rows."
subjects: [access]
---

## Rule rows by group or attribute

You decide who sees which rows of a table from the groups people are in, or from a fact about them such as the customer they belong to.

### Before you start

- You need `resource:write` to change a table's rules, and `end_user:write` or `group:write` for the people.
- The table has a column to match: for a group, a text or enum column that holds the group's key; for an attribute, a column that holds the same value as the person's attribute.
- Groups are read on every request, so putting someone in a group or taking them out takes effect at once.
- Fernhill is set up: see [Set up the Fernhill example](../../../start/how-to/example/set-up-the-fernhill-example).

:::steps
1. Make the people: a group (see [Manage groups](manage-groups) or the **Groups** tab of **End users**), and for an attribute, give each end user the attribute (see [Invite end users](invite-end-users)), for example `client_id` with their code.
2. Open the table, then **Definition**, **Who sees rows**, and choose **Rules decide**.
3. Add a rule. **Who** is **A group named in a column** (a row whose column holds the group's key is seen by people in the group) or **People with a matching attribute** (a row whose column equals the person's attribute).
4. Choose **May**: **Read**, or **Read and change**. Press **Save who sees rows**.
5. Under the rules, use **See it as** and choose an end user (or **See it as a group** and choose a group) to check what they see, from what is saved. Take the person out of the group and look again: the list shrinks at once.
:::

### Fernhill's rules

In Fernhill, clinic staff are in a group per clinic, named by the clinic's code, and a row points to its clinic, so a rule **A group named in a column** with the column `clinic.code` gives each clinic its own rows (the rule reads "People in the group named in the code of its clinic may read the row."). A pet portal client has the attribute `client_id`, and a rule **People with a matching attribute**, with the column `code` and the attribute `client_id`, lets them read their own record ("People whose client_id is in code may read the row.").

That rule reads a column of the row a reference points to, as do the rules that let a client read the rows about them. A pet points to its client, and its rule compares the client's `code` with `client_id`: in **Column**, choose `client.code` under "Through client, a row of clients" ("People whose client_id is in the code of its client may read the row."). A visit request names only its pet, and its rule follows two references, `pet.client.code`. See [Read a column of the row a reference points to](../../../console/how-to/data/row-rules#read-a-column-of-the-row-a-reference-points-to).

### Match a person's email address

Every end user has one more attribute, `email`, that you do not set. It holds their address once the address is **proved**, and is missing before. Make a rule **People with a matching attribute** with the attribute `email` and a column that holds the address, such as `owner_email`. A row is then seen only by the person whose proved address it holds. A person who signed up with someone else's address, and never proved it, sees nothing.

Do not fill that column from, or match it against, an address the person typed. See [What proves an end user's email address](../../../develop/explanation/apps/app-access) for what proves one. In a file, the rule is `{ allow: "read", when: { column: "owner_email", equals: { attribute: "email" } } }`.

### The result

A person sees a row when any rule lets them. People who hold `data_all:read` and `data_all:write` see and change every row. A rename of a group does not break a rule that holds its key: a rule that holds the old name stops matching its people, so keep the key in the rows.

### If it does not work

- A person sees nothing: check **See it as** for them, then their group or attribute under **View access** or **Attributes**.
- A person sees nothing from a rule on `email`: their address is not proved. The **End users** screen shows **Not proved** or **Waiting for the link**.
- A rule that names a group by its old name stopped matching after a rename: change the rows to hold the key.

## Related

- [Row rules](../../../console/how-to/data/row-rules), the screen's own steps.
- [End users](../../reference/screens/end-users).
