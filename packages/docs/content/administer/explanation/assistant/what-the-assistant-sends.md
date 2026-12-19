---
title: What the AI assistant sends to its provider
description: "What leaves the instance when someone uses the assistant, what never does, how each person's permissions bound every read, and why the tenant admin's choice of provider decides who receives it."
subjects: [access]
---

When someone uses the assistant, Volvel sends their message to the AI provider the tenant admin chose, with the API key the tenant admin gave. This page lists what goes in that request and what never does, so that you can decide whether to turn the assistant on.

The tenant admin chooses the provider, and so chooses who receives this.

## What is sent

- the person's messages, and the conversation so far;
- the instructions Volvel writes for the assistant, and the names, descriptions and JSON Schemas of its tools;
- in those instructions, a short summary of what the person may do in the workspace they have open: per area, yes, no or only some paths, the paths named when there are a few, and the permission or reason when it is no. It names permissions and paths, never who granted them or a role's name;
- with each of the person's messages, the day they sent it, the chat's mode, and the screen they were on in one sentence: the workspace, the area and the section, whether an editor is open, the object open (its kind and name, and a run's title) and the flow editor's selected step. Each is at most 300 characters. It carries no field values, no rows and nothing typed. When the assistant asks where the person is, it is also sent the help page for that screen;
- what a tool returns: documentation text, definitions of scripts, flows, tables and other things, rows and run logs, as the person may read them, masked;
- the rows of a data source, an outside database bound to the workspace, when the assistant reads them for a person who holds `data_source:read`. They are read as the Data sources screen reads them, through the egress guard, 10 at a time unless it asks for more, at most 50, and masked as other rows are. A read sends none of its address, user or password;
- when the assistant sets up a data source or connection, the settings it proposes, which it was told in the chat: a host, port, database and user, or a connection's settings, such as its base URL. Then whether it was bound, whether a password was typed, kept or none, and what the check found, with any copy of the password cut out.

What the provider itself returned earlier in the conversation and asks to have sent back goes back to that provider only.

## What never is

- a secret's value, a connection's credential, or a variable marked secret;
- a password, token or key typed to set up a data source or connection. It is typed on the assistant's card, and goes with **Do it** from the person's browser to the instance, sealed. It is never in the chat, in a tool's input, in the conversation, in the request to the provider, in a log or in the audit entry;
- the tenant's key, except to its own provider, in the request's authentication header;
- the instance's own secrets and settings;
- another person's conversations;
- anything the person may not read;
- one provider's data to another provider;
- SQL results and the audit log: no tool of the assistant reads them.

The message box also looks at what a person is about to send. If it looks like a password or key, it is not sent: a warning says that what is sent goes to the AI provider and stays in the chat, and the person can remove it or send it anyway.

Nothing is sent while the assistant is off, or for a tenant that has not set it up. **Test key** sends only the key, to its own provider.

## Rows and masking

Rows reach the provider only as a tool returns them: filtered, at most 50 rows per call and 10 by default, with a flag when more were left out. A row's `created_at` and `updated_at` are sent only when the assistant names them. They are read under the table's row rules, through the same code the console reads with. A data source's rows have no row rules of Volvel's: they are what its database user may read, as the Data sources screen shows them. The assistant never sends a table whole. A file column gives the file's name, never its contents. A reference gives the display of the row it points to, with its ID, when the person may read that row; otherwise only the ID.

Masking is always on. A value under a secret-named key is masked in rows, run inputs, outputs and logs, including the person's own runs. This is stricter than what an agent sees over MCP, which shows a caller their own runs unmasked, because what the assistant reads goes to a provider.

## Whose permissions

The assistant acts as the person who is using it, with their permissions. It reads nothing they could not read themselves, and a person with few permissions has an assistant that can do no more than they can.

It knows what the person may do before it tries. Its instructions say, per area, what the person's roles allow in the workspace they have open, it is not offered a tool they can never use there, and it can ask whether they may run, start, draft or delete one path. What it knows is never more than the person has: it is read from the same roles every request is checked against, and each tool checks them again on every call, so a refusal still comes from the instance, in its own words.

## Changes

The assistant can read, and it can propose. Every change waits on a card that says what will happen, and nothing is done until the person presses **Do it**. **Don't** declines it, and nothing is written. The person's permission is checked again when they press **Do it**.

Text inside what the assistant reads, such as a row or a run log, can make it propose a change. It cannot press the button.

Auto changes nothing about what is sent. In Auto, some things run without a card: reads, drafts that a person can undo, changes to the person's own dashboards, which **Undo** puts back, and the runs that a tenant admin listed. Text that the assistant reads can steer only these things.

A listed flow, script or model starts without a card, with the inputs that the assistant chose. So list only what is safe to start with any input. Apart from those runs, the worst that such text can do without a card is a draft that nobody has to keep, or a change to the person's own dashboard.

A draft of a script or a code model waits on a card, in Auto too. When the person presses **Do it**, a worker runs the code to read what it declares: a script's input and output, or a code model's output. These also wait on a card in Auto: any other run, deciding an approval, canceling a run, pausing or resuming a trigger, sharing a dashboard, setting up a data source or connection, and removing anything.

When the assistant builds something, a flow, a script, a table, a dashboard, an app, a page of documentation, a saved query, a schedule or a trigger, it saves a draft, the same draft the editor saves. It never deploys: a person deploys from the editor or the Deploy screen. A delete it proposes is a draft too, which removes the resource only once someone deploys it.

## Where it goes

The assistant calls one fixed host for each provider. A tenant chooses which provider, not where it is:

| Provider | Host |
| --- | --- |
| Anthropic (Claude) | `api.anthropic.com` |
| OpenAI (ChatGPT) | `api.openai.com` |
| Google Gemini | `generativelanguage.googleapis.com` |

The calls go through the same egress guard as every other call a tenant causes. An operator can turn the assistant off for the whole instance with `ASSISTANT_OFF`, or for one tenant in Tenant powers, and a tenant admin cannot undo either. With either off, nothing is sent to a provider.

## Related

- [AI assistant](../../reference/screens/assistant), the screen and its permissions.
- [Set up the AI assistant](../../how-to/assistant/set-up-the-assistant).
- [What the assistant costs](what-it-costs).
