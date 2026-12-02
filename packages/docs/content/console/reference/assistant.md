---
title: The assistant
topic: volvel-assistant
description: "Every control, state and refusal of the assistant's chat: how it opens, the header, the conversation, the message box, Send and Stop, the change box, the lines a reply can end with, the failures, and the permissions it needs."
subjects: [assistant, access]
---

The assistant is a chat beside your work, in the same panel as the help. It answers from the product's documentation and from the screen you are on, reads your data, and proposes changes that wait for you. It uses the tenant's own API key with its provider, and it acts as you. A tenant admin sets it up on the [AI assistant](../../administer/reference/screens/assistant) screen.

How to use it, step by step, is in [Ask the assistant](../how-to/assistant/ask-the-assistant).

## Where it opens

| Way | What it does |
| --- | --- |
| **Ask the assistant** button, in the header beside **Help for this page** | Opens the assistant, or closes the panel when the assistant is showing. The button's tooltip shows the shortcut. |
| :kbd[⌘J] (:kbd[Ctrl+J]) | The same. It is listed in the shortcut sheet only for a person who has the assistant. |
| **Ask the assistant** in the command palette (:kbd[⌘K]), under **Actions** | Opens the assistant. |
| **Ask the assistant** in the account menu | Opens the assistant. |
| `?assistant=<id>` on any address of a tenant | Opens the assistant on that chat. `?assistant=` opens a new chat. While the assistant shows, the address says which chat it is, so a reload or a copied link opens the same one. Closing the panel, or showing the help, takes it out of the address. |

The button, the shortcut and the two entries are drawn only for a person who holds `assistant:write` in the tenant. A screen with no tenant, the instance's and your account's, has no assistant.

## The panel

The panel has two tabs, **Help** and **Assistant** (the tab list is named "Beside the work"). The tabs show only for a person who has the assistant. :kbd[F1] shows the help and :kbd[⌘J] shows the assistant, each closing the panel when its own tab is already showing; :kbd[←] and :kbd[→] on the tabs move between them. Each tab, once shown, stays in place while the panel is open: the help keeps its page, the chat its scroll and the words you typed.

### Placement

| Window width | Placement |
| --- | --- |
| 1280 px and wider, and no inspector docked beside a list; or 1680 px and wider | Docked beside the work, 380 px wide. The page makes room for it and gives it back when it closes. |
| 768 px up to the above, or while an inspector already sits beside a list below 1680 px | Over the right edge, 380 px wide, on a scrim. A click on the scrim closes it. |
| Under 768 px | The whole screen. The message box stays above the on-screen keyboard. |

The panel is never a dialog: nothing behind it is dimmed out of reach, and the keyboard is not held in it. :kbd[Esc] closes it while focus is inside it, unless text is selected in the message box or a popover inside it is open. When it closes, focus goes back to what had it when the panel opened.

## Controls

| Control | What it does |
| --- | --- |
| Title | The chat's title: the first line of its first message once it has one, **New chat** before. "Assistant" when you do not have it. |
| **New chat**, the pencil in the header | Starts an empty chat. If a reply is being written it is stopped first. Not shown when you do not have the assistant. |
| **Close the assistant**, the X in the header | Closes the panel. The chat is kept, and shows again when the panel opens on the same screen. |
| **Conversation**, the log | The messages and the reply as it is written. It follows the end of the reply until you scroll up or select text. It can be reached by keyboard to scroll it. |
| **Jump to latest** | Shown when the conversation is not at its end. Scrolls to the end. |
| **Message the assistant** | The message box, with the placeholder "Ask about this screen…". It grows with what you type, to a limit. :kbd[Enter] sends, :kbd[Shift+Enter] adds a line. What you typed and did not send is kept for the tab, for each chat. |
| **Send** | Sends the message. Disabled while the box is empty. |
| **Stop** | Takes the place of **Send** while a reply is being written. Ends the reply and keeps what was written. |
| **Continue** | Under a reply that was cut at the model's limit. Sends "Continue" for you. |
| **Do it**, **Don't**, **Apply** | On a change box. See below. |
| **Try again** | On "Whether you have the assistant could not be read." and on "The conversation could not be loaded." |
| **Start a new chat** | On "This conversation was deleted or is not yours." |

