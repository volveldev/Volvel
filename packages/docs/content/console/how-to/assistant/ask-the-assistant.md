---
title: Ask the assistant
description: "Open the AI assistant beside your work, ask it a question, and confirm or decline the change it asks to make. Covers who has it, what it can do, stopping a reply, coming back to a chat, and finding, renaming and deleting your chats."
subjects: [assistant, access]
---

## Ask the assistant

By the end you have asked the assistant a question about the screen you are on, and you know how to let it do something, let it work through a task by itself, or stop it.

The assistant is a chat in the console. It uses your tenant's own API key with a provider (Anthropic, OpenAI or Google Gemini), and it acts as you: it reads what you may read, and it can do nothing you could not do yourself. By default every change waits for you. You can turn on [Auto](#let-it-work-through-a-task-auto) for one chat.

## Before you start

- You need the permission `assistant:write`. It comes from the built-in role `assistant_user`, or from a role that names it. No wildcard gives it, so a tenant admin does not have it until someone gives it to them. A tenant admin gives it under **Members & access**, or from the **AI assistant** screen with **Give it to someone**. See [AI assistant](../../../administer/reference/screens/assistant).
- A tenant admin has set the assistant up: a provider, its key and a model, and turned it on. Until then the chat says so. The set-up is on the same screen.
- You are in a tenant. The screens of the instance and of your account have no assistant.
- The tenant pays its provider for what the assistant reads and writes, counted in tokens. A long chat costs more than a new one, and how hard the model thinks is a tenant admin's **Thinking** setting. See [What the AI assistant costs](../../../administer/explanation/assistant/what-it-costs).

Without the permission the console shows no **Ask the assistant** button, and :kbd[⌘J] (:kbd[Ctrl+J]) does nothing.

## Open it

:::steps
1. Press **Ask the assistant** in the header, beside **Help for this page**. Or press :kbd[⌘J] (:kbd[Ctrl+J] on Windows and Linux), or open the command palette with :kbd[⌘K] and choose **Ask the assistant**, or open your account menu and choose **Ask the assistant**.
2. The assistant opens beside your work, in the same panel that holds the help. On a wide screen it sits next to the page and the page makes room. On a tablet it slides in over the right edge. On a phone it takes the whole screen. The cursor is in the box **Message the assistant**.
3. Type your message and press :kbd[Enter]. Press :kbd[Shift+Enter] for a new line in the message.
:::

The panel has two tabs, **Help** and **Assistant**. :kbd[F1] shows the help and :kbd[⌘J] shows the assistant: each also closes the panel when its own tab is showing. Each tab keeps its place while you move between them.

The reply is written as it arrives. With each message the console tells the assistant where you are: the screen, the workspace, what you have open and the step selected in the flow editor. So "this step" means the one you are looking at. It does not send what you typed in a field, or the rows on screen.

::screenshot{name=console/assistant-phone alt="The assistant on a phone, filling the screen: the Help and Assistant tabs, the question How do approvals work?, the lines Searched the docs for 'approval' and Read the help page, the answer, and the box Message the assistant with Send."}

## What it can do

