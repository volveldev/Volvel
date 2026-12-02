---
title: Ask the assistant
description: "Open the AI assistant beside your work, ask it a question, and confirm or decline the change it proposes. Covers who has it, what it can do, stopping a reply and coming back to a chat."
subjects: [assistant, access]
---

## Ask the assistant

By the end you have asked the assistant a question about the screen you are on, and you know how to let it do something, or stop it.

The assistant is a chat in the console. It uses your tenant's own API key with a provider (Anthropic, OpenAI or Google Gemini), and it acts as you: it reads what you may read, and it can do nothing you could not do yourself.

## Before you start

- You need the permission `assistant:write`. It comes from the built-in role `assistant_user`, or from a role that names it. No wildcard gives it, so a tenant admin does not have it until someone gives it to them. A tenant admin gives it under **Members & access**, or from the **AI assistant** screen with **Give it to someone**. See [AI assistant](../../../administer/reference/screens/assistant).
- A tenant admin has set the assistant up: a provider, its key and a model, and turned it on. Until then the chat says so. The set-up is on the same screen.
- You are in a tenant. The screens of the instance and of your account have no assistant.

Without the permission the console shows no **Ask the assistant** button, and :kbd[⌘J] (:kbd[Ctrl+J]) does nothing.

## Open it

:::steps
1. Press **Ask the assistant** in the header, beside **Help for this page**. Or press :kbd[⌘J] (:kbd[Ctrl+J] on Windows and Linux), or open the command palette with :kbd[⌘K] and choose **Ask the assistant**, or open your account menu and choose **Ask the assistant**.
2. The assistant opens beside your work, in the same panel that holds the help. On a wide screen it sits next to the page and the page makes room. On a tablet it slides in over the right edge. On a phone it takes the whole screen. The cursor is in the box **Message the assistant**.
3. Type your message and press :kbd[Enter]. Press :kbd[Shift+Enter] for a new line in the message.
:::

The panel has two tabs, **Help** and **Assistant**. :kbd[F1] shows the help and :kbd[⌘J] shows the assistant: each also closes the panel when its own tab is showing. Each tab keeps its place while you move between them.

The reply is written as it arrives. With each message the console tells the assistant where you are: the screen, the workspace, what you have open and the step selected in the flow editor. So "this step" means the one you are looking at. It does not send what you typed in a field, or the rows on screen.

::screenshot{name=console/assistant-phone alt="The assistant on a phone, filling the screen: the Help and Assistant tabs, the question How do approvals work?, the lines Used search_docs and Used read_doc_page, the answer, and the box Message the assistant with Send."}

## What it can do

- **Answer from the documentation and from your screen.** It searches the product's documentation and links the pages it used. A link to a page opens in the **Help** tab.
- **Read your data, as you may.** Ask which orders are still open, why last night's import failed, or what waits for your approval. It reads rows, runs, flow runs and definitions through the same checks as the console, and masks values under a secret-like name. If you may not read something, it says what you lack.
- **Operate, with your confirmation.** It can run a script, start a flow and decide an approval. Each waits for you: see below.
- **Draft flows, scripts and tables.** It saves a draft, the same one the editor would save. It never deploys: a person deploys from the editor or the **Deploy** screen.

## Confirm or decline a change

When the assistant wants to change something, it does not do it. It shows a box labeled **A change the assistant proposes**, with a sentence on what it will do, such as "Start `inventory/reorder` with sku SKU-118, quantity 40." Under it: "Waits for you. Nothing is done until you press Do it."

:::steps
1. Read the sentence. It says what will happen, and to what.
2. Press **Do it** to make the change as you. The box then says "Done." If it failed, it says "It was tried, and it failed."
3. Or press **Don't**. Nothing is written, and the box says "You declined." The assistant is told you declined and does not propose it again unless you ask.
:::

Your permission is checked again when you press **Do it**. A change waits 30 minutes, or until you send another message. After that the box says "Not done: it waited too long, or you wrote again." and you ask again.

::screenshot{name=console/assistant-change alt="A flow open in the console with the assistant docked on the right: the message Order more of the lowest line, the lines Used read_rows and Used start_inventory__reorder, and a box that says what it will start, Waits for you, with the buttons Do it and Don't."}

When the change is a draft of a flow, script or table that is open in the editor in this tab, the box says "Waits for you. The flow is open here: Apply puts the change in its editor as one step to undo." and its button is **Apply** instead of **Do it**. **Apply** puts the change in the editor, where you save it as you save your own changes. If the draft is open in someone else's editor or in another tab, **Do it** is refused, and nothing is saved behind them.

## Stop a reply

While a reply is being written, the **Send** button is **Stop**. Press it. What was written so far stays, and the line under it says "Stopped". Nothing more is asked of the provider.

## Start a new chat

Press **New chat**, the pencil button at the top of the panel. If a reply is being written, it is stopped. The old chat is kept for you.

## Come back to a chat

While the assistant is open, the address of the page ends with `?assistant=<id>`, the id of the chat. Reload the page, or open the same address in another tab, and the same chat opens. Close the panel and open it again, and it is still the chat you had. What you typed and did not send is kept for the tab.

Only you read your chats: no one else can, a tenant admin included. They are kept for 90 days after the last message, unless the tenant has set another period under **Retention**.

## The result

The assistant answered in the panel beside your screen. Anything it proposed waited for your **Do it**, or for your **Don't**.

## If it does not work

- **There is no Ask the assistant button.** You were not given `assistant:write`. Ask a tenant admin. A tenant admin who wants it gives it to themselves.
- **"You don't have the assistant. A tenant admin can give it to you."** Your access was taken away, or never given.
- **"The assistant isn't set up for this tenant. A tenant admin can set it up in AI assistant under Governance."** No provider, key and model yet.
- **"The assistant is off for this tenant."** A tenant admin turned it off.
- **"The instance's operator has turned the assistant off."** An operator turned it off, for this tenant or for the whole instance. Only an operator turns it on again.
- **"This tenant has used its assistant allowance for the month. It starts again on …"** The tenant's monthly cap of tokens is reached. A tenant admin can raise it.
- **A message you sent was not taken.** It goes back into the box, with a line under it saying why. Send it again.
- **"The assistant is still answering in this conversation. Wait for it to end, or stop it, then send again."** A chat has one reply at a time, and a person has two at once.
- **The reply was cut off.** The line says so and offers **Continue**.

Every line the panel can show is in [The assistant](../../reference/assistant).

## Related

- [The assistant](../../reference/assistant)
- [AI assistant](../../../administer/reference/screens/assistant), the tenant admin's screen
- [Set up the AI assistant](../../../administer/how-to/assistant/set-up-the-assistant), for a tenant admin
- [What the assistant sends](../../../administer/explanation/assistant/what-the-assistant-sends) to the provider, and what it never sends
