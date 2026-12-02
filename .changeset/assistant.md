---
"@volvel/sdk": minor
---

### For operators

- **Volvel has a built-in AI assistant, and each tenant brings its own key.** A tenant admin
  chooses Anthropic (Claude), OpenAI (ChatGPT) or Google Gemini, pastes the tenant's own key and
  pays that provider; the instance holds no key of its own and pays for nothing. The assistant acts
  as the person who asks, with their permissions. Every change waits for them to
  press **Do it**, unless they turn on Auto, where only what can be undone runs by itself. Nothing is sent anywhere until a tenant admin sets it up and turns it on. The
  rules are decision 0010 (`docs/adr/0010-the-assistant-acts-as-the-person.md`), and the
  documentation explains what the assistant sends to a provider, what never leaves the instance,
  and what it costs.
- **You decide whether it is allowed.** `ASSISTANT_OFF=true` turns the assistant off for every
  tenant, whatever their settings say: nothing is sent to a provider. **Tenant powers** has a
  section "The assistant", to turn it off for one tenant. A tenant admin cannot turn it on again;
  only an operator can. With `ASSISTANT_OFF` set, the section says so and its button is disabled.
  `PATCH /tenants/{t}` takes `assistantBlocked`, from an operator only.
- **The control plane calls three fixed provider hosts**, a named exception to Rule 2 of decision
  0001 (the control plane reaches out only for what an operator configured): `api.anthropic.com`,
  `api.openai.com` and `generativelanguage.googleapis.com`, each only for a tenant that chose
  that provider, with that tenant's key only, and through the same egress guard as webhooks and
  connectors. A tenant chooses which provider, not where it is. A long reply is not cut at the
  guard's 10 seconds. Nothing reads `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `OPENAI_API_KEY`,
  `OPENAI_BASE_URL` or `GOOGLE_GENERATIVE_AI_API_KEY` from the instance's environment.