- **Answer from the documentation and from your screen.** It searches the product's documentation and links the pages it used. A link to a page opens in the **Help** tab.
- **Read your data, as you may.** Ask which orders are still open, why last night's import failed, or what waits for your approval. It reads rows, runs, flow runs and definitions through the same checks as the console, and masks values under a secret-like name. It reads the workspace you are in; name another workspace of the tenant to ask about that one. If you may not read something, it says what you lack.
- **Read your data sources.** Ask about an outside database bound to the workspace, and it lists its tables, reads a table's columns, and reads or counts its rows, as the **Data sources** screen does, with your `data_source:read`. It only reads: it never changes an outside database's rows.
- **Operate, with your confirmation.** It can run a script, start a flow and decide an approval. It does not run the built-in step scripts (`core/…`) or a repository's seed scripts (`setup/…`). Each waits for you, and in Auto too, unless a tenant admin listed the flow or script: see below.
- **Cancel a run, and pause or resume a trigger, with your confirmation.** A cancel's card says what the run has done so far, and that canceling cannot be undone. It waits for you in Auto too, and so does a pause or a resume.
- **Make, change, share and delete your own dashboards.** A new or changed dashboard of yours waits on a card, or in Auto is saved by itself with **Undo**. Sharing it, or stopping sharing it, and deleting it always wait for you: the card names who sees it now and who will. It works only on your own dashboards, never on one shared with you.
- **Say where a number comes from.** Ask where a table's figures come from, and it reads which model builds the table, the model's SQL and the tables it reads, and follows them back to the tables people fill. It also says what reads a table: models, apps, dashboards, queries and scripts. It shows a model's SQL only to someone who may read the workspace's resources (`resource:read`).
- **Draft what you build.** Flows, scripts, tables, models, dashboards, apps and their pages, pages of documentation, saved queries, schedules and triggers, each by its path. It saves a draft, the same one the editor would save, with the same checks. It never deploys: a person deploys from the editor or the **Deploy** screen. In a production workspace it drafts nothing. In Auto it saves the draft by itself, with **Undo**. It never reads or says a webhook's address or secret.
  - A model's card shows its file as the repository keeps it, with the SQL, how it writes its derived table ("Rebuilds the whole table.", "Updates rows by sku.") and what reads that table. A model is checked as every deploy checks it: one that a deploy would refuse is still saved as a draft, and its card says the first problem, on its line and column of the SQL.
  - It does not draft or delete a resource defined in the repository's code (see [Code or files](../../../develop/explanation/cli/code-or-files)). It knows before it tries, and says that the resource is kept in the repository and changed there, with the file that defines it when the bundle names it. To change one in the console instead, take it over in its editor first: from then on the assistant drafts it like anything else.
