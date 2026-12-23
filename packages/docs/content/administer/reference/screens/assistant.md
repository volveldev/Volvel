---
title: AI assistant
topic: volvel-tenant-assistant
description: "Every control, state and permission of the AI assistant screen: the provider, its key and the model, how hard it thinks, on or off, the monthly cap, what was used, and who can use it."
subjects: [access]
---

The **AI assistant** screen sets up the assistant for the tenant: which provider it uses, the provider's key, the model, how hard it thinks, whether it is on, whether Auto is allowed and what it may run without asking, and a monthly cap. It also shows what the assistant used this month and who can use it. The screen is under **Tenant**, in the group **Governance**. F1 opens the help topic `volvel-tenant-assistant`.

Each tenant brings its own key and pays its own provider. Using the assistant is a separate permission, given to members or groups.

## Fields

| Field | What it does |
| --- | --- |
| **Provider** | Anthropic (Claude), OpenAI (ChatGPT) or Google Gemini. Changing it clears the model and asks for that provider's key: a key is never sent to another provider, and the stored key for the old one is removed when you save. |
| **Key** | The provider's API key. Once saved it shows "Stored · set <when> by <who>", with **Replace** and **Remove**, and it is never shown again. A new key is tested with the provider before it is saved. |
| **Test key** | Asks the provider whether the key works, and which models it can use. The answer is a line under the key: "The key works. It can use 14 models.", or why it did not: the key refused, the provider busy, or the provider not answering. A tenant can test a key at most 20 times a minute. |
| **Model** | The models the key can chat with, read from the provider, so new models appear without an update to Volvel. Speech, image, music, realtime and embedding models are left out, unless one is the model already chosen. The one to start with comes first, marked "(Suggested)": Claude `claude-opus-5-5`, ChatGPT `gpt-6.2-sol` (Sol), Gemini `gemini-4-neon` (Neon). A name the provider gives more than one model is followed by the model's id. A model the key can no longer use is shown as "(not offered)", with "This key can no longer use <model>. Choose another." |
| **Thinking** | How long the model thinks before each answer and each step of a task: **Light**, **Standard** (the default) or **Thorough**, each with what it costs. "Light: Thinks briefly. The fewest tokens and the quickest replies, for questions and small changes. It may miss a step in a long task." "Standard: Thinks as much as most tasks need. The default." "Thorough: Thinks longest before each step, for long or tricky tasks. Replies are slower, and each step can write several times the tokens." Under them: "How long the model thinks before each answer and each step of a task. Providers bill thinking as tokens written, so it counts toward the cap. A model that doesn't think is not affected." Each provider is sent its own setting; [What the AI assistant costs](../../explanation/assistant/what-it-costs) says which. |
| **Turned on** | Turns the assistant on for the people who have it. It can only be turned on with a working key and a model: otherwise the field says "Turning it on needs a working key and a model." Removing the key turns it off. |
| **Auto allowed** | A checkbox, on by default. "In Auto the assistant works through a task by itself. It runs what can be undone, such as reads, drafts and changes to a person's own dashboards, and still asks before running anything else, saving a script or a code model, pausing or canceling, deciding an approval, sharing, binding or removing anything. Turning this off turns Auto off in every chat." While it is off, members have no **Auto** switch, and a chat that was in Auto goes back to asking for every change. |
| **Runs the assistant may start without asking** | The flows, scripts, models and pipelines the assistant starts by itself in Auto, none by default. While Auto is allowed: "In Auto, the assistant starts these flows, scripts and models without waiting for a person. A pipeline covers every model in it, and in the pipelines inside it. A run of several models, such as a model with what reads it, goes without asking only when each model is listed. Every other run waits for a person." While it is not: "This applies only while Auto is allowed. Auto is turned off, so every run waits for a person." Empty: "None are listed, so every run waits for a person." Each row shows Flow, Script, Model or Pipeline, the path, the title and "in <workspace>", with **Remove**. A pipeline's row says how many models are in it now, pipelines inside it included, or "No model is deployed in it now". **Add a flow, script or model** opens **Workspace** and **Flow, script or model**, to choose from what is deployed: each flow, script and model, and each pipeline a deployed model is in, such as "Pipeline reports (2 models)". **Add** and **Cancel**. A workspace with nothing left says "Nothing deployed here is left to add: no flows, scripts or models, or all are listed already." A model is listed by its ID, so it stays listed when it is renamed and leaves the list when it is removed. A pipeline is listed by its path: a model deployed in it later runs without asking too. What you take off the list waits on a card from then on, also in a reply that is being written. |
| **Monthly cap (tokens)** | Tokens a month, sent and written together. Empty means no cap; otherwise a whole number from 1 to 1,000,000,000,000, or the field says "A whole number of tokens from 1 to 1,000,000,000,000, or empty for no cap." Past it, the assistant says so to whoever uses it, in "Stopped for this month: this tenant has used its monthly cap of tokens. The assistant starts again on <YYYY-MM-DD> (UTC), or when a tenant admin raises the cap under Governance › AI assistant.", and stops until the 1st of the next month (UTC). A cap below what was used this month is accepted, and stops it at once. |

## Usage this month