- **New tables:** `tenant_assistant` (each tenant's provider, model, sealed key, switch and cap),
  `assistant_conversation` and `assistant_message` (people's conversations), `assistant_action`
  (a change waiting for **Do it**) and `assistant_usage` (tokens per person and month, kept 13
  months). The migrations run on start, as always.
- **Two settings bound one reply of the assistant:** `ASSISTANT_MAX_STEPS` (20 calls to the
  provider, from 1 to 200) and `ASSISTANT_TURN_SECONDS` (300 seconds, from 10 to 3600, not counting
  a confirmed change's own wait). Past either, the reply stops and says which setting decides it.
- **`RETENTION_ASSISTANT_DAYS` sets how long conversations with the assistant are kept** after
  their last message, unless a tenant says otherwise: 90 days by default, from 1 to 3650. Instance
  health and Tenant powers show it with the other periods.
- **Proxies in front must not buffer** the assistant's replies, as for the run event stream.
- **For tests and walks, `ASSISTANT_SCRIPTS_DIR`** names a folder of scripts that a scripted
  provider plays in place of a real one, so no key is needed. Never set it in production. The
  browser suite's instance and Fernhill's walks use `examples/fernhill/setup/assistant-scripts/`.
- **Presence needs no table and no setting.** Each replica holds who is in which draft in memory
  for a few seconds, and the replicas share it on the Postgres channel the run event stream
  already listens on. `GET`, `PUT` and `DELETE /tenants/:t/workspaces/:w/presence/*` are new, and
  the tenant stream sends a `presence` event (`{k, w, p}`, never who) to callers who may read the
  workspace's drafts.

- **Tenant admins have two new settings** under Governance › AI assistant: whether Auto may be used (allowed by default; turning it off turns Auto off in every chat), and the flows and scripts the assistant may run without asking in Auto (empty by default). Both are audited, and travel with a tenant export.
- **`ASSISTANT_AUTO_STEPS`** (default 25, from 1 to 200) sets the most provider calls Auto makes by itself on one task.
- **The instance's log says why a provider refused a request.** When a person reads "The provider could not take this request." or another provider error, the log has "The provider answered with an error" at warn, with the provider, the tenant and the conversation, the status, the provider's error type and its message. Never the key, the request or what the person wrote. A tool whose schema a provider cannot take whole is logged once a reply, with the keywords it lost.

### For tenant developers

- **An AI assistant beside your work, with your tenant's own key.** Ask it about Volvel or the
  screen you are on, have it read your data, run a script, start a flow or decide an approval, or
  draft a flow, a script or a table. It acts as you, with your permissions, and nothing changes
  until you press **Do it**, or, in Auto, only what can be undone runs by itself. It never deploys. The documentation has "Set up the AI assistant" for a
  tenant admin and "Ask the assistant" for everyone given it.

- **Set up the AI assistant on one screen.** A tenant admin opens **AI assistant**, under
  Governance, chooses Anthropic, OpenAI or Google Gemini, pastes the provider's key and presses
  **Test key**, then chooses a model from the ones that key can chat with (the suggested one
  first, and marked), turns it on and saves. Speech, image, music, realtime and embedding models
  are left out, except one already chosen, which stays listed. The key is stored encrypted and never shown again. A monthly cap in tokens
  is optional: past it, the assistant says so and stops until the 1st. The same screen shows what
  the assistant used this month and who used the most, and how many members can use it.
- **The screen says what will happen first.** Turning the assistant off, removing the key and
  changing the provider each say who is affected before saving. A refused key, a provider that does
  not answer, and an assistant turned off by the instance's operator are each said in plain words.
- **Using the assistant is a permission of its own, and nobody has it yet.** A new built-in role,
  `assistant_user`, gives `assistant:write` (chat with the assistant, which acts as you and asks
  before every change) and `assistant:read` (see your own past chats). No wildcard gives either: a
  tenant admin's `*:*` does not, and no existing role changed. A tenant admin hands it out by
  binding `assistant_user`, or a custom role that names `assistant:write`, at the tenant, to a
  member or a group; **Give it to someone** on the screen opens Give access with that role already
  chosen. A tenant admin who wants the assistant gives it to themselves the same way.
- **The assistant's settings are their own permission too.** `assistant_settings:write` chooses
  the provider, the model and the key, turns the assistant on or off and sets a monthly cap of
  tokens; `assistant_settings:read` sees them, never the key. A tenant admin holds both, and
  `viewer` and `developer` read them. The API is `GET` and `PUT /tenants/{t}/assistant/settings`,
  `POST /tenants/{t}/assistant/settings/check` to check a key and list the models it can use, and
  `GET /tenants/{t}/assistant`, which tells anyone in the tenant whether they may use the assistant
  now. A key is checked with the provider before it is saved and is never shown again; changing the
  provider asks for a new key. Every change and every check is in the audit log under
  **Assistant**, without the key.
- **A tenant export carries the assistant's settings,** with the key sealed under the tenant's key
  as the repository's token is. An imported tenant arrives with the assistant turned off.

- **Anthropic.** A tenant admin gives a Claude API key; it is checked with Anthropic, and the
  models it can use are read from Anthropic each time, so a new Claude model appears without a new
  Volvel. Claude Opus 5.5 (`claude-opus-5-5`) is suggested when the key can use it; the admin
  chooses, and the tenant pays Anthropic for what it uses. Claude thinks before it answers when the
  model can (adaptive thinking), and its thinking is kept with the conversation so later turns
  work, but it is never shown. A refused key, a busy or failing Anthropic, and an answer Claude
  declined each end the reply in plain words. Each request uses Anthropic's prompt cache: the
  tools, the instructions and the conversation so far are read back from it at each step of a
  reply, at a fraction of the price, rather than sent again in full. The usage counts what was
  read from the cache as cached, as it does for OpenAI and Gemini, which cache by themselves.
- **OpenAI.** A tenant admin chooses `openai` with the tenant's own OpenAI key. Checking the key
  lists the ChatGPT models it can use, read live from OpenAI, so a new model appears without a
  Volvel release. `gpt-6.2-sol` (GPT-6.2 Sol) is suggested, or the newest Sol the key can use; any
  listed model may be chosen. Models that cannot chat, such as embeddings, speech and images, are
  left out. OpenAI keeps nothing of a conversation: each request asks OpenAI not to store it
  (`store: false`) and carries the whole conversation from Volvel's own copy, with OpenAI's
  encrypted reasoning sent back as it came. An OpenAI account out of credit says so: the assistant
  says the provider account has run out of credit and that a tenant admin can add credit or change
  the key, rather than asking to try again.
- **Google Gemini.** A tenant admin sets the provider `gemini` with a Gemini API key from Google AI
  Studio (not Vertex AI). The key is checked by listing the models it can use, read live from
  Google, so a new model appears without a Volvel release; Gemini 4 Neon (`gemini-4-neon`) is the
  one suggested. Speech (TTS), image ("Nano Banana") and music models are left out, and a name
  Google gives more than one model is shown with the model's id. The assistant's tools go to Gemini with their input schemas whole, as JSON Schema.

- **The assistant opens beside the work, in the help's slot.** A member given the assistant (the
  `assistant_user` role, or a role that names `assistant:write`) has an **Ask the assistant**
  button beside Help in the header, ⌘J or Ctrl+J, an entry in the palette and one in the account
  menu. It opens as a second tab of the panel where Help opens: docked beside the work on a wide
  screen, over the edge on a tablet, and the whole screen on a phone. F1 and ⌘J move between the two
  tabs, and each keeps its place; F1 pressed inside the assistant opens the help about the
  assistant itself. Nobody else sees any of it, a tenant admin who was not given the role
  included.
- **The reply is written as it arrives, and Stop ends it.** What arrived stays, marked as stopped.
  A reply cut short by a reload, a closed tab or a lost connection is not marked as stopped: it
  says it was cut off when the page closed, keeps what was written, and offers Continue.
  Links that leave the instance are marked, pictures in a reply are never loaded, and HTML is shown
  as words.
- **A failure says what happened, and keeps what was typed.** The provider's refusals, a busy
  provider, the tenant's monthly allowance, an assistant that is off or not set up, a lost
  connection and being offline each have a line of their own, and a message that was not taken goes
  back into the composer.
- **A reload or a shared link opens the same conversation.** The address says `?assistant=<id>`
  while the panel is open, and what is typed but not sent is kept for the tab.
- **Past chats are under Chats in the panel's header.** They are listed newest first, can be searched by title, opened, renamed in place and deleted, one at a time or all together, each with a confirm that says it can't be undone. The list says how long chats are kept. Someone who keeps `assistant:read` without `assistant:write` can still open the panel to read, rename and delete their own chats, but not send.
- **The assistant answers questions about Volvel from Volvel's own documentation, and links to the
  page.** It searches the documentation this instance carries and reads the pages, then links to
  each one so it opens in the help panel beside your screen. A page that moved is found where it is
  now. On an instance without the documentation it says so.
- **The assistant knows which screen you are on.** With each message the console sends where you
  are: the workspace, the screen, its help topic, the flow, script, table or run you have open, and
  the step selected in the flow editor. So "this step" means the one you are looking at. It never
  sends what the page holds (no field values, no rows, nothing you typed), and it gives the
  assistant no access you do not have. A message whose screen names another tenant's workspace, or
  a string over 300 characters, is refused.

- **The assistant reads your workspace, as you may.** Ask "which orders from yesterday are still
  open?", "why did last night's import fail?" or "what is waiting for my approval?" and it reads the
  answer with new tools: `list_resources` and `read_resource` (a definition as `volvel pull` writes
  it, and its draft's beside it), `list_tables` and `describe_table`, `read_rows` and `count_rows`,
  `list_runs`, `read_run`, `list_flow_runs` and `read_flow_run`. They only read, so they run
  without a card. Each reads through the same code as the API: your permissions, the table's row
  policy and the same filter as `GET …/rows/<table>`. It may name another workspace of the tenant
  by its slug, and reads it only as you may.
- **What it reads is bounded and masked.** `read_rows` reads at most 50 rows, 20 unless asked for
  more, and says when more were left out; "how many…" is answered with `count_rows`, without
  reading rows. A file column gives the file's name, never its contents. A value under a
  secret-named key, and anything a run was given as a secret, shows as `[redacted]` in rows, run
  inputs, outputs and logs, your own runs included. No answer is larger than 100 KB.
- **A refusal says what you lack.** "You may not read rows of `orders`: that needs `data:read`."
  Someone who may not read every run is shown the runs they started. SQL, external data sources'
  tables, secrets' values and the audit log are not read by the assistant.

- **The assistant runs scripts, starts flows and decides approvals, each confirmed in the chat.**
  It is offered the same tools as an agent over MCP, worked out from one list with the same checks:
  a script you may run, a flow you may start, and approvals you may decide. Each waits on a card
  that says what will happen ("Start `inventory/reorder` with sku SKU-118, quantity 40.", "Reject
  "Order 40 × SKU-118" in `inventory/reorder`, step `approve` with the comment "Price too high"."),
  and nothing starts or is decided until you press **Do it**. A value under a secret-named key shows
  as `[redacted]` on the card, and a long one is shortened.
- **Every change the assistant wants waits on a card in the chat.** The card says what will happen first ("Start `inventory/reorder` with sku A-102, quantity 40."), then where (a production workspace is marked as production), what it is given (a row named by its ID is shown as its table shows it, such as the stock line's item, when you may read it), and for a draft the change as a diff. Nothing is written until you press **Do it**; **Don't** leaves it undone. Neither button is focused for you, Enter in the composer never presses one, and Do it pressed twice writes once. A change to a draft that is open in an editor in your tab is **Apply**, which lands in the editor as one step to undo.
- **The card stays as the record.** It reads "Done by you", "You declined", "Refused:" with the instance's words (for example when your access was removed after the card was drawn), "Expired: ask again" after 30 minutes, or "Declined: you wrote again" when you sent a new message instead of deciding. A card that waits is drawn again after a reload, and a "Waiting for you" marker beside the composer leads to it.
- **What was made is a link.** A started run shows its state while it goes and links to its page; a decided approval links to its run; a draft has **Open the draft**, to its editor, where deploying stays your own act.
- **What the assistant read is shown quietly.** Each read is one muted line in plain words ("Searched the docs for 'approval'", "Read 20 rows of `orders`"), and reads in a row fold into "Read 3 things". Opening one shows the tool, its arguments and what came back, masked as the instance returned it.
- **Runs and approvals say they came from the assistant.** A run or flow run it started has
  `via: "assistant"`, the conversation's id and the action's id in its `trigger`. An approval it
  decided has `via: "assistant"` in `GET …/approvals/decided`, and the console's approvals history
  says "Maya Brooks decided via AI assistant". The audit entry names you, as for anything else you
  do, and the Audit log says **via AI assistant** on the entry's line and "Maya Brooks via AI
  assistant" in its details, as the tenant's overview does under Recent changes. The audit API
  gives the same words as each entry's `viaLabel`.
- **Every decision says who made it and how, in one line, wherever it is shown.** A person is
  named with how they decided: "Jane decided via AI assistant", "Jane decided via MCP", "Jane
  decided from the mail", "Jane decided in a test run", "Jane decided from an app", or just "Jane
  decided" in the console or the API. A service account, such as an outside agent, is named alone
  whatever the route: "Nightly agent decided". The approvals history, a flow run's approval step,
  a retry's "Approvals kept", an app's approvals widget and a promotion request all say it the same
  way. A person is named by their name first, then their email. The history's **By** column is gone:
  the line sits under the decision, and wraps on a phone. The API gives the line as `text`
  (`decidedBy.text` in `GET …/approvals/decided` and on a promotion request, `decided` on a flow
  run's step and in a retry plan's `approvalsKept`, `decision.text` in the approvals widget's
  data), and `decidedBy.label` is now the name before the email. A flow's `decided_by` output is
  unchanged.
- **The assistant never reads a secret, your own runs included.** A run's output and error are
  masked before they reach the provider, whoever started the run. Over MCP, an agent is still shown
  its own runs as they are.

- **The assistant drafts flows, scripts and tables, and never deploys them.** Ask "make a flow
  that asks a manager to approve any order over $5,000" or "add a `notes` column to `suppliers`"
  and the assistant proposes a draft: a card says what it will save ("Save a draft of the flow
  `inventory/large-orders` (new). Nothing changes in the running workspace until someone deploys
  it.") with the change as a diff of the file `volvel pull` writes. Nothing is saved until you
  press **Do it**. It saves the same draft the editor would, with the editor's checks:
  `resource:write`, `code:write` for a script, a dev workspace only, and the draft you saw. If
  someone saved the draft after the card was made, **Do it** is refused in the editor's words
  ("Someone else saved this draft after you opened it…") and the assistant offers to propose it
  again from their version. Afterwards it lists the editor's problems and what a deploy would
  refuse, and links to the draft in its editor, at the first problem's step. A table's draft
  reaches the database only when someone deploys it from the Deploy screen.
- **The flow editor's problems and the assistant's are the same list.** The checks the flow
  editor draws moved into one shared checker, so a draft the assistant saves is described in
  exactly the words the editor uses. The editor shows the same problems as before.
- **Every editor shows who else is in the draft, the assistant included.** Beside the save state
  of the flow, script, table, query, app, dashboard, page and settings editors, a quiet line says
  "Maya Brooks is editing", "Amara Okafor is viewing", "You have this flow open in another tab",
  or "Devi Shah's assistant is reading this flow", then "…is preparing a change to this flow"
  while its change waits for Devi, then nothing once he decides it. It updates live, says nothing
  when you are alone, and is announced to screen readers only when someone comes, goes or starts
  doing something else. Only people who may read the draft see it, and only by name. Someone who
  closes the tab is gone at once; a tab that stops answering is gone within 30 seconds.
- **The assistant's change to a flow someone has open waits for Apply.** When the flow is open in
  its editor, by someone else or in another tab of yours, **Do it** is refused with who has it open
  (`draft_open`), and nothing is saved behind them. With the flow open in the tab you chat in, the
  card offers **Apply**, which lays the change on the editor as one step to undo, and the editor
  saves it.
- **The assistant never changes a draft someone has open.** The script and table editors now take the assistant's change by Apply, as the flow editor does, and Do it on a script or table that is open elsewhere waits for Apply there.
- **What an editor has open can be pinned to the palette.** In the editor of a script, a flow, a
  table, an app, a connection, a variable, an event, a schedule, a trigger or a data source, ⌘K now
  offers to pin it, as the script and flow pages already did.

- **Conversations with the assistant are kept for each person, and only they read them.**
  `GET /tenants/{t}/assistant/conversations` lists the caller's own, the latest first, a page at a
  time, each with its title, the workspace it was started in, when its last message was and the
  tokens it used. `POST` starts one, `GET …/{id}` reads it as a person does (its text, the tools the
  assistant used and what they answered, and why each reply ended, never a provider's own reasoning
  or signatures), `PATCH …/{id}` renames it, `DELETE …/{id}` deletes it, and `DELETE` on the list
  deletes all of the caller's in the tenant. Another person's conversation answers 404, a tenant
  admin's request included. Starting one needs `assistant:write`; reading, renaming and deleting
  your own need `assistant:read`. Both come with `assistant_user`. A service account's key is
  refused. A conversation with no title takes the first line of its first message. Keeping,
  renaming and deleting them is not in the audit log, as saved views are not.
- **A person's conversations go when they leave the tenant.**
- **Retention has a new period, Assistant conversations,** 90 days after a conversation's last
  message unless the tenant sets its own (`assistantDays` in `/tenants/{t}/retention`). A
  conversation goes whole, with all its messages.
- **A tenant export with history carries people's conversations;** one without history does not.
- **`GET /tenants/{t}/assistant/usage?month=YYYY-MM`** gives the tokens the assistant used in a
  month, in total and per person, to whoever may read the assistant's settings. Never what anyone
  said. It and the monthly cap read a counter kept per person and month, for 13 months, which
  deleting a conversation does not lower. A person no longer on the instance is listed with a null
  name and email.

- **The assistant answers as a stream, and every change waits for you.**
  `POST /tenants/{t}/assistant/conversations/{id}/messages` with `{ text, context }` answers as
  server-sent events, each with JSON `data`:
  - `text` `{delta}` as the reply is written;
  - `tool` `{id, name, phase, summary}` while a tool runs (`running`, `done` or `failed`), in words
    and never with its input;
  - `action` `{id, tool, summary, diff?}` for a change the assistant proposes;
  - `usage` `{input, output}` after each call to the provider;
  - `saved` `{messageId}` once the reply is kept;
  - and last `stop` `{reason, message}`. `reason` is `end`, `waiting`, `length`, `refusal`,
    `error`, `rate_limited`, `cap_reached`, `limit`, `stopped` or `cut_off`, and `message` says what happened
    and what to do.
- **Reads run at once; nothing is written until you press Do it.** A change waits as an action, and
  `POST /tenants/{t}/assistant/conversations/{id}/actions/{actionId}` with `{ decision: "do" }` or
  `{ decision: "decline" }` decides it, answering with the rest of the reply as a stream. Do it
  checks your permission again at that moment, makes the change as you, and the audit log records
  it as yours with `via: "assistant"`, the conversation and the action. Declining writes nothing. A
  change is decided once: a second press, from any tab, answers 409 `action_closed`, as does one
  that waited 30 minutes or was left when you sent a new message.
- **Refusals come before any stream opens,** as ordinary errors: `assistant_off`,
  `assistant_not_set_up`, `cap_reached`, `forbidden`, `conversation_busy` (one reply at a time per
  conversation) and `too_many_streams` (two replies at once per person).
- **Closing the connection ends the reply** and keeps what was written so far. To stop it, call
  `POST /tenants/{t}/assistant/conversations/{id}/stop` first, then close: the reply ends with
  `stop: stopped`. A connection closed without it, as when a page is reloaded or the network goes,
  ends it with `stop: cut_off`. A conversation read back has each message's `stopMessage` and the changes
  proposed in it, as `actions`.
- **API:** `GET /tenants/:t/assistant/conversations/:id` gives each action its `callId`, its `inputs` in words, its `workspace`, `wroteAgain` and `expiresAt`. The list of conversations gives `keptDays`. `GET /tenants/:t/assistant` adds `readChats: true` to `no_permission` for someone who keeps `assistant:read`. A change still waiting when a new message is sent is now `declined` with `wroteAgain: true`, not `expired`.

- **The Fernhill example turns the assistant on for walks.** On an instance with
  `ASSISTANT_SCRIPTS_DIR` set to `examples/fernhill/setup/assistant-scripts/`, `setup/setup.mjs`
  turns it on with the scripted provider, which needs no key. Maya, Rowan and Devi are given
  `assistant_user` on any instance; Amara is not, so a walk has someone who sees none of it.
  `.platform/demo.json` says whether it was turned on and who holds it.

- **Auto: the assistant works through a task by itself, and still asks before what it can't undo.** Turn on **Auto** beside the chat's composer, for that chat; every new chat starts in **Ask first**, where every change waits on a card. In Auto, reads and saving drafts run at once, and so does running a flow or script a tenant admin listed. Running anything else, deciding an approval, and removing or discarding anything still wait on a card. It never deploys, changes access or settings, or reaches a secret, in either mode. A draft open in someone's editor still waits for **Apply** there.
- **What Auto did is listed quietly in the chat**, each with its result and a link, and **Undo** on a draft it saved: the draft goes back as it was, unless someone saved it since. When the task ends, the chat sums up what changed.
- **The assistant asks when it isn't sure.** It asks a question, often with answers to choose, and waits for yours, in both modes and after a reload. You can choose, write your own, or not answer.
- **Auto stops after 25 steps on one task** and says so; say how to go on and it takes up to 25 more.
- **The audit marks what Auto did by itself** with `mode: "auto"` beside `via: "assistant"`, and a run it started carries the same in its trigger.
- **API:** a conversation has `mode` (`ask_first` or `auto`), set on create or with `PATCH`, refused with `auto_off` when a tenant admin turned Auto off. Its actions have `auto` and `undoneAt`, and `POST …/actions/:id/undo` undoes a draft Auto saved. A question is answered with `POST …/actions/:id` and `{decision: "answer", answer}`. `GET /tenants/:t/assistant` adds `auto` to `ready`.