A message is sent with where you are: the address without its query, the area, the section, the workspace, the help topic, the object you have open (its kind, name, id and title) and the flow editor's selected step. Never what is in a field or the rows on screen.

## The conversation

| What you see | When |
| --- | --- |
| **Ask about this screen or the product**, with "The assistant reads the product's documentation and knows the screen you are on. It acts as you, and changes nothing until you confirm." | A chat with no messages. |
| What you wrote, on the right | Each of your messages. |
| The reply, on the left | Written as it arrives, as text with links, lists and code. A link to a help page opens it in the **Help** tab. A link that leaves the instance is marked "(opens another site)". A link to a screen of the console opens it. A picture in a reply is never loaded, and HTML is shown as words. |
| **Thinking…** | After you send and before the first word. |
| A quiet line under the reply, such as "Used read_rows" | A tool the assistant used, one line each. While the reply is written the line is the stream's words for the tool. |
| **Reconnecting…** | The connection dropped partway. The chat is read again until the reply's end is kept. |
| Skeleton, "Loading the assistant" or "Loading the conversation" | While it is read. |

## The change box

When the assistant wants to run a script, start a flow, decide an approval, or save a draft of a flow, script or table, it shows a box labeled "A change the assistant proposes". It has the sentence on what will happen, a status line, and, while it waits, its buttons. Nothing is done until you press **Do it**.

| Button | What it does |
| --- | --- |
| **Do it** | Makes the change as you, with your permissions checked again at that moment. |
| **Don't** | Declines it. Nothing is written and no audit entry is made. The assistant is told, and does not propose it again unless asked. |
| **Apply** | Instead of **Do it**, when the change is to a draft of a flow, script or table that is open in the editor in this tab. Puts the change in that editor as one step to undo. If the draft changed meanwhile it says why in a red line under the box, and nothing is applied. |

| Status line | When |
| --- | --- |
| "Waits for you. Nothing is done until you press Do it." | Waiting. |
| "Waits for you. The flow is open here: Apply puts the change in its editor as one step to undo." (or "script", "table") | Waiting, with its draft open in this tab. |
| "Being done…" | **Do it** was pressed and the change is running. |
| "Done." | It was made. |
| "You declined." | **Don't** was pressed. |
| "It was tried, and it failed." | It was tried and the change failed. |
| "Not done: it waited too long, or you wrote again." | It waited 30 minutes, or you sent another message. |

Pressing a box that is no longer waiting says why: "This is being done now.", "This was already done.", "This was declined, so it was not done.", "This was tried, and it failed. Ask again if you still want it." or "This was not done. Ask again if you still want it." Pressing **Do it** is refused when the draft is open in someone else's editor or another tab of yours, in words that say who has it open.

Reading does not wait: the assistant reads without a box, within what you may read. It never deploys, promotes or publishes, changes permissions or settings, or reads a secret's value.

## How a reply ends

A reply that ends other than plainly has a line under it. The line is the words the instance sent with the end; the console's own words below are used only when it sent none. A line in red marks a failure.

