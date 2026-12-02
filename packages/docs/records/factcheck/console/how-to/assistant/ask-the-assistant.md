# Fact-check record: console/how-to/assistant/ask-the-assistant

Code as of branch `docs/270-assistant-docs-walks-measures`, 2026-12-02. Written by the page's writer (#270). "code" means read in the code only. Lines are the first line of the code that holds the text.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Who has it: assistant:write from assistant_user or a role naming it; no wildcard; a tenant admin must be given it; Give it to someone on the AI assistant screen | docs/adr/0010-the-assistant-acts-as-the-person.md section 2; packages/docs/content/administer/reference/screens/assistant.md | writer, code, 2026-12-02 | holds |
| No button or shortcut without it | apps/console/src/assistant/access.ts:24; apps/console/src/Shell.tsx:1352 | writer, code, 2026-12-02 | holds |
| The four ways to open it; cursor in Message the assistant | apps/console/src/Shell.tsx:1352, :716; apps/console/src/kit/CommandPalette.tsx:585; apps/console/src/assistant/AssistantPanel.tsx:337 | writer, code, 2026-12-02 | holds |
| Placement by width | apps/console/src/help/SideDock.tsx:103 | writer, code, 2026-12-02 | holds |
| Enter sends, Shift+Enter a new line | apps/console/src/assistant/AssistantPanel.tsx:620 | writer, code, 2026-12-02 | holds |
| F1 and Mod+J switch tabs and close when their own tab shows | apps/console/src/help/store.ts:136, :142 | writer, code, 2026-12-02 | holds |
| The screen context sent with each message; no field values or rows | apps/console/src/assistant/context.ts:1; docs/adr/0010-the-assistant-acts-as-the-person.md section 5 | writer, code, 2026-12-02 | holds |
| It answers from the docs and links pages; links open in the Help tab | apps/console/src/assistant/Reply.tsx:50; .changeset/assistant-docs-and-screen.md | writer, code, 2026-12-02 | holds |
| It reads data as the person may, masked, and a refusal names what is lacking | .changeset/assistant-reads.md | writer, code, 2026-12-02 | holds |
| It runs scripts, starts flows and decides approvals, each on a box | docs/adr/0010-the-assistant-acts-as-the-person.md section 3; .changeset/assistant-operates.md | writer, code, 2026-12-02 | holds |
| It drafts flows, scripts and tables and never deploys | docs/adr/0010-the-assistant-acts-as-the-person.md section 4; .changeset/assistant-drafts.md | writer, code, 2026-12-02 | holds |
| Box label, summary, status lines, Do it, Don't, Done., You declined., It was tried, and it failed., expiry line | apps/console/src/assistant/AssistantPanel.tsx:177, :189, :207, :221 | writer, code, 2026-12-02 | holds |
| Permission checked again at Do it; 30-minute expiry; a declined change is not proposed again | docs/adr/0010-the-assistant-acts-as-the-person.md section 3 | writer, code, 2026-12-02 | holds |
| Apply text and behavior; Do it refused when the draft is open elsewhere | apps/console/src/assistant/AssistantPanel.tsx:178, :201; .changeset/draft-presence.md | writer, code, 2026-12-02 | holds |
| Stop: Send becomes Stop; the line says Stopped | apps/console/src/assistant/AssistantPanel.tsx:629, :74; apps/control-plane/src/kernel/assistant/words.ts:83 | writer, code, 2026-12-02 | holds |
| New chat stops a reply and starts an empty chat; the old one is kept | apps/console/src/assistant/AssistantPanel.tsx:550 | writer, code, 2026-12-02 | holds |
| ?assistant=<id> opens the chat; reload and copied link; unsent words kept for the tab | apps/console/src/assistant/address.ts:16; apps/console/src/assistant/AssistantPanel.tsx:32 | writer, code, 2026-12-02 | holds |
| Only the person reads their chats; 90 days after the last message unless the tenant sets another | docs/adr/0010-the-assistant-acts-as-the-person.md section 10; .changeset/assistant-conversations.md; apps/control-plane/src/kernel/retention.ts:70 | writer, code, 2026-12-02 | holds |
| The lines of 'If it does not work' | apps/console/src/assistant/AssistantPanel.tsx:344; apps/console/src/assistant/chat.ts:144; apps/control-plane/src/routes/assistant-replies.ts:158 | writer, code, 2026-12-02 | holds |
