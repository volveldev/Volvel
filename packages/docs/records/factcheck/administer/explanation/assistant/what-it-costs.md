# Fact-check: administer/explanation/assistant/what-it-costs

Commit: bf71dbdd plus the working tree (branch `docs/270-assistant-docs-walks-measures`), 2026-12-02. Written by the page's writer (#270).

Checked by: writer, code, 2026-12-02. Nothing was run for this page. A claim not in the code is not on the page.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The tenant pays its own provider; no instance-wide key | `docs/adr/0010-the-assistant-acts-as-the-person.md:123`, `apps/control-plane/src/config-vars.ts:261` | writer, code, 2026-12-02 | holds |
| Tokens are what the provider reported, sent and written, kept per message | `apps/control-plane/src/kernel/conversations.ts:119`, `:120`, `apps/control-plane/src/kernel/assistant/loop.ts:300` | writer, code, 2026-12-02 | holds |
| Added up per conversation and per month (a per-person-per-month counter) | `apps/control-plane/src/kernel/conversations.ts:201`, `:212`, `:221` | writer, code, 2026-12-02 | holds |
| Usage this month: tokens against the cap, sent, written, conversations started, five people | `apps/console/src/screens/AssistantSettings.tsx:91`, `:660`, `:664`, `:680` | writer, code, 2026-12-02 | holds |
| `GET /tenants/{t}/assistant/usage?month=YYYY-MM`, in total and per person, UTC, never what anyone said, kept 13 months | `apps/control-plane/src/routes/assistant-conversations.ts:489`, `:495`, `:498` | writer, code, 2026-12-02 | holds |
| For whoever may read the assistant's settings | `apps/control-plane/src/routes/assistant-conversations.ts:491` | writer, code, 2026-12-02 | holds (`assistant_settings:read`, as the reference page says) |
| Deleting a conversation does not lower the figures; conversations started counts only those kept | `apps/control-plane/src/routes/assistant-conversations.ts:495`, `:505` | writer, code, 2026-12-02 | holds |
| Each step sends the conversation so far, with instructions and tool descriptions; oldest messages left out when too long, and it says so | `apps/control-plane/src/kernel/assistant/loop.ts:52`, `:136`, `:275`, `apps/control-plane/src/kernel/assistant/words.ts:41` | writer, code, 2026-12-02 | holds |
| Tool results go on the steps after, in the conversation | `apps/control-plane/src/kernel/assistant/loop.ts:459` | writer, code, 2026-12-02 | holds |
| A reply makes several calls, up to `ASSISTANT_MAX_STEPS` (20 default), each counted | `apps/control-plane/src/config-vars.ts:266`, `apps/control-plane/src/kernel/assistant/loop.ts:270`, `:300` | writer, code, 2026-12-02 | holds |
| Monthly cap in tokens, in and out together, for the tenant, empty is none | `apps/console/src/screens/AssistantSettings.tsx:563`, `apps/control-plane/src/kernel/conversations.ts:229` | writer, code, 2026-12-02 | holds |
| Checked before each call to the provider | `apps/control-plane/src/kernel/assistant/loop.ts:273` | writer, code, 2026-12-02 | holds |
| Past it a person sending a message reads "...allowance for the month. It starts again on <date>." | `apps/console/src/assistant/chat.ts:148` | writer, code, 2026-12-02 | holds |
| A reply under way when the cap is reached stops with "...allowance for this month. A tenant admin can raise it under Governance › AI assistant." | `apps/control-plane/src/kernel/assistant/words.ts:45` | writer, code, 2026-12-02 | holds (the two sets of words differ, "for the month" and "for this month"; the page quotes each) |
| Stopped until the 1st of the next month (UTC) or until the cap is raised | `apps/console/src/assistant/chat.ts:133`, `apps/console/src/screens/AssistantSettings.tsx:673` | writer, code, 2026-12-02 | holds |
| The settings screen says "Stopped for this month." | `apps/console/src/screens/AssistantSettings.tsx:673` | writer, code, 2026-12-02 | holds |
| A cap below this month's use stops it at once | `apps/control-plane/src/routes/assistant.ts:245`, `apps/control-plane/src/routes/assistant-replies.ts:129` | writer, code, 2026-12-02 | holds |
