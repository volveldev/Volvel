# Fact-check: administer/explanation/assistant/what-the-assistant-sends

Commit: bf71dbdd plus the working tree (branch `docs/270-assistant-docs-walks-measures`), 2026-12-02. Written by the page's writer (#270).

Checked by: writer, code, 2026-12-02. Every line was read against decision 0010 sections 3 to 7 and the code named. Nothing was run for this page. The page says nothing about the mode Auto, which is not built.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Sent: the person's messages and the conversation so far | `docs/adr/0010-the-assistant-acts-as-the-person.md:82`, `apps/control-plane/src/kernel/assistant/loop.ts:207` | writer, code, 2026-12-02 | holds |
| Sent: the platform's instructions, and the tools' names, descriptions and JSON Schemas | `docs/adr/0010-the-assistant-acts-as-the-person.md:83-84` | writer, code, 2026-12-02 | holds |
| Sent: the screen (address without query, area, section, editor, workspace, help topic, object kind/ref/id/title, flow editor's step); strings at most 300 characters; no field values, rows or typed input | `apps/control-plane/src/kernel/assistant/screen.ts:11`, `:17-64`, `docs/adr/0010-the-assistant-acts-as-the-person.md:85` | writer, code, 2026-12-02 | holds (the page says "name" for the object's `ref`, as the reference page does) |
| Sent: what a tool returns: docs text, definitions, rows, run logs, as the person may read them, masked | `apps/control-plane/src/kernel/assistant/docs-tools.ts:64`, `apps/control-plane/src/kernel/assistant/read-tools.ts:329`, `:573`, `:774`, `docs/adr/0010-the-assistant-acts-as-the-person.md:86` | writer, code, 2026-12-02 | holds |
| What the provider returned earlier goes back to that provider only | `docs/adr/0010-the-assistant-acts-as-the-person.md:87`, decision 8 | writer, code, 2026-12-02 | holds |
| Never: secret value, connection credential, secret variable; the tenant's key except to its own provider; the instance's secrets and settings; other people's conversations; anything the person may not read; one provider's data to another; SQL results, external data source rows, the audit log | `docs/adr/0010-the-assistant-acts-as-the-person.md:90-96`, `apps/control-plane/src/kernel/assistant/tools.ts:126` | writer, code, 2026-12-02 | holds (no tool reads SQL, external data sources or the audit log: ADR 0010 decision 11) |
| Nothing is sent while off or not set up; Test key sends only the key to its own provider | `apps/control-plane/src/routes/assistant-replies.ts:331`, `apps/control-plane/src/routes/assistant.ts:286` | writer, code, 2026-12-02 | holds (as on the reference page) |
| Rows: at most 50 per call, 20 by default, flag when more were left out; row policy; never a table whole | `apps/control-plane/src/kernel/assistant/read-tools.ts:39`, `:40`, `:573`, `docs/adr/0010-the-assistant-acts-as-the-person.md:98` | writer, code, 2026-12-02 | holds |
| A file column gives the file's name | `apps/control-plane/src/kernel/assistant/read-tools.ts:537`, `:565` | writer, code, 2026-12-02 | holds |
| Masking always on, secret-named keys, including the person's own runs; stricter than MCP | `apps/control-plane/src/kernel/assistant/read-tools.ts:5`, `:567`, `:776`, `docs/adr/0010-the-assistant-acts-as-the-person.md:100` | writer, code, 2026-12-02 | holds |
| Acts as the person; not offered a tool whose permission they lack; reads nothing they could not | `docs/adr/0010-the-assistant-acts-as-the-person.md:28-30`, `apps/control-plane/src/kernel/assistant/tools.ts:78` | writer, code, 2026-12-02 | holds |
| Every change waits on a card until **Do it**; **Don't** declines; permission checked again at Do it | `apps/console/src/assistant/AssistantPanel.tsx:87`, `:217`, `:221`, `docs/adr/0010-the-assistant-acts-as-the-person.md:48` | writer, code, 2026-12-02 | holds |
| Text in what it reads can make it propose, not press the button | `docs/adr/0010-the-assistant-acts-as-the-person.md:54` | writer, code, 2026-12-02 | holds |
| Drafts are the editor's drafts; it never deploys | `docs/adr/0010-the-assistant-acts-as-the-person.md:60-62`, `.changeset/assistant-drafts.md` | writer, code, 2026-12-02 | holds |
| The three fixed hosts | `packages/assistant/src/anthropic.ts:31`, `packages/assistant/src/openai.ts:29`, `packages/assistant/src/gemini.ts:27` | writer, code, 2026-12-02 | holds |
| Calls go through the egress guard | `apps/control-plane/src/kernel/assistant.ts:19`, `:95`, `docs/adr/0010-the-assistant-acts-as-the-person.md:111` | writer, code, 2026-12-02 | holds |
| ASSISTANT_OFF turns it off for the instance; an operator can turn it off per tenant in Tenant powers; the tenant admin cannot undo either; nothing sent | `apps/control-plane/src/config-vars.ts:242`, `apps/console/src/TenantScreens.test.tsx:530`, `docs/adr/0010-the-assistant-acts-as-the-person.md:131` | writer, code, 2026-12-02 | holds |
| "The tenant admin chooses the provider, and so chooses who receives this." | `docs/adr/0010-the-assistant-acts-as-the-person.md:107` | writer, code, 2026-12-02 | holds (the ADR names the sentence) |