The tokens used this month, against the cap: how many were sent to the provider and how many it wrote, and how many conversations were started this month. When the provider reported tokens it read from its cache, the line says how many of those sent they were, as in "62,000 sent, 46,000 of them from the provider's cache, and 4,000 written.", and a line under it says what they are: "Cached tokens are sent again on each step of a conversation, and the provider reads them from its cache. Each provider bills them at a fraction of the price of other tokens sent. They count toward the cap like any other." A month whose provider reported no cached figure says nothing of a cache. A line that starts "By thinking:" gives the tokens used at each **Thinking** setting used this month, and how many of them were written: "By thinking: Standard 1,200 tokens, 200 written; Thorough 800 tokens, 300 written." Then the five people who used the most, each leading to their page in **Members & access**, with what they sent, cached when it was reported, and wrote: "50,000 sent · 46,000 cached · 3,000 written". When the cap is reached it says "Stopped for this month." and the date it starts again.

The figures are what the provider reported for each call. Deleting a conversation does not lower them; the conversations counted are those still kept.

## Who can use it

"N members can use the assistant": the members given `assistant:write` at the tenant, themselves or through a group. **Give it to someone** opens **Give access** with the role `assistant_user` already chosen, and the count goes up as soon as it is given. **Members & access** shows who has which role.

Using the assistant is its own permission: no wildcard gives it, so a tenant admin, who holds `*:*`, doesn't have it until they give it to themselves. It comes from the built-in role `assistant_user`, or a custom role that names `assistant:write`.

## What the assistant sends to the provider

**Sent:**

- the person's messages, and the conversation so far;
- the instructions Volvel writes for it, and the names, descriptions and JSON Schemas of its tools;
- with each message, the day it was sent, the chat's mode, and the screen the person was on: the workspace, the area and the section, whether an editor is open, the object open (its kind and name, and a run's title) and the flow editor's selected step, and the help page for that screen when the assistant asks where the person is. Never what is typed in a field, or the rows on screen;
- what a tool returns, as the person may read it, with values under a secret-like name masked: help pages, and what the person's runs, flow runs, approvals and the workspace's health say.

**Never sent:** a secret's value, a connection's credential or a variable marked secret; the key itself, except to its own provider to sign in; the instance's settings; anyone else's conversations; anything the person may not read; and the audit log. No conversation is sent while the assistant is off, or for a tenant that has not set it up. **Test key** sends only the key, to its own provider, to check it.

## Saving

The page is saved with the save bar. A change that reaches other people asks first, and says who it reaches:

| Change | What the dialog says |
| --- | --- |
| Turning it off | "N members lose the assistant until it is turned on again. Their conversations are kept." |
| Removing the key | The stored key is removed, and the assistant is turned off. |
| Changing the provider | The stored key for the old provider is removed, and the new one is used from now on. While it is on: "N members who use the assistant go on with <provider> from their next message. Their conversations are kept." |

Both Auto settings and **Thinking** are saved with the screen's save bar, and each change is recorded in the audit log as `assistant.settings_changed`, with `autoAllowed`, `runWithoutAsking` and `thinking`.

After saving: "The assistant's settings are saved." **Discard changes** puts everything back.

## States

| State | What you see |
| --- | --- |
| Not set up | "The assistant isn't set up yet. Choose a provider, paste its key and test it, then choose a model and turn it on." |
| Set up, off | "Set up, and turned off. Nobody can use the assistant until it is turned on." |
| On | "On, with <provider> and <model>. N members can use it." |
| Key refused | The line under the key, in red: "<provider> refused the key. Replace it with one that works.", and **Replace**. If you save a refused key, nothing is saved, and the bar with **Save** says why. |
| Provider not answering | "<provider> didn't answer." The settings are left as they were; test the key again later. This is not a problem with the key. |
| Provider busy | "The provider is busy. Try again in a minute.", or in the time the provider asked for. |
| Model list not read | The picker keeps the saved model and says why the list could not be read. |
| Over the cap | "Stopped for this month.", with the date it starts again. |
| Turned off by the instance | "An operator of this instance turned the assistant off for this tenant." or "An operator turned the assistant off for this whole instance, with ASSISTANT_OFF.", then "Only an operator can turn it on again. Nobody can use it, and these settings can't be changed until it is back." |
| Read only | "You can see the assistant's settings, not change it. It needs `assistant_settings:write`." There is no **Save**, **Test key** or **Replace**. |
| Not allowed | Without `assistant_settings:read` the screen is not in the navigation, and its address says the permission is missing. |

## Permissions

| Action | Needs |
| --- | --- |
| See the settings and the usage | `assistant_settings:read` |
| Change them, and test a key | `assistant_settings:write`, which `tenant_admin` holds |
| Give the assistant to someone | `binding:write` |
| Use the assistant | `assistant:write`, from `assistant_user` or a role that names it. No wildcard gives it. |

## Related

- [Retention](retention): how long assistant conversations are kept.
- [Members and access](members)
- [Set up the AI assistant](../../how-to/assistant/set-up-the-assistant): the steps, from a provider's API key to giving it to people.
- [What the assistant sends to its provider](../../explanation/assistant/what-the-assistant-sends)
- [What the assistant costs](../../explanation/assistant/what-it-costs): tokens, usage and the monthly cap.
