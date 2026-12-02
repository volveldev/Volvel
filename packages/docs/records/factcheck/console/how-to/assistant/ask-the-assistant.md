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
| Card section, sentence, Where and production tag, Show all, the line under it, Do it, Don't, Done by you, You declined, Expired: ask again with Ask again, Declined: you wrote again, Refused | apps/console/src/assistant/ActionCard.tsx:299, :304, :320, :342, :370, :385, :393, :413 | writer, code, 2026-12-02 | holds |
| Permission checked again at Do it; 30-minute expiry; a declined change is not proposed again | docs/adr/0010-the-assistant-acts-as-the-person.md section 3 | writer, code, 2026-12-02 | holds |
| Apply text and behavior; Do it refused when the draft is open elsewhere | apps/console/src/assistant/AssistantPanel.tsx:178, :201; .changeset/draft-presence.md | writer, code, 2026-12-02 | holds |
| Stop: Send becomes Stop; the line says "Stopped. What was written so far is kept, and nothing more was asked of the provider." | apps/console/src/assistant/AssistantPanel.tsx:629, :78; apps/control-plane/src/kernel/assistant/words.ts:91 | writer, code, 2026-12-02 | holds |
| New chat stops a reply and starts an empty chat; the old one is kept | apps/console/src/assistant/AssistantPanel.tsx:550 | writer, code, 2026-12-02 | holds |
| ?assistant=<id> opens the chat; reload and copied link; unsent words kept for the tab | apps/console/src/assistant/address.ts:16; apps/console/src/assistant/AssistantPanel.tsx:32 | writer, code, 2026-12-02 | holds |
| Only the person reads their chats; 90 days after the last message unless the tenant sets another | docs/adr/0010-the-assistant-acts-as-the-person.md section 10; .changeset/assistant-conversations.md; apps/control-plane/src/kernel/retention.ts:70 | writer, code, 2026-12-02 | holds |
| The lines of 'If it does not work', including the three off lines and the cap sentence | apps/console/src/assistant/AssistantPanel.tsx:322; apps/console/src/assistant/chat.ts:144, :178; apps/control-plane/src/routes/assistant-replies.ts:105, :384; apps/control-plane/src/kernel/assistant/words.ts:53 | writer, code, 2026-12-02 | holds |
| A waiting card is kept across a reload; "Waiting for you" goes to it; Do it pressed twice writes once; the card is not focused for you and Enter never presses it | apps/console/src/assistant/AssistantPanel.tsx:699, :713; apps/console/src/assistant/ActionCard.tsx:353, :358 | writer, code, 2026-12-02 | holds |
| What a done card links to: run state and "Open the run", Approved./Rejected., the draft lines and Open the draft | apps/console/src/assistant/ActionCard.tsx:134, :166, :182, :186 | writer, code, 2026-12-02 | holds |
| Quiet read lines in plain words, folded "Read N things", opened shows the tool, arguments and what came back | apps/console/src/assistant/toolWords.ts:226; apps/console/src/assistant/Tool.tsx:132, :183 | writer, code, 2026-12-02 | holds |
| Finding, renaming and deleting chats: the Chats button, search, Rename, Delete, Delete all, Back to the chat or Esc, the retention line, assistant:read alone | apps/console/src/assistant/AssistantPanel.tsx:601, :619; apps/console/src/assistant/AssistantChats.tsx:31, :114, :135, :303 | writer, code, 2026-12-02 | holds |
| A blank rename is refused with "A chat needs a title: type a word or press Escape to keep its name." | apps/console/src/assistant/AssistantChats.tsx:232 | writer, code, 2026-12-02 | holds |
