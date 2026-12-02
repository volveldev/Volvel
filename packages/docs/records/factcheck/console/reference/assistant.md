# Fact-check record: console/reference/assistant

Code as of branch `docs/270-assistant-docs-walks-measures`, 2026-12-02. Written by the page's writer (#270). "code" means read in the code only. Lines are the first line of the code that holds the text.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Opens from the header button, Mod+J, the palette entry (Actions) and the account menu entry, all named Ask the assistant | apps/console/src/Shell.tsx:1352, :764, :716; apps/console/src/kit/CommandPalette.tsx:585; apps/console/src/kit/shortcuts.ts:37 | writer, code, 2026-12-02 | holds |
| Drawn only for a person with the assistant; no tenant, no assistant | apps/console/src/assistant/access.ts:24, :30; apps/console/src/help/SideDock.tsx:63 | writer, code, 2026-12-02 | holds |
| ?assistant=<id> opens that chat, ?assistant= a new one; the address follows the open chat and is cleared on close | apps/console/src/assistant/address.ts:16 | writer, code, 2026-12-02 | holds |
| Two tabs Help and Assistant, tab list 'Beside the work', arrows switch, each stays mounted | apps/console/src/help/SideDock.tsx:14, :122, :127, :66 | writer, code, 2026-12-02 | holds |
| F1 and Mod+J each toggle the panel when their own tab shows, else switch to it | apps/console/src/help/store.ts:136, :142 | writer, code, 2026-12-02 | holds |
| Placements: docked 380 px from 1280 px (1680 px with an inspector docked), over the edge from 768 px, full screen under | apps/console/src/help/SideDock.tsx:12, :55, :103, :206, :236; apps/console/src/kit/layout.tsx:40 | writer, code, 2026-12-02 | holds |
| Scrim closes on click; Esc closes unless text is selected or a dialog is inside; focus goes back to the opener | apps/console/src/help/SideDock.tsx:74, :106, :215 | writer, code, 2026-12-02 | holds |
| On a phone the composer stays above the on-screen keyboard | apps/console/src/assistant/AssistantPanel.tsx:268, :319 | writer, code, 2026-12-02 | holds |
| Title: New chat, 'Assistant' without permission; New chat button stops a reply; Close the assistant | apps/console/src/assistant/AssistantPanel.tsx:406, :549, :565 | writer, code, 2026-12-02 | holds |
| Conversation is a log region, focusable; Jump to latest when not at the end | apps/console/src/assistant/AssistantPanel.tsx:575, :589 | writer, code, 2026-12-02 | holds |
| Message box label 'Message the assistant', placeholder 'Ask about this screen…', Enter sends, Shift+Enter a new line, not while composing | apps/console/src/assistant/AssistantPanel.tsx:615, :616, :620 | writer, code, 2026-12-02 | holds |
| Send disabled when empty; Stop replaces it while busy | apps/console/src/assistant/AssistantPanel.tsx:629 | writer, code, 2026-12-02 | holds |
| What is typed is kept per chat in the tab's storage | apps/console/src/assistant/AssistantPanel.tsx:32, :53 | writer, code, 2026-12-02 | holds |
| Empty-chat text 'Ask about this screen or the product' and its sentence | apps/console/src/assistant/AssistantPanel.tsx:462 | writer, code, 2026-12-02 | holds |
| Thinking…, Reconnecting…, Loading the assistant, Loading the conversation, tool lines | apps/console/src/assistant/AssistantPanel.tsx:513, :521, :413, :458, :482; apps/console/src/kit/Reconnecting.tsx:13 | writer, code, 2026-12-02 | holds |
| 'Whether you have the assistant could not be read.' with Try again; 'The conversation could not be loaded.'; 'This conversation was deleted or is not yours.' with Start a new chat | apps/console/src/assistant/AssistantPanel.tsx:425, :454, :440 | writer, code, 2026-12-02 | holds |
| Reply links: help pages open in the Help tab, outside links marked '(opens another site)', pictures never loaded | apps/console/src/assistant/Reply.tsx:22; .changeset/assistant-dock.md | writer, code, 2026-12-02 | holds |
| Change box: label, summary, status lines, Do it / Don't / Apply, refusal line in red | apps/console/src/assistant/AssistantPanel.tsx:177, :189, :199, :195 | writer, code, 2026-12-02 | holds |
| Apply replaces Do it when the draft's editor is open in this tab | apps/console/src/assistant/AssistantPanel.tsx:162, :201; docs/adr/0010-the-assistant-acts-as-the-person.md section 3 | writer, code, 2026-12-02 | holds |
| A pending change expires after 30 minutes or when a new message is sent; permission checked again at Do it; declined writes nothing and leaves no audit entry | docs/adr/0010-the-assistant-acts-as-the-person.md section 3; .changeset/assistant-loop.md | writer, code, 2026-12-02 | holds |
| Messages for a change no longer waiting | apps/control-plane/src/kernel/assistant/words.ts:96 | writer, code, 2026-12-02 | holds |
| Stop lines, in the server's words; the console's own words only when none are sent | apps/control-plane/src/kernel/assistant/words.ts:57; apps/console/src/assistant/AssistantPanel.tsx:71 | writer, code, 2026-12-02 | holds |
| Continue offered under a length stop, on the last reply, and sends 'Continue' | apps/console/src/assistant/AssistantPanel.tsx:113, :497 | writer, code, 2026-12-02 | holds |
| Red lines for error, rate_limited, refusal, cap_reached | apps/console/src/assistant/AssistantPanel.tsx:93, :110 | writer, code, 2026-12-02 | holds |
| Provider names Claude, ChatGPT, Gemini in the refusal line | apps/control-plane/src/kernel/assistant/words.ts:25 | writer, code, 2026-12-02 | holds |
| Limits 20 steps and 300 seconds, settings ASSISTANT_MAX_STEPS and ASSISTANT_TURN_SECONDS | apps/control-plane/src/kernel/assistant/words.ts:79; .changeset/assistant-loop.md | writer, code, 2026-12-02 | holds |
| A message not taken goes back into the box with a line above it (role alert) | apps/console/src/assistant/AssistantPanel.tsx:388, :610, :653 | writer, code, 2026-12-02 | holds |
| Console words: no permission, cap with the date, gone, offline, instance not reached, stopped before sent | apps/console/src/assistant/chat.ts:144, :150, :157, :165, :167, :269 | writer, code, 2026-12-02 | holds |
| Server words: off (tenant, operator, instance), not set up, busy, at most 2 replies at once | apps/control-plane/src/routes/assistant-replies.ts:101, :112, :158, :165, :40 | writer, code, 2026-12-02 | holds |
| Blocked lines and which one holds a link | apps/console/src/assistant/AssistantPanel.tsx:344 | writer, code, 2026-12-02 | holds |
| The panel asks again whether the person has it after such a refusal | apps/console/src/assistant/AssistantPanel.tsx:330 | writer, code, 2026-12-02 | holds |
| Keys Mod+J, F1, arrows on the tabs, Enter, Shift+Enter, Esc; focus in the box on open and on a tab change | apps/console/src/kit/shortcuts.ts:37; apps/console/src/help/SideDock.tsx:90, :127; apps/console/src/assistant/AssistantPanel.tsx:337 | writer, code, 2026-12-02 | holds |
| Permissions: assistant:write from assistant_user, no wildcard; assistant:read for own history; service account, end user, app sign-in refused; settings need assistant_settings:write | docs/adr/0010-the-assistant-acts-as-the-person.md section 2 | writer, code, 2026-12-02 | holds |
| The context sent with a message; never field values or rows | apps/console/src/assistant/context.ts:1; docs/adr/0010-the-assistant-acts-as-the-person.md section 5 | writer, code, 2026-12-02 | holds |
| Audit entries name the person and carry via: assistant; a run it starts says so in its trigger | docs/adr/0010-the-assistant-acts-as-the-person.md section 1; .changeset/assistant-operates.md | writer, code, 2026-12-02 | holds |
| Never deploys, promotes, publishes, changes permissions or settings, or reads a secret's value | docs/adr/0010-the-assistant-acts-as-the-person.md sections 3 and 4 | writer, code, 2026-12-02 | holds |
| Topic volvel-assistant is new, and the dock does not ask for it (the help follows the screen's topic) | grep of apps/console/src for volvel-assistant finds nothing | writer, code, 2026-12-02 | holds |
