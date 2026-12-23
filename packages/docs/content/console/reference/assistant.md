---
title: The assistant
topic: volvel-assistant
description: "Every control, state and refusal of the assistant's chat: how it opens, the header, the conversation, the message box, Send and Stop, the change card, the tool lines, the Chats view, the lines a reply can end with, the failures, and the permissions it needs."
subjects: [assistant, access]
---

The assistant is a chat beside your work, in the same panel as the help. It answers from the product's documentation and from the screen you are on, reads your data, and asks to make changes that wait for you. In [Auto](#auto) it does what can be undone by itself. It uses the tenant's own API key with its provider, and it acts as you. A tenant admin sets it up on the [AI assistant](../../administer/reference/screens/assistant) screen.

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

The panel has two tabs, **Help** and **Assistant** (the tab list is named "Beside the work"), at its top beside its close button, the X. The tabs show only for a person who has the assistant. :kbd[F1] shows the help and :kbd[⌘J] shows the assistant, each closing the panel when its own tab is already showing; :kbd[←], :kbd[→], :kbd[Home] and :kbd[End] on the tabs move between them. The **Assistant** tab carries a dot while a reply that you did not see is ready, or waits for you, and the help shows. The same dot is on the assistant button at the top of the console when the panel is closed or shows another chat. See [Replies you did not see](#replies-you-did-not-see).

The panel itself never scrolls. Its tabs, the chat's title and buttons stay at the top and the message box at the bottom; only the conversation scrolls, and on **Help** only the page. Each tab keeps its place: the help its page and where you were on it, the chat where you were in it, for each chat, and the words you typed. Moving between the tabs, opening another chat from **Chats** and back, or closing the panel and opening it again keeps it. Where you were scrolled is kept until the page is reloaded.

A link to the help in a reply opens it on the **Help** tab, with the line "Opened from your chat" and a **Back to chat** button. **Back to chat**, or the **Assistant** tab, shows the same chat where you left it.

::screenshot{name=console/assistant-help-link alt="The Events screen with the panel docked on the right on its Help tab, showing the help page Approvals under the line Opened from your chat and the button Back to chat. The Assistant tab is beside the Help tab at the top."}

### Placement

| Window width | Placement |
| --- | --- |
| 1280 px and wider, and no inspector docked beside a list; or 1680 px and wider | Docked beside the work, 420 px wide until you [resize it](#resizing). The page makes room for it and gives it back when it closes. |
| 768 px up to the above, or while an inspector already sits beside a list below 1680 px | Over the right edge, 380 px wide, on a scrim. A click on the scrim closes it. |
| Under 768 px | The whole screen. The message box stays above the on-screen keyboard. |

Docked or over the page, the panel is never a dialog: nothing behind it is dimmed out of reach, and the keyboard is not held in it. :kbd[Esc] closes it while focus is inside it, unless text is selected in the message box or a popover inside it is open. When it closes, focus goes back to what had it when the panel opened.

### Resizing

Docked, the panel's left edge sets its width. Point at it and it shows a grip; drag it, and the width shows beside it in pixels until you let go. The width runs from 340 px to half the window, and a window made narrower makes the panel fit again. A double-click on the edge puts it back to 420 px.

The edge can take focus with :kbd[Tab]. It is a separator named "Resize the panel" whose value is the width: :kbd[←] makes the panel 16 px wider, :kbd[→] 16 px narrower, and :kbd[Home] puts it back to 420 px. Over the right edge and on a phone the panel keeps its own width and has no edge to drag.

### Popped out

::screenshot{name=console/assistant-window alt="The Events screen at its full width, with the assistant in a window over its bottom-right corner. The window's header has a grip, the Help and Assistant tabs, and the Dock, Minimize and Close buttons; below it the chat answers which stock is low."}

From 768 px wide, **Pop out the panel**, the picture-in-picture button in the panel's header, takes the panel out of the page into a window over it. The docked panel slides away and the page gets its full width back, while the window fades in, 420 × 640 px in the bottom-right corner the first time. In the window's header, **Dock the panel** puts it back beside the work at the width it had, and **Minimize the panel** shrinks it to a pill in its nearest corner.

- **Moving.** Drag the window by its header. Let go within 16 px of an edge of the browser window, or of two edges, and it snaps there, 16 px in from the edge and under the console's top bar; while you drag, an outline shows where it will go. The grip at the left of the header, **Move or resize the panel**, takes focus with :kbd[Tab]: the arrow keys move the window by 16 px, and :kbd[Shift] with the arrow keys makes it wider or narrower, taller or shorter, by 16 px.
- **Resizing.** Drag any edge or corner. The window is at least 320 × 360 px.
- **Staying on screen.** When the browser window gets smaller, the window moves, and shrinks if it has to, so all of it stays in view. Made larger again, it is where you left it.
- **The pill.** It says what the assistant is doing: "Assistant · working, step 3" while a reply is written, "Assistant · waiting for you" or "Assistant · reply ready" for a reply you did not see, and otherwise the tab, "Help" or "Assistant". A click on it brings the window back as it was. The Help and Assistant buttons, :kbd[F1], :kbd[⌘J] and a link to the help bring it back too.

The window is a dialog that is not modal, named "Help and Assistant" ("Help" for a person without the assistant): the page behind it stays in reach and focus is not held in it. :kbd[Esc] inside it closes it. Popped out or docked, focus goes to the button that undoes it; minimized, to the pill; brought back, into the window. Moving between screens in the same tenant keeps the window open with its place, size, tab, chat and scroll. Leaving the tenant, for another tenant or the instance's own screens, closes it and forgets its place and size; your chats stay, under **Chats**. Under 768 px there is no window: the panel takes the whole screen, whichever way it was last open, and has no **Pop out** button.

### Kept for the tab

The browser tab keeps the panel for each tenant until it is closed: whether it is open, docked, popped out or minimized, its width, the window's place and size, its tab, the page of the help, and the chat. A reload opens it as it was, and focus stays on the page. Opened again from the header, :kbd[F1] or :kbd[⌘J], it opens as you last had it, on the tab you asked for. None of it is kept on the server or follows you to another device, and signing out forgets it.

## Controls

| Control | What it does |
| --- | --- |
| Title | The chat's title: the first line of its first message once it has one, **New chat** before. "Assistant" when you do not have it. |
| **New chat**, the pencil in the header | Starts an empty chat. A reply that is being written goes on in its own chat. Not shown when you do not have the assistant. |
| **Chats**, the clock button in the header (tooltip "Your past chats") | Shows [your past chats](#the-chats-view) in place of the conversation. Not shown when you do not have the assistant. |
| **Close the assistant**, the X beside the tabs | Closes the panel. The chat is kept, and shows again when the panel opens on the same screen, where you left it. Its name is **Close help** while the help shows. |
| **Conversation**, the log | The messages and the reply as it is written. It follows the end of the reply until you scroll up or select text. It can be reached by keyboard to scroll it. |
| **1 new message**, **2 new messages** … | Above the message box, when messages arrived while you were scrolled up. Scrolls to the end, which the conversation then follows. |
| **Jump to latest** | In the same place, when the conversation is not at its end and nothing new arrived. Scrolls to the end. |
| **Message the assistant** | The message box, with the placeholder "Ask about this screen…". It grows with what you type, to a limit. :kbd[Enter] sends, :kbd[Shift+Enter] adds a line. What you typed and did not send is kept for the tab, for each chat. |
| **Auto**, a switch under the message box | Turns [Auto](#auto) on or off for this chat. It says "Works through the task by itself. Still asks before saving code, running, pausing, canceling, approving, sharing, binding or removing anything." while on, and "Off: every change waits for you to press Do it." while off. Kept on the chat, also after a reload; a new chat starts off. Not shown when a tenant admin turned Auto off. |
| **Send** | Sends the message. Disabled while the box is empty, and while your first message starts a new chat. What you type meanwhile stays in the box, and a line above it says why. |
| **Stop** | Takes the place of **Send** while a reply is being written. Ends the reply and keeps what was written. A change that has begun is finished. No other change of the reply is made. |
| **Continue** | Under a reply that was cut at the model's limit. Sends "Continue" for you. |
| **Do it**, **Don't**, **Apply** | On a change card. See below. |
| **Remove it**, **Send anyway** | On the warning above the message box when what you wrote looks like a password or key. See [The message box notices a secret](#the-message-box-notices-a-secret). |
| **Undo** | On a line of what Auto did, for a draft it saved. See [Auto](#auto). |
| **Answer**, **Don't answer** | On a [question card](#the-question-card). |
| **Waiting for you** | A marker above the message box while a change waits. See below. |
| **Try again** | On "Whether you have the assistant could not be read." and on "The conversation could not be loaded." |
| **Start a new chat** | On "This conversation was deleted or is not yours." |

After you press **Stop**, a line above the message box says what came of it:

| The line | When |
| --- | --- |
| "Stopping the reply. The assistant finishes a change that has begun." | Until the reply ends. |
| "Stop did not reach the instance, so the reply goes on. Press Stop to try again." | The instance did not answer. |
| "The reply has not started yet, so it was not stopped. Press Stop to try again." | You pressed **Stop** before the instance took your message. |
| "The reply was not stopped." and the reason | The instance refused it. |

A message is sent with where you are: the address without its query, the area, the section, the workspace, the help topic, the object you have open (its kind, name, id and title) and the flow editor's selected step. Never what is in a field or the rows on screen.

## The conversation

| What you see | When |
| --- | --- |
| **Ask about this screen or the product**, with "The assistant reads the product's documentation and knows the screen you are on. It acts as you, and changes nothing until you confirm." In Auto: "The assistant reads the product's documentation and knows the screen you are on. It acts as you. In Auto it works through your task by itself, saving drafts you can undo, and still asks before saving code, running, canceling, approving, sharing or removing anything." | A chat with no messages. |
| What you wrote, on the right | Each of your messages. |
| The reply, on the left | Written as it arrives, as text with links, lists and code. A link to a help page opens it in the **Help** tab. A link that leaves the instance is marked "(opens another site)". A link to a screen of the console opens it. A picture in a reply is never loaded, and HTML is shown as words. |
| **Thinking…** | After you send and before the first word. |
| A quiet line under the reply, such as "Searched the docs for 'approval'" | A tool the assistant used. See [Tool lines](#tool-lines). |
| **Reconnecting…** | The connection dropped partway. The chat is read again until the reply's end is kept. |
| Skeleton, "Loading the assistant" or "Loading the conversation" | While it is read. |

## The change card

In Ask first, when the assistant wants to run a script, start a flow, decide an approval, cancel a run, pause or resume a trigger, set up a data source or connection, save a draft of something it builds, delete a resource or delete a draft, it shows a card, the section "A change the assistant asks to make". Nothing is done until you press **Do it**. The card is never focused for you, and :kbd[Enter] in the message box never presses one of its buttons.

| Part | What it shows |
| --- | --- |
| The sentence | What will happen, said first, such as "Start `inventory/reorder` with sku SKU-118, quantity 40." |
| A production line | "This is a production workspace. What this changes, changes in production." and an amber edge, while the card waits and the workspace is production. |
| The details | **Where**: the workspace, with a production tag when it is production. For a draft, its kind (flow, script, table, dashboard, app, interface, page, query, schedule or trigger) and its path, as a link, with the whole path on hover. For anything else, each input that it is given, by name, in the order the sentence names them, with its whole value as text. An input that names a row by its ID shows the row's label and the ID, such as "Hartley's (01J…)". A long value shows its first 12 lines. **Show all** shows the rest, and **Show less** cuts it to 12 lines again. |
| **Once deployed** | For a draft that reaches outside once it is deployed, what it will do: a schedule or an event trigger that starts runs on its own, a webhook or a form at a public address, actions that run scripts or flows or change rows, an app or a documentation site anyone can open without signing in. |
| The change | For a draft, what changes, as a before and after. A long change is cut to a height. Then **Show all** shows it whole, and **Show less** cuts it again. A change that fits has no button. |
| The line under it | While it waits, the words in the next table. |
| Buttons | **Do it** and **Don't**, or **Apply** and **Don't**. Neither has focus when the card arrives. |

| Button | What it does |
| --- | --- |
| **Do it** | Makes the change as you, with your permissions checked again at that moment. Pressed twice, it writes once. |
| **Don't** | Declines it. Nothing is written and no audit entry is made. The assistant is told, and does not propose it again unless asked. |
| **Apply** | Instead of **Do it**, when the change is to a draft that is open in its editor in this tab: a flow, script, table, dashboard, app's pages, page of documentation, saved query, schedule or trigger. Puts the change in that editor as one step to undo, and writes nothing. If the draft changed meanwhile it says why under the card, and nothing is applied. |

| Line under the card | When |
| --- | --- |
| "Nothing is done until you press Do it." | Waiting. |
| "The flow is open here: Apply puts the change in its editor as one step to undo." (or "script", "table", "dashboard", "interface", "page", "query", "schedule", "trigger") | Waiting, with its draft open in this tab. |
| "Waits for you once the reply ends." | The reply that asked is still being written. The buttons come when it ends. |
| "Being done…" | **Do it** was pressed and the change is running. |
| The refusal's words, with **Ask again** when the draft changed | **Do it** or **Apply** was refused and the card still waits: the draft is open in someone else's editor or another tab of yours, it changed, or it is not open here. In amber. |

### The record

Once decided, the card stays in the conversation as the record, and the buttons are gone.

| Record | When |
| --- | --- |
| "Done by you · <time>" | It was made. |
| "You declined · <time>" | **Don't** was pressed. |
| "Declined: you wrote again" | It waited and you sent another message instead. |
| "Refused: <words>" | The server refused it, or it was tried and failed with no run to show. The words are the refusal's own. In red. |
| "Expired: ask again", with **Ask again** | It waited 30 minutes. **Ask again** sends the request again. |

A card that is still waiting is kept: reload the page, or come back to the chat, and it waits there. While one waits, a marker, **Waiting for you**, sits above the message box. Pressing it scrolls to the card and puts focus on it. The marker is not shown while a reply is being written or a change is being done.

Pressing a card that is no longer waiting says why: "This is being done now.", "This was already done.", "This was declined, so it was not done. Ask again if you still want it.", "This was tried, and it failed. Ask again if you still want it." or "This was not done. Ask again if you still want it."

### What a done card links to

| It made | The record adds |
| --- | --- |
| A run of a script or a flow | The run's state, how long it took once it started, and "Open the run <id>". The state is read again every 3 seconds until the run ends. |
| A decision on an approval | "Approved." or "Rejected.", and "Open the run <id>". |
| A canceled run or flow run | The run's state, **Canceled**, and "Open the run <id>". |
| A trigger paused or resumed | "Paused." or "Resumed.", then "The workspace's pause still holds it." or "The instance's pause still holds it." when one does, and "Open the trigger <path>", which opens its row on the Triggers screen. |
| A draft | "Saved as a draft. Nothing is deployed." or, from **Apply**, "Applied in the editor. Nothing is deployed.", and **Open the draft**, which opens it in its editor. Deploying stays your own act. |
| A draft that deletes a resource | "Saved a draft that deletes it. Nothing is removed until someone deploys it.", and **Open the Deploy screen**. |
| A draft deleted | "Draft deleted. What is deployed stays as it was.", or "Draft deleted." for one never deployed, and **Open the Deploy screen**. |
| A data source or connection bound | "Bound, and the check passed." or "Bound, but the check failed: <words>", with " Its draft waits to be deployed." when a draft was saved, and "Open the data source <path>" or "Open the connection <path>". |

Reading does not wait: the assistant reads without a card, within what you may read. It never deploys, promotes or publishes, changes permissions or settings, or reads a secret's value.

### What a screen reader is told

A card that arrives is said once: "The assistant asks: <the sentence> Do it or Don't." When it is decided it is said once more: "Done: <the sentence>", "You declined the change.", "The change was declined: you wrote again.", "The change was refused, and nothing was done." or "The change expired, and nothing was done. Ask again if you still want it." Cards already in a chat when it opens are not said.

## Auto

A chat is in **Ask first**, where every change waits on a card, or in **Auto**, which the **Auto** switch turns on. What each call does is set by one table:

| What it does | Ask first | Auto |
| --- | --- | --- |
| Reads (docs, rows, runs, definitions) | Runs | Runs |
| Saves a draft of something it builds, except a script or a code model | Card | Runs, with Undo |
| Saves a draft of a script or a code model, or changes a code model into another kind of model | Card | Card |
| Makes or changes a dashboard of yours | Card | Runs, with Undo |
| Runs a script or starts a flow | Card | Card, unless a tenant admin listed it |
| Runs a model, or a model and what reads it | Card | Card, unless a tenant admin listed each model it runs |
| Decides an approval | Card | Card |
| Cancels a run or a flow run | Card | Card |
| Pauses or resumes a trigger | Card | Card |
| Shares a dashboard of yours, or stops sharing it | Card | Card |
| Sets up a data source or connection | Card | Card |
| Removes or discards anything | Card | Card |
| Asks you a question | Waits for your answer | Waits for your answer |

The assistant runs a script or starts a flow by its path, in the workspace you have open, with `run:write` or `flow_run:write` on it. Each is decided by its path: its card names the script or flow and each input it is given, and a tenant admin's list says which paths Auto runs by itself. A path renamed recently still reaches what it names now. An input that does not fit what the script or flow takes is refused before any card, and the assistant is told why.

The assistant runs a deployed model with `run` too, in the workspace you have open, with `model_run:write` there: the model alone, with every model that reads it, or only the models on the way to those it names. Its card names each model in the order they run, such as "Run the model `reports/by_clinic`, then the model that reads it: `reports/top`. Each writes its table again." Once done, the card links to the pipeline run. A model runs in the background; the run is recorded as started from the assistant, by you. In Auto, a model's run goes without a card when a tenant admin listed the model, or a pipeline it is in (or in a pipeline inside it). A run of several models, with what reads it or to the models it names, goes without a card only when every model it runs is listed. Otherwise it waits on its card, which ends with which ones are not, such as "Auto asks first: `reports/top` is not listed to run without asking." or, when none is, "Auto asks first: none of these models is listed to run without asking."

Sharing a dashboard of yours shows it, and the rows its widgets read, to others, so it always waits on a card, in Auto too. Its card names who sees it now and who will: everyone in the workspace who may see dashboards, groups with how many members each has, or only you. Deleting one always waits too, and its card ends with "Deleting cannot be undone.". The assistant makes, changes, shares and deletes only your own dashboards in the workspace you have open, never one another member shared with you or one the workspace keeps as a resource, and it needs `dashboard:write` and your own sign-in. A dashboard of yours keeps no earlier versions: in Auto, **Undo** puts back what it was, or deletes one it made, while nobody saved it since.

Canceling cannot be undone and can leave work half done, so it always waits on a card, in Auto too. Its card says what the run has done so far, such as "It has been running for 3 minutes, and has written 12 log lines." or, for a flow run, which steps ended and which wait for an approval, and ends with "Canceling cannot be undone, and what it already did stays done." A pause or a resume names no flow or script a tenant admin could list, so Auto never does it by itself either. The assistant cancels, pauses and resumes in the workspace you have open, with `run:write`, `flow_run:write` or `trigger:write`.

Deleting a resource and deleting a draft always wait on a card, in Auto too, and only in a development workspace, with `resource:write`. The assistant never deletes a resource itself: it saves a draft that deletes it, and the resource is removed when someone deploys the drafts from the Deploy screen. Its card names what in the workspace names the resource, such as "The flow `orders/run`, and the schedule `nightly/greet` name it: change them before it is deployed.", what goes with it (an app's pages; a table's rows are kept, retired), and ends with how to bring it back: "To bring it back: delete this draft before it is deployed; once deployed, roll the workspace back to the version before." A resource kept in the repository is removed there. Deleting a draft is as the Deploy screen's **Delete draft**: what is deployed stays, and the draft stays in its history, under **History**. The assistant does not delete a table's rows, connections, data sources, roles or bindings.
A binding always waits on a card, in Auto too: Auto never binds by itself, because it points the workspace at a database or a service and takes a password. The assistant sets up a data source or a connection in the workspace you have open, with `data_source:write` or `connection:write`. See [What a binding card says](#what-a-binding-card-says).

A draft of a script or a code model waits on a card, in Auto too. When you press **Do it**, a worker runs the code to read what it declares: a script's input and output, or a code model's output. So the code runs before anyone deploys it, and the card says so.

Never in either mode: deploy, change permissions or settings, or reach a secret. A draft open in an editor, yours in another tab or someone else's, waits on a card for **Apply** in Auto too. A tenant admin sets whether Auto is allowed, and which flows, scripts, models and pipelines run without asking, on the [AI assistant](../../administer/reference/screens/assistant) screen. If it is not allowed, there is no switch, and turning it on in a chat that was in Auto is refused with "A tenant admin turned Auto off for this tenant, so every change waits on a card for you."

### What Auto did

Each thing Auto did by itself is a quiet line under the reply, with no buttons that wait.

| Part | What it shows |
| --- | --- |
| The words | What was done, in the past tense: "Saved a draft of the flow `inventory/large-orders` (new)." A mark says its state, for a screen reader: "Doing it", "Done by itself", "Undone" or "Did not work". |
| The result | As on a [done card](#what-a-done-card-links-to): "Saved as a draft. Nothing is deployed.", a run's state, with **Open the draft** or "Open the run". |
| **Undo** | For a draft it saved. Puts the draft back as it was before, or sets it aside when there was none. Not shown while a reply is being written, or to someone who cannot send. |
| After **Undo** | "You undid this · <time>. The flow is back as it was." ("script" or "table"). |
| It did not work | "It did not work: " and the words of the refusal, in red. |

| Undo is refused when | The line says |
| --- | --- |
| Someone saved the draft since | "Someone saved this flow after the assistant did, and Undo would lose that work. Open the flow to change it." |
| The draft is open in an editor | "This flow is open in an editor, so Undo here would save behind it. Open it and use the editor's Undo, or close it there and press Undo again." |
| The model was code before the assistant changed it | "Undo does not restore code here, because a worker runs code as soon as it is saved. Open the model and use History to restore the earlier version." |

You can turn **Auto** off while a reply is being written. The change that has begun is finished, and each change after it waits on a card. When a tenant admin takes a flow, script, model or pipeline off the list during a reply, the assistant asks before it runs that one.

What Auto did is recorded in the audit log as you, with `mode: "auto"` beside `via: "assistant"`.

### The question card

When the assistant is not sure what you meant it asks, in either mode, in the section "A question from the assistant". The reply waits until you answer, also after a reload.

| Part | What it shows |
| --- | --- |
| The question | Said first. |
| The line under it | "The assistant waits for your answer before it goes on.", or "Waits for your answer once the reply ends." while the reply is being written, or "Sending your answer…". |
| One button for each answer | When the assistant offered answers. Pressing one answers. |
| **Your answer** | A box, with the placeholder "Or write your own answer", or "Your answer" when no answers were offered. At most 2000 characters. |
| **Answer** | Sends what is in the box. Disabled while it is empty. |
| **Don't answer** | Leaves the question unanswered. |

| Record | When |
| --- | --- |
| "You answered: <answer> · <time>" | You answered. |
| "You did not answer" | **Don't answer** was pressed. |
| "Not answered: you wrote again" | You sent another message instead. |
| "Not answered in time" | It waited 30 minutes. |

### What a binding card says

The assistant sets up a data source, an outside PostgreSQL, MySQL or SQL Server database, or a connection with its tool `set_up_binding`. It is given the kind, the path, the settings (for a data source: host, port, database, user, schema and ssl; for a connection: its connector's settings, such as the base URL of an http connection or the host of an smtp one), the connector of a new connection (http, which is the default, smtp, oauth2, or the path of a connector) and a description. It is never given a password.

| Part | What it shows |
| --- | --- |
| The sentence | What will happen, such as "Save a draft of the data source `erp`, and bind it in `dev` to db.example:5432/erp as `reader`.", "Change the binding of the data source `erp` …" or "Bind the connection …". |
| The draft | When nothing declares the data source or connection, the workspace is a dev workspace and you have `resource:write`, **Do it** also saves a draft of it. Nothing is deployed. |
| A production workspace | It only binds. The card says "Nothing here declares it yet: nothing uses it until a deploy or a promotion does." |
| The password | "Type the password on this card: it goes from your browser to this instance, sealed, and never to the assistant." When a stored password still points the same way: "Leave the password empty to keep the stored one." When the address changed: "The stored password was given for the old address, so it is dropped unless you type it again." |
| The end | "Then it is checked." for a data source, "Then a worker tests it." for a connection, or "Then a person authorizes it on its page." for an oauth2 connection. |

The card has a field for the secret, named as on the Connections screen:

| Field | For |
| --- | --- |
| **Password** | A data source: "The database user's password. Leave it empty for a user who signs in without one." Also an smtp connection. |
| **Token or key** | An http connection. |
| **Client secret** | An oauth2 connection. |
| **Secret** | A connection of a connector a bundle brought. |

The hint ends "It goes to this instance, sealed, and never to the assistant." A secret that is stored shows "Stored", with **Replace**. :kbd[Enter] in the field presses nothing. What you type goes with **Do it**, from your browser to the instance only. It is sealed into the binding, and the card forgets it.

After **Do it**, a data source is checked at once, with the same check as the Data sources screen's. A connection is tested by a worker, which the card waits up to 20 seconds for; if it takes longer, the card says "the Test goes on, and its page shows what it finds". An oauth2 connection is not tested: a person authorizes it on its page first. The assistant is told only that it was bound, whether a draft was saved, whether a password was typed, kept or none, and what the check found, "passed" or "failed:" and its words, with any secret cut out.

The assistant is not given a place for a password. A setting with a secret-like name, such as `password`, `token` or `apiKey`, is refused: "Leave `apiKey` out of the config: a password, token or key is never given to you. The person types it on the card." A host goes through the egress guard, as from the console. The assistant's instructions say: "Never ask for a password, token or key in the chat: set_up_binding puts a field for it on the card."

The audit log records it as you, with `via: "assistant"`: `data_source.bound` or `data_source.rebound` (the host, the database, the user and whether the password changed), then `data_source.checked`; `connection.bound` or `connection.rebound` (the base URL or host, and whether the credential changed), then `connection.tested`. Never the password.

### The message box notices a secret

When what you are about to send looks like a password or key, it is not sent. It looks for `password=…`, a connection string with a password such as `postgres://user:pass@host`, keys such as `sk-…`, `ghp_…`, `AKIA…` and `xoxb-…`, a JWT, a private key block and `Bearer …`. A warning shows above the box:

> This looks like a password or key. What you send goes to the AI provider and stays in this chat. To set up a data source or connection, ask the assistant: it puts a field for the password on its card.

| Button | What it does |
| --- | --- |
| **Remove it** | Replaces each such text in the message with `[removed]`. The message is not sent. |
| **Send anyway** | Sends the message as it is. |

Editing the text clears the warning.

## Tool lines

Each tool the assistant used is one quiet line under the reply, in plain words, with a mark for its state (**Running**, **Done** or **Failed**, read by a screen reader). A name or table is shown as code.

| Line | Tool |
| --- | --- |
| "Searched the docs for 'approval'" | A search of the documentation. |
| "Read the help page <path>" | A documentation page. |
| "Looked at the screen you are on" | Where you are. |
| "Listed the workspace's flows" or "Listed what the workspace holds" | A list of what a workspace holds. |
| "Read `inventory/reorder`" | One thing a workspace holds. |
| "Read what `inventory/reorder` takes" | What a script or flow does, the inputs it takes, and whether you may run or start, draft or delete it. |
| "Checked whether you may draft `inventory/reorder`" | Whether you may read, run, start, draft or delete one path, and why not. Nothing is tried. |
| "Run `inventory/quote`" or "Start `inventory/reorder`", marked **Failed** | A run or a start the instance refused before any card: a path that is not there or not yours to run, or an input that does not fit what the script or flow takes. The model is told every problem, and can try again. |
| "Listed the tables", "Read the columns of `orders`" | The tables. For a table a model builds, the model, its SQL and the tables it reads, and with `model_run:read` its status and its last run; for any table, what reads it. A model's SQL only with `resource:read`. |
| "Read 10 rows of `orders`", "Counted the rows of `orders`" | The rows of a table. |
| "Listed the tables of the data source `erp`", "Read 10 rows of `invoices` in the data source `erp`" | A data source's tables and rows, read only. |
| "Listed your dashboards", or "Read your dashboard" and its title | Your own dashboards. |
| "Listed the runs of `inventory/reorder`", "Listed the flow runs", "Read run `01J…`", "Listed the approvals waiting" | Runs and approvals. |
| "Read the tenant's health", "Read the tenant's figures" | The tenant's health and figures. |
| "Used `<tool>`" | A tool these words do not know, by its name. |

Reads in a row fold into one line, "Read 6 things", with ", one did not work" in red when one failed; press it to show each line. A line that has something to show is a button: opened, it shows **Tool** (the name), **Arguments**, and **What came back**, a short summary of the answer as the instance masked it. What is under a secret-like name stays masked.

## The Chats view

**Chats** in the header replaces the conversation with your past chats. The title reads "Chats". **Back to the chat**, the arrow at the left of the header (tooltip "Back to the chat (Esc)"), and :kbd[Esc] go back to the conversation, and only that: :kbd[Esc] does not close the panel from here. Choosing a chat opens it and goes back.

| Control | What it does |
| --- | --- |
| **New chat** | Starts an empty chat and goes back to it. Not shown to someone who can read but not send. |
| **Search your chats by title** | Shown when there is a chat. Narrows the list as you type, ignoring case. The X, **Clear the search box**, empties it. |
| **Your chats**, the list | Your chats, newest first by last message, 20 at a time. Each shows its title, cut to one line with the whole on hover ("New chat" before it has one), when its last message was, and, once it has had a reply, the tokens it used in the words of the tenant's usage: "12,400 sent · 9,800 cached · 300 written", with the cached part only when the provider reported one ([what the assistant costs](../../administer/explanation/assistant/what-it-costs#cached-input)). The one that is open has a mark. Pressing one opens it. |
| **Load more** | Shown while there are more. It says "Loading…" while it reads. |
| **Rename <title>**, the pencil | Turns the title into a field named "Title of <title>". :kbd[Enter] saves, :kbd[Escape] puts the old title back. The most is 80 characters. |
| **Delete <title>**, the bin | Asks "Delete this chat? It is removed for good.", naming the chat, with **Delete chat**. If the chat was open, the panel goes to a new chat. |
| **Delete all my chats** | Asks "Delete all N of your chats? They are removed for good." with **Delete all N**. While more are not yet loaded, the question is "Delete all your chats? They are removed for good." with **Delete all my chats**. It deletes all of yours, loaded or not. |

| What you see | When |
| --- | --- |
| "Loading your chats" | While they are read. |
| "Your chats will be listed here." | You have none. |
| "No chat's title has '<words>'." and **Clear search** | The search found nothing. With more to load it adds "Only the chats loaded so far were searched." |
| "A chat needs a title: type a word or press Escape to keep its name." | A rename was saved blank. Nothing changes until you type a word or press :kbd[Escape]. |
| The failure's words under the field | A rename was refused. |
| "Your chats could not be loaded." and the reason, with **Retry** | The list could not be read. |
| The failure's words in red under **Load more** | More could not be read. |
| "Chats are kept for N days after their last message." | At the foot of the view. N is the tenant's retention for the assistant, 90 unless it was set. |
| A ring and "Writing a reply…" | The instance writes a reply in the chat now, also when no page shows it. |
| A dot and "Waiting for you" | A change in the chat waits for **Do it**, or a question waits for an answer. |
| A dot and "Reply ready" | A reply ended in the chat, and you did not see it. |

A deleted chat, and all of them, are said once to a screen reader: "Deleted <title>." and "Deleted all your chats."

Someone who holds `assistant:read` but not `assistant:write` has the panel open on this view. They can read, rename and delete their chats, and the view says "You can read, rename and delete your chats. Sending needs the assistant permission, which a tenant admin gives." Going back to the chat shows the same in place of the message box, and there is no **New chat**.

## Replies you did not see

The instance writes a reply, not the page. Closing the panel, **New chat**, a reload, a closed tab or the documentation leave the reply running. When the console opens again, it reads each reply that is still written, and the chat streams it on.

| What you see | When | It goes |
| --- | --- | --- |
| A dot on the assistant button at the top. Its name is "Ask the assistant, a reply is ready". | A reply ended in a chat that did not show. | When that chat shows. |
| A dot on the assistant button. Its name is "Ask the assistant, waiting for you". | A reply ended with a change to confirm, or a question, in a chat that did not show. | When that chat shows. |
| A dot on the **Assistant** tab | The same, while the help shows in the panel. | When that chat shows. |
| "The assistant's reply is ready." or "The assistant is waiting for you.", said once to a screen reader | A reply ends while the help shows in the panel. | |

The instance keeps the dot with the chat, so the dot is still there after a reload. Pressing the assistant button, or :kbd[⌘J], with a dot opens the chat that the dot is for. A reply that you stopped has no dot.

## How a reply ends

A reply that ends other than plainly has a line under it. The line is the words the instance sent with the end. For a reply kept without them the console says the same words itself, except that for a refusal it says "The model declined to answer this. Ask in other words, or start a new chat.", and for the limit "The reply took the most steps or time one reply may take, and was stopped. Ask it to go on, or ask for less at a time." A line in red marks a failure.

| Ends with | The line |
| --- | --- |
| You pressed **Stop** | "Stopped. What was written so far is kept, and nothing more was asked of the provider." |
| The instance stopped first | "Cut off: the instance stopped while it wrote this reply. What was written so far is kept. Ask it to go on." with **Continue**. A reload, a closed tab or a lost connection does not end a reply. |
| A change waits | "The assistant proposed a change, and nothing is done yet. Press Do it to make it (Apply, when its draft is open here), or Don't." With more than one: "The assistant proposed N changes, and nothing is done yet. Press Do it on each to make it, in order, or Don't." |
| The model's limit | "The reply reached the most the model may write at once, and was cut. Ask it to go on, or ask for less at a time." with **Continue**. |
| The model declined | "Claude declined to answer this. Ask in other words, or start a new chat." (ChatGPT or Gemini for the other providers). In red. |
| The provider is busy | The provider's words, or "The provider is busy. Try again in a minute." In red. |
| It failed | The provider's words, or "Something went wrong on the instance while the assistant answered. Try again; if it goes on, an operator can find what happened in the instance's logs." In red. |
| The monthly cap | "Stopped for this month: this tenant has used its monthly cap of tokens. The assistant starts again on <YYYY-MM-DD> (UTC), or when a tenant admin raises the cap under Governance › AI assistant." In red. |
| Too many steps or too long | "The assistant took N steps without finishing, the most one reply may take, and was stopped. Ask it to go on, or ask for less at a time. An operator sets the limit with ASSISTANT_MAX_STEPS." Or, for time: "The reply took 5 minutes, the most one reply may take, and was stopped. … An operator sets the limit with ASSISTANT_TURN_SECONDS." |
| Auto's own limit | "Auto took 25 steps on this task, the most it takes by itself, and stopped. What it did is listed above. Say how to go on, and it takes up to 25 more. An operator sets the limit with ASSISTANT_AUTO_STEPS." The number is the limit. |
| Auto did something, once the task ends | "Auto did this by itself in this task: <what>. Each is listed above, with Undo for a draft." With more than one: "Auto did these N things by itself in this task: <what>; <what>. Each is listed above, with Undo for a draft." The first five are named, then "; and N more". |
| You pressed **Stop**, the time ran out, or the instance stopped or failed, while Auto worked | The line of that end, then what Auto did, then what it did not do: "This change was not made: <what>." With more than one: "These N changes were not made: <what>; <what>." The first five are named, then "; and N more". |
| A change that Auto tried failed | "This change failed: <what>." With more than one: "These N changes failed: <what>; <what>." The first five are named, then "; and N more". A change that failed and was then made is not named. |
| A change that Auto tried failed on the instance, perhaps after it was made | "This change failed, and it is not known whether it was made: <what>. Look before you ask for it again." With more than one: "These N changes failed, and it is not known whether they were made: <what>; <what>. Look before you ask for them again." |
| You turned **Auto** off during the reply | What Auto did, then "Auto is off now, so this change waits for you. Press Do it to make it (Apply, when its draft is open here), or Don't." With more than one: "Auto is off now, so N changes wait for you. Press Do it on each to make it, in order, or Don't." |
| A question waits | "The assistant asked you a question, and waits for your answer. Select one, or write your own." With a change too: "The assistant asked you a question, and proposed a change that waits for you. Answer, and press Do it or Don't on the change." |
| The conversation was long | "Older messages of this conversation were left out: it is longer than the model takes at once. Start a new chat to keep everything in view." |

The limits are 20 steps and 300 seconds, and 25 steps for Auto on one task, unless the operator set others. See [How an instance is configured](../../self-host/reference/running/configuration).

## When a message is not taken

A message that was refused before the reply began is put back in the message box, and a red line above the box says why. The line is an alert, so a screen reader says it.

| Line | Cause |
| --- | --- |
| "You don't have the assistant. A tenant admin can give it to you." | You do not hold `assistant:write`. |
| "Stopped for this month: this tenant has used its monthly cap of tokens. The assistant starts again on <YYYY-MM-DD> (UTC), or when a tenant admin raises the cap under Governance › AI assistant." | The tenant's monthly cap of tokens is reached. The date is the 1st of next month. |
| The instance's words, one of the three under **Blocked** | The assistant is off. |
| "The assistant is not set up in this tenant yet. A tenant admin chooses a provider, a model and a key under Governance › AI assistant." | Not set up. |
| "This conversation was deleted or is not yours." | The chat is gone. |
| "The assistant is still answering in this conversation. Wait for it to end, or stop it, then send again." | One reply at a time in a chat. |
| "The assistant is still writing two replies for you in other chats, the most it writes at once. Wait for one to end, or open it and stop it." | Two replies at once for a person, also when no page shows them. |
| "Offline. Your message is kept." | The browser is offline. |
| "The instance could not be reached. Your message is kept: send it again." | No answer from the instance. |

## Blocked

When the assistant cannot be used, the message box is replaced by a line, and the buttons of a change card are gone. Past the monthly cap the buttons stay: you can still decide a change that waits.

| Line | When |
| --- | --- |
| "You don't have the assistant. A tenant admin can give it to you." | You reached it by a link and do not hold `assistant:write`. The title is "Assistant" and there is no **New chat**. |
| "The assistant is turned off for this tenant. A tenant admin can turn it on under Governance › AI assistant." | A tenant admin turned it off. |
| "An operator of this instance turned the assistant off for this tenant. Only an operator can turn it on again." | An operator turned it off for this tenant (**Tenant powers**). |
| "An operator turned the assistant off for this whole instance, with ASSISTANT_OFF. Only an operator can turn it on again." | An operator turned it off for every tenant. |
| "You can read, rename and delete your chats here. Sending needs the assistant permission, which a tenant admin gives." | You hold `assistant:read` but not `assistant:write`. |
| "The assistant isn't set up for this tenant. A tenant admin can set it up in AI assistant under Governance." | No provider, key and model yet. With `assistant_settings:write` **AI assistant** is a link. |
| The cap's line, as in the table above | The tenant used its monthly cap. |

The panel asks again whether you have it after any of these refusals.

## Keyboard

| Keys | Where | Does |
| --- | --- | --- |
| :kbd[⌘J] (:kbd[Ctrl+J]) | Anywhere in a tenant, for a person who has it | Opens the assistant, or closes the panel when it shows. |
| :kbd[F1] | Anywhere except inside the assistant | Shows the help, or closes the panel when it shows. |
| :kbd[F1] | Inside the assistant panel | Opens the help on this page, the topic `volvel-assistant`, in the **Help** tab. |
| :kbd[←] :kbd[→] | The tabs | Move between **Help** and **Assistant**. |
| :kbd[←] :kbd[→] | The panel's left edge, docked | Make the panel 16 px wider or narrower. |
| :kbd[Home] | The panel's left edge, docked | Puts the panel back to 420 px. |
| :kbd[←] :kbd[→] :kbd[↑] :kbd[↓] | **Move or resize the panel**, popped out | Move the window by 16 px. |
| :kbd[Shift] with :kbd[←] :kbd[→] :kbd[↑] :kbd[↓] | **Move or resize the panel**, popped out | Make the window 16 px narrower, wider, shorter or taller. |
| :kbd[Enter] | Message box | Sends. Not while an input method is composing text. |
| :kbd[Shift+Enter] | Message box | A new line. |
| :kbd[Esc] | In the panel | Closes it, and gives focus back. In the [Chats view](#the-chats-view) it goes back to the chat instead. |

When the panel opens, the message box has focus. When you move to the assistant tab with the panel open, focus goes to the message box too.

## Permissions

| Action | Needs |
| --- | --- |
| Open the assistant and send messages | `assistant:write`, from `assistant_user` or a role that names it. No wildcard gives it, and a service account, an end user or an app sign-in is refused. |
| Read, rename and delete your own chats, in the Chats view or through the API | `assistant:read`, which `assistant_user` holds. With `assistant:read` alone the panel opens on the Chats view and you cannot send. |
| Do something it proposes | The permission that something needs, checked again at **Do it**. The assistant is not offered a tool you can never use in the workspace. |
| Set the assistant up | `assistant_settings:write`. |

What the assistant does is recorded in the audit log as you, marked `via: "assistant"`. A run it started says so in its trigger.

### What each action needs, and what it reaches

Reading works in the workspace you are in, or in another one of the tenant you name. Every change is made in the workspace you have open. Whether it waits on a card is in [Auto](#auto).

| Action | Needs | What it reaches |
| --- | --- | --- |
| Answer from the docs and your screen | `assistant:write` | The product's documentation, and where you are. |
| Read what a workspace holds: definitions, tables and rows, runs, approvals, health and figures | The read permission the console checks for each, such as `resource:read`, `table:read` or `run:read` | What you may read, masked. Rows under the table's row rules, 10 at a time unless it asks for more, at most 50. |
| Read a data source | `data_source:read` | The tables, columns and rows of the outside database, read only, as the Data sources screen reads them, through the egress guard. It never changes their rows. |
| Run a script or start a flow | `run:write` or `flow_run:write`, on the workspace or the path | Whatever the script or flow does: mail, payments, other systems. |
| Run a model, or a model and what reads it | `model_run:write`, on the workspace | The derived tables the models write, as their write modes say. |
| Decide an approval | `approval:write` | The run that waits on it, which goes on or takes its refused path. |
| Cancel a run or a flow run | `run:write` or `flow_run:write`, on the workspace or the path | The run stops. What it already did stays done. |
| Pause or resume a trigger | `trigger:write` | The schedule, webhook, event trigger or form, which stops or starts again starting runs. |
| Save a draft of what it builds | `resource:write`, or `interface:write` or `doc:write` for apps and documentation alone. A script also needs `code:write`, and the tenant's switch for code written in the console. A development workspace only. | A draft. Nothing runs or changes until someone deploys it. |
| Make or change a dashboard of yours | `dashboard:write`, and your own sign-in | Your dashboard. Those you shared it with see a change at once. |
| Share a dashboard of yours, or stop sharing it | `dashboard:write`, and your own sign-in | Who sees it, and through it what its widgets read: each reader sees only the rows they may read. |
| Delete a dashboard of yours | `dashboard:write`, and your own sign-in | Your dashboard, for good. |
| Delete a resource, or delete a draft | `resource:write`. A development workspace only. | A draft that removes it, which someone deploys; or the draft deleted. Not a table's rows, connections, data sources, roles or bindings. |
| Set up a data source or connection | `data_source:write` or `connection:write`, and `resource:write` to save its draft | The address you name, through the egress guard, with the password you type on the card. |

It never deploys, promotes or publishes, changes permissions, roles or settings, reads or sets a secret's value, or reads the audit log or SQL results.

### What it knows of your permissions

The assistant knows what you may do before it tries, so it does not propose a change that will be refused. It knows it three ways, each read from your roles in the workspace you have open:

| What | What it says |
| --- | --- |
| A summary in its instructions | Per area, whether you may: read; draft flows, tables, models, schedules and triggers; draft scripts; draft pages and docs; queries in SQL; run scripts; start flows; run models; cancel runs; pause triggers; decide approvals; data sources; set up data sources and connections; your own dashboards; delete. Each is yes, no, or only some paths, with the paths named when there are four or fewer. A no says why: the permission you lack (`sql:read` for queries in SQL, `code:write` for scripts), a production workspace, which takes no drafts, or the tenant's switch for code written in the console. |
| The tools it is offered | A tool you can never use in the workspace is left out: **decide an approval** without `approval:write`, a draft in a production workspace, a script's draft without `code:write`. |
| One path | It can ask whether you may read, run, start, draft or delete one path, and why not, without trying. Reading what a script or flow takes says the same for it. |

When you may not do something, the assistant says so plainly, and that a tenant admin grants permissions. It is never more than you have: it is read from the roles every request is checked against, every tool checks them again when it runs, and **Do it** checks them once more. A refusal still says the instance's own words. The summary changes when your roles or the workspace change, and is sent to the provider with the instructions ([What the assistant sends](../../administer/explanation/assistant/what-the-assistant-sends)).

## Related

- [Ask the assistant](../how-to/assistant/ask-the-assistant)
- [AI assistant](../../administer/reference/screens/assistant): the settings, the cap and what is sent to the provider
- [Keyboard and accessibility](../../start/reference/accessibility)
- [What the assistant sends](../../administer/explanation/assistant/what-the-assistant-sends)