| Ends with | The line |
| --- | --- |
| You pressed **Stop** | "Stopped. What was written so far is kept, and nothing more was asked of the provider." (the console's own: "Stopped") |
| A change waits | "The assistant proposed a change, and nothing is done yet. Press Do it to make it (Apply, when its draft is open here), or Don't." With more than one: "The assistant proposed N changes, and nothing is done yet. Press Do it on each to make it, in order, or Don't." |
| The model's limit | "The reply reached the most the model may write at once, and was cut. Ask it to go on, or ask for less at a time." with **Continue**. |
| The model declined | "Claude declined to answer this. Ask in other words, or start a new chat." (ChatGPT or Gemini for the other providers). In red. |
| The provider is busy | The provider's words, or "The provider is busy. Try again in a minute." In red. |
| It failed | The provider's words, or "Something went wrong on the instance while the assistant answered. Try again; if it goes on, an operator can find what happened in the instance's logs." In red. |
| The monthly cap | "This tenant has used its assistant allowance for this month. A tenant admin can raise it under Governance › AI assistant." In red. |
| Too many steps or too long | "The assistant took N steps without finishing, the most one reply may take, and was stopped. Ask it to go on, or ask for less at a time. An operator sets the limit with ASSISTANT_MAX_STEPS." Or, for time: "The reply took 5 minutes, the most one reply may take, and was stopped. … An operator sets the limit with ASSISTANT_TURN_SECONDS." |
| The conversation was long | "Older messages of this conversation were left out: it is longer than the model takes at once. Start a new chat to keep everything in view." |

The limits are 20 steps and 300 seconds unless the operator set others. See [How an instance is configured](../../self-host/reference/running/configuration).

## When a message is not taken

A message that was refused before the reply began is put back in the message box, and a red line above the box says why. The line is an alert, so a screen reader says it.

| Line | Cause |
| --- | --- |
| "You don't have the assistant. A tenant admin can give it to you." | You do not hold `assistant:write`. |
| "This tenant has used its assistant allowance for the month. It starts again on <date>." | The tenant's monthly cap of tokens is reached. The date is the 1st of next month (UTC). |
| The instance's words, beginning "The assistant is turned off for this tenant.", "An operator of this instance turned the assistant off for this tenant." or "An operator turned the assistant off for this whole instance, with ASSISTANT_OFF." | The assistant is off. |
| "The assistant is not set up in this tenant yet. A tenant admin chooses a provider, a model and a key under Governance › AI assistant." | Not set up. |
| "This conversation was deleted or is not yours." | The chat is gone. |
| "The assistant is still answering in this conversation. Wait for it to end, or stop it, then send again." | One reply at a time in a chat. |
| "The assistant writes at most 2 replies at once for one person. Wait for one to end, or stop it." | Two replies at once for a person. |
| "Offline. Your message is kept." | The browser is offline. |
| "The instance could not be reached. Your message is kept: send it again." | No answer from the instance. |
| "Stopped before it was sent. Your message is kept." | You pressed **Stop** before the reply began. |

## Blocked

When the assistant cannot be used, the message box is replaced by a line, and the buttons of a change box are gone.

| Line | When |
| --- | --- |
| "You don't have the assistant. A tenant admin can give it to you." | You reached it by a link and do not hold `assistant:write`. The title is "Assistant" and there is no **New chat**. |
| "The assistant is off for this tenant." | A tenant admin turned it off. |
| "The instance's operator has turned the assistant off." | An operator turned it off for this tenant (**Tenant powers**) or for every tenant (`ASSISTANT_OFF`). |
| "The assistant isn't set up for this tenant. A tenant admin can set it up in AI assistant under Governance." | No provider, key and model yet. With `assistant_settings:write` **AI assistant** is a link. |
| The cap's line | The tenant used its monthly allowance. |

The panel asks again whether you have it after any of these refusals.

## Keyboard

| Keys | Where | Does |
| --- | --- | --- |
| :kbd[⌘J] (:kbd[Ctrl+J]) | Anywhere in a tenant, for a person who has it | Opens the assistant, or closes the panel when it shows. |
| :kbd[F1] | Anywhere | Shows the help, or closes the panel when it shows. |
| :kbd[←] :kbd[→] | The tabs | Move between **Help** and **Assistant**. |
| :kbd[Enter] | Message box | Sends. Not while an input method is composing text. |
| :kbd[Shift+Enter] | Message box | A new line. |
| :kbd[Esc] | In the panel | Closes it, and gives focus back. |

When the panel opens, the message box has focus. When you move to the assistant tab with the panel open, focus goes to the message box too.

## Permissions

| Action | Needs |
| --- | --- |
| Open the assistant and send messages | `assistant:write`, from `assistant_user` or a role that names it. No wildcard gives it, and a service account, an end user or an app sign-in is refused. |
| Read, rename and delete your own chats through the API | `assistant:read`, which `assistant_user` holds. |
| Do something it proposes | The permission that something needs, checked again at **Do it**. The assistant is not offered a tool whose permission you lack. |
| Set the assistant up | `assistant_settings:write`. |

What the assistant does is recorded in the audit log as you, marked `via: "assistant"`. A run it started says so in its trigger.

## Related

- [Ask the assistant](../how-to/assistant/ask-the-assistant)
- [AI assistant](../../administer/reference/screens/assistant): the settings, the cap and what is sent to the provider
- [Keyboard and accessibility](../../start/reference/accessibility)
- [What the assistant sends](../../administer/explanation/assistant/what-the-assistant-sends)