- **Propose deleting, with your confirmation.** In a development workspace it can save a draft that deletes a script, flow, table, app or other resource, or delete a draft. It always waits for you, in Auto too. The card names what uses the resource and how to bring it back, and nothing is removed until someone deploys. It does not delete a table's rows, connections, data sources, roles or bindings.
- **Set up a data source or connection, with your confirmation.** Say where the database or service is. It shows a card with a field for the password, which never goes to the assistant. See [Set up a data source or connection](#set-up-a-data-source-or-connection).
- **Ask you a question.** When it is not sure what you meant, it asks, and waits for your answer.

## Confirm or decline a change

In **Ask first**, the way every new chat starts, when the assistant wants to change something, it does not do it. It shows a card, "A change the assistant asks to make". It says what will happen, such as "Start `inventory/reorder` with sku SKU-118, quantity 40.", and where: the workspace, with a production tag when it is production. Under it are the details it was given, and, for a draft, what changes, folded to a height. Press **Show all** to read all of it. Under that: "Nothing is done until you press Do it." The card does not take focus, and :kbd[Enter] in the message box never presses its buttons.

:::steps
1. Read the sentence and the details. They say what will happen, and to what.
2. Press **Do it** to make the change as you. The card then says "Done by you" and the time. Pressed twice, it still writes once.
3. Or press **Don't**. Nothing is written, and the card says "You declined" and the time. The assistant is told you declined and does not propose it again unless you ask.
:::

Your permission is checked again when you press **Do it**. A change waits 30 minutes. After that the card says "Expired: ask again", and **Ask again** sends the request again. If you send another message while it waits, the card says "Declined: you wrote again". If the server refuses it, or it was tried and failed with no run to show, the card says "Refused:" and the reason.

When one reply proposes several changes, you decide them in the order it proposed them. Only the first card has its buttons. Each card after it says "After the one above.", and its buttons come on once the one before it is decided, with the focus on them. A card that says "Refused:" while it still waits keeps **Don't**, so you can decline it and go on to the next. Under the message box, "Writing again sets the waiting changes aside." says that a new message declines all of them.

The card stays in the conversation as the record of what happened. A card that is waiting is still there after you reload the page, and **Waiting for you**, above the message box, takes you to it.

::screenshot{name=console/assistant-change alt="A flow open in the console with the assistant docked on the right: the message Order more of the lowest line, the line Read 1 row of inventory, and a card that says what it will start, with the buttons Do it and Don't."}

When a draft would reach outside once it is deployed, the card says so under **Once deployed**: a schedule that starts runs on its own, a trigger that opens a public address or form, a page whose actions run scripts or change rows, or an app or documentation site anyone can open without signing in.

When the change is a draft that is open in its editor in this tab, the card says "The flow is open here: Apply puts the change in its editor as one step to undo." (or the dashboard, the page, the schedule, and so on) and its button is **Apply** instead of **Do it**. Flows, scripts, tables, models, dashboards, apps' pages, pages of documentation, saved queries, schedules and triggers take a change this way. A page of documentation, a saved query and a model keep it unsaved until you press **Save**, as your own typing is. **Apply** puts the change in the editor, where you save it as you save your own changes. If the draft is open in someone else's editor or in another tab, **Do it** is refused, and nothing is saved behind them.

### What a done card links to

- A run it started shows the run's state and "Open the run" with its ID. The state is read again until the run ends.
- An approval it decided says "Approved." or "Rejected.", with "Open the run".
- A run it canceled shows the run as **Canceled**, with "Open the run".
- A trigger it paused or resumed says "Paused." or "Resumed.", with "Open the trigger" and its path. When the workspace's or the instance's pause still holds it, the line says so.
- A draft says "Saved as a draft. Nothing is deployed." or, after **Apply**, "Applied in the editor. Nothing is deployed.", with **Open the draft**. Deploying is still yours to do.
- A dashboard of yours it created or changed says "Created. Only you see it until you share it." or "Saved.", with **Open the dashboard**. One it shared says who sees it now, such as "Shown to the group Front desk (2 members).", and one it deleted says "Deleted.".
- A delete says "Saved a draft that deletes it. Nothing is removed until someone deploys it.", with **Open the Deploy screen**. A deleted draft says "Draft deleted.", with the same link.

### What it read

Under a reply, each thing the assistant read is a quiet line in plain words, such as "Searched the docs for 'approval'" or "Read 10 rows of `orders`". Several in a row fold into "Read 6 things". Press a line to open it: it shows the tool, its arguments and a short summary of what came back.

## Set up a data source or connection

You can ask the assistant to set up a data source, an outside PostgreSQL, MySQL or SQL Server database, or a connection, in the workspace you have open. You need `data_source:write` or `connection:write` there. The assistant is never given the password.

:::steps
1. Ask in words, such as "Set up a data source `erp` for the database at db.example, port 5432, database `erp`, user `reader`." Do not type the password in the message.
2. Read the card. It says what will happen, such as "Save a draft of the data source `erp`, and bind it in `dev` to db.example:5432/erp as `reader`." In a dev workspace, where you have `resource:write` and nothing declares it yet, **Do it** also saves a draft of it. In a production workspace it only binds, and the card says "Nothing here declares it yet: nothing uses it until a deploy or a promotion does."
3. Type the password in the field on the card. It is named as on the Connections screen: **Password** for a data source, **Token or key** for an http connection, **Client secret** for oauth2. It goes from your browser to this instance, sealed, and never to the assistant. When one is stored, the field shows "Stored" with **Replace**, and an empty field keeps it. If the address changed, the stored one is dropped unless you type it again.
4. Press **Do it**. It waits for you in Auto too.
:::

The done card says "Bound, and the check passed." or "Bound, but the check failed:" and the reason, and "Its draft waits to be deployed." when it saved a draft. It links to "Open the data source" or "Open the connection". A data source is checked at once. A connection is tested by a worker: if that takes more than 20 seconds, the card says the test goes on, and the connection's page shows what it finds. An oauth2 connection is not tested: a person authorizes it on its page.

::screenshot{name=console/assistant-binding alt="The Data sources screen with the assistant docked: the message Connect the old records database, and a card to change the binding of the data source old-records, saying a password goes to this instance and never to the assistant, the Password Stored with Replace, and Do it and Don't."}

Once a data source is bound, ask about it, such as "What is in the old records?". The line under the reply names the data source: "Listed the tables of the data source `old-records`".

If you type a password or key in the message box, the console does not send it. A warning shows above the box: "This looks like a password or key. What you send goes to the AI provider and stays in this chat. To set up a data source or connection, ask the assistant: it puts a field for the password on its card." Press **Remove it** to take it out of the message, or **Send anyway**.

## Let it work through a task: Auto

In Ask first every change waits on a card. For a task of many steps, such as drafting a flow and the script it needs, you can turn on **Auto** and the assistant goes on by itself, as far as what you can undo.

:::steps
1. Turn on the **Auto** switch under the message box. With it on, the line beside it says "Works through the task by itself. Still asks before saving code, running, pausing, canceling, approving, sharing, binding or removing anything." With it off: "Off: every change waits for you to press Do it."
2. Send your message. The assistant works through the task. What it did by itself is a quiet line under the reply.
3. When the task ends, read the lines, and press **Undo** on a draft you do not want.
:::

You can turn the switch off while the assistant works. It finishes the change that has begun. Each change after it waits on a card.

The switch holds for that chat, and stays on after a reload. Every new chat starts in Ask first. If a tenant admin turned Auto off for the tenant, there is no switch.

### What the assistant does by itself

| What it does | Ask first | Auto |
| --- | --- | --- |
| Reads (docs, rows, runs, definitions) | Runs | Runs |
| Saves a draft of something it builds, except a script or a code model | Card | Runs, with Undo |
| Saves a draft of a script or a code model, or changes a code model into another kind of model | Card | Card |
| Makes or changes a dashboard of yours | Card | Runs, with Undo |
| Runs a script or starts a flow | Card | Card, unless a tenant admin listed it |
| Decides an approval | Card | Card |
| Cancels a run or a flow run | Card | Card |
| Pauses or resumes a trigger | Card | Card |
| Shares a dashboard of yours, or stops sharing it | Card | Card |
| Sets up a data source or connection | Card | Card |
| Removes or discards anything | Card | Card |
| Asks you a question | Waits for your answer | Waits for your answer |

Never in either mode: deploy, change permissions or settings, or reach a secret. A data source or connection it sets up always waits on a card.

A draft that is open in an editor, yours in another tab or someone else's, still waits on a card for **Apply** in Auto: an open editor wins.

### What Auto did

Each thing Auto did is a quiet line under the reply, in the past tense, such as "Saved a draft of the flow `inventory/large-orders` (new)." Under it is the result, "Saved as a draft. Nothing is deployed." with **Open the draft**, and **Undo** for a draft.

- **Undo** puts the draft back as it was. The line then says "You undid this" and the time, and "The flow is back as it was."
- **Undo** is refused, and the line says why, when someone saved the draft since: "Someone saved this flow after the assistant did, and Undo would lose that work. Open the flow to change it." It is refused too when the draft is open in an editor: open it there and use the editor's Undo, or close it and press **Undo** again.

When the task ends, the line under the reply sums up: "Auto did these 3 things by itself in this task: … Each is listed above, with Undo for a draft."

### When Auto stops

Auto stops after 25 steps on one task, and says so: "Auto took 25 steps on this task, the most it takes by itself, and stopped. What it did is listed above. Say how to go on, and it takes up to 25 more. An operator sets the limit with ASSISTANT_AUTO_STEPS."

### A question from the assistant

In either mode, when it is not sure what you meant, the assistant shows a card, "A question from the assistant", with the question. Choose one of the answers, each a button, or write your own in **Your answer** and press **Answer**. **Don't answer** leaves it. The reply waits for you, also after a reload. The card then says "You answered:" and your answer, or "You did not answer", "Not answered: you wrote again" or "Not answered in time".

## Stop a reply

While a reply is being written, the **Send** button is **Stop**. Press it. What was written so far stays, and the line under it says "Stopped. What was written so far is kept, and nothing more was asked of the provider."

In Auto, the assistant finishes a change that has begun, and makes no other. The line then also says what Auto did and which changes were not made. To take back a draft that it saved, press **Undo** on it.

## Leave a reply running

The instance writes the reply, not the page. You can close the panel, read the help, go to the documentation, reload the page or close the tab. The reply goes on to its end.

When you come back, the chat shows the reply where it is. A reply that is still being written streams on. A reply that ended shows in full.

If a reply ends while you are not looking at its chat, the assistant button at the top of the console shows a dot. The button's name then says why: "Ask the assistant, a reply is ready" or "Ask the assistant, waiting for you". The second is for a change to confirm or a question to answer. Press the button to open that chat. The dot goes when the chat shows.

If the help shows in the panel when the reply ends, the **Assistant** tab shows the dot. A screen reader says "The assistant's reply is ready." or "The assistant is waiting for you." once.

Only **Stop** and the time limit end a reply early. If the instance stops while it writes a reply, the reply ends, and the line says "Cut off: the instance stopped while it wrote this reply. What was written so far is kept. Ask it to go on." Press **Continue** under it to have the assistant go on.

## Start a new chat

Press **New chat**, the pencil button at the top of the panel. A reply that is being written goes on in its own chat. **Chats** lists it as "Writing a reply…". The old chat is kept for you, and is in **Chats**.

## Find, rename and delete your chats

Press **Chats**, the clock button at the top of the panel. The panel shows your chats, newest first, each with its title, when its last message was, and the tokens it used, such as "12,400 sent · 9,800 cached · 300 written". Cached tokens are those the provider read from its cache, billed at a fraction of the price; they show only when the provider reported them. Press one to open it.

:::steps
1. To find a chat, type in **Search your chats by title**. The list narrows as you type. Press the X to clear the box. If it says "No chat's title has '…'.", press **Clear search**. When more chats are still to load, only the ones already shown are searched: press **Load more** first.
2. To rename a chat, press the pencil, **Rename** with its title. Type the new title and press :kbd[Enter]. Press :kbd[Escape] to keep the old one. A blank title is refused: "A chat needs a title: type a word or press Escape to keep its name."
3. To delete a chat, press the bin, **Delete** with its title, and then **Delete chat** in "Delete this chat? It is removed for good." There is no undo.
4. To delete them all, press **Delete all my chats** and confirm "Delete all N of your chats? They are removed for good."
5. Press **Back to the chat**, or :kbd[Esc], to return to the conversation.
:::

The foot of the view says "Chats are kept for N days after their last message." With only `assistant:read`, you can read, rename and delete your chats, but not send: the panel opens on this view, and a tenant admin gives you `assistant:write` to send.

## Come back to a chat

While the assistant is open, the address of the page ends with `?assistant=<id>`, the id of the chat. Reload the page, or open the same address in another tab, and the same chat opens. Close the panel and open it again, and it is still the chat you had. What you typed and did not send is kept for the tab.

Only you read your chats: no one else can, a tenant admin included. They are kept for 90 days after the last message, unless the tenant has set another period under **Retention**.

## The result

The assistant answered in the panel beside your screen. Anything it asked to change waited for your **Do it**, or for your **Don't**. In Auto, what it did by itself is listed under its reply, with **Undo** for a draft.

## If it does not work

- **There is no Ask the assistant button.** You were not given `assistant:write`. Ask a tenant admin. A tenant admin who wants it gives it to themselves.
- **"You don't have the assistant. A tenant admin can give it to you."** Your access was taken away, or never given.
- **"The assistant isn't set up for this tenant. A tenant admin can set it up in AI assistant under Governance."** No provider, key and model yet.
- **"The assistant is turned off for this tenant. A tenant admin can turn it on under Governance › AI assistant."** A tenant admin turned it off.
- **"An operator of this instance turned the assistant off for this tenant."** or **"An operator turned the assistant off for this whole instance, with ASSISTANT_OFF."** Only an operator turns it on again.
- **"Stopped for this month: this tenant has used its monthly cap of tokens."** The line goes on: "The assistant starts again on <date> (UTC), or when a tenant admin raises the cap under Governance › AI assistant." A tenant admin can raise it.
- **A message you sent was not taken.** It goes back into the box, with a line under it saying why. Send it again.
- **"The assistant is still answering in this conversation. Wait for it to end, or stop it, then send again."** A chat has one reply at a time.
- **"The assistant is still writing two replies for you in other chats, the most it writes at once."** A person has two replies at once, also when no page shows them. Open one in **Chats** and press **Stop**, or wait for it to end.
- **"A tenant admin turned Auto off for this tenant, so every change waits on a card for you."** You turned Auto on in a chat after a tenant admin turned it off. There is no switch until they allow it again under Governance › AI assistant.
- **"Auto took 25 steps on this task…"** It reached the most it takes by itself. Say how to go on and it takes up to 25 more.
- **Undo is refused.** The line says why: the draft was saved again since, or it is open in an editor.
- **The reply was cut off.** The instance stopped while it wrote the reply. The line says so and offers **Continue**.

Every line the panel can show is in [The assistant](../../reference/assistant).

## Related

- [The assistant](../../reference/assistant)
- [AI assistant](../../../administer/reference/screens/assistant), the tenant admin's screen
- [Set up the AI assistant](../../../administer/how-to/assistant/set-up-the-assistant), for a tenant admin
- [What the assistant sends](../../../administer/explanation/assistant/what-the-assistant-sends) to the provider, and what it never sends
- [What the AI assistant costs](../../../administer/explanation/assistant/what-it-costs)
