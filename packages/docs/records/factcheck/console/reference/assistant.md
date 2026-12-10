# Fact-check record: console/reference/assistant

Code as of branch `docs/270-assistant-docs-walks-measures`, 2026-12-02. Written by the page's writer (#270). "code" means read in the code only. Lines are the first line of the code that holds the text.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Opens from the header button, Mod+J, the palette entry (Actions) and the account menu entry, all named Ask the assistant | apps/console/src/Shell.tsx:1352, :764, :716; apps/console/src/kit/CommandPalette.tsx:585; apps/console/src/kit/shortcuts.ts:37 | writer, code, 2026-12-02 | holds |
| Drawn only for a person with the assistant; no tenant, no assistant | apps/console/src/assistant/access.ts:24, :30; apps/console/src/help/SideDock.tsx:63 | writer, code, 2026-12-02 | holds |
| ?assistant=<id> opens that chat, ?assistant= a new one; the address follows the open chat and is cleared on close | apps/console/src/assistant/address.ts:16 | writer, code, 2026-12-02 | holds |
| Two tabs Help and Assistant, tab list 'Beside the work', arrows switch, each stays mounted | apps/console/src/help/SideDock.tsx:14, :122, :127, :66 | writer, code, 2026-12-02 | holds |
| F1 and Mod+J each toggle the panel when their own tab shows, else switch to it; F1 from inside the assistant panel opens Help at the topic volvel-assistant | apps/console/src/help/store.ts:136, :145; apps/console/src/Shell.tsx:760 | writer, code, 2026-12-02 | holds |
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
| The card: section "A change the assistant asks to make", the sentence, production line and edge, Where, the draft's path and diff with Show all / Show less, the line under it, Do it / Don't / Apply with no default focus | apps/console/src/assistant/ActionCard.tsx:299, :304, :248, :310, :319, :335, :346; apps/console/src/assistant/Confirmation.tsx:46 | writer, code, 2026-12-02 | holds |
| Apply replaces Do it when the draft's editor is open in this tab | apps/console/src/assistant/AssistantPanel.tsx:162, :201; docs/adr/0010-the-assistant-acts-as-the-person.md section 3 | writer, code, 2026-12-02 | holds |
| A pending change expires after 30 minutes or when a new message is sent; permission checked again at Do it; declined writes nothing and leaves no audit entry | docs/adr/0010-the-assistant-acts-as-the-person.md section 3; .changeset/assistant-loop.md | writer, code, 2026-12-02 | holds |
| Messages for a change no longer waiting | apps/control-plane/src/kernel/assistant/words.ts:96 | writer, code, 2026-12-02 | holds |
| Stop lines, in the server's words; the console says the same itself for a reply kept without them, except the refusal and the limit | apps/control-plane/src/kernel/assistant/words.ts:65; apps/console/src/assistant/AssistantPanel.tsx:76 | writer, code, 2026-12-02 | holds |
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
| The record: Done by you, You declined, Declined: you wrote again, Refused: <words>, Expired: ask again with Ask again; times | apps/console/src/assistant/ActionCard.tsx:369, :381, :407, :392 | writer, code, 2026-12-02 | holds |
| Waiting lines: "Waits for you once the reply ends.", "Being done…", the refusal in amber with Ask again when the draft changed; the refusals that leave the card waiting | apps/console/src/assistant/ActionCard.tsx:94, :325, :337, :339 | writer, code, 2026-12-02 | holds |
| The panel keeps a waiting card across a reload; the "Waiting for you" marker scrolls to and focuses the card; hidden while a reply is written or a change is done | apps/console/src/assistant/AssistantPanel.tsx:699, :713 | writer, code, 2026-12-02 | holds |
| Results: run state and "Open the run <id>" (read every 3 seconds until it ends); Approved./Rejected.; "Saved as a draft. Nothing is deployed." / "Applied in the editor. Nothing is deployed." with Open the draft | apps/console/src/assistant/ActionCard.tsx:114, :147, :166, :182, :186 | writer, code, 2026-12-02 | holds |
| Announcements for a card that arrives and for its outcome; cards present at open are not said | apps/console/src/assistant/ActionCard.tsx:422; apps/console/src/assistant/AssistantPanel.tsx:149 | writer, code, 2026-12-02 | holds |
| Tool lines: plain words per tool, "Used `<tool>`" for an unknown one, "Read N things" fold with ", one did not work", opened shows Tool, Arguments, What came back | apps/console/src/assistant/toolWords.ts:226, :276, :283; apps/console/src/assistant/Tool.tsx:72, :132, :169 | writer, code, 2026-12-02 | holds |
| Chats button (clock, "Your past chats"), Back to the chat (Esc), title "Chats", Esc goes back and does not close the panel | apps/console/src/assistant/AssistantPanel.tsx:586, :601, :619, :402 | writer, code, 2026-12-02 | holds |
| Chats view: New chat, search by title, list newest first 20 at a time, Load more, "Only the chats loaded so far were searched.", Clear search, "Your chats will be listed here.", "Your chats could not be loaded." with Retry, the saying of deletions | apps/console/src/assistant/AssistantChats.tsx:62, :188, :201, :209, :250, :303, :345 | writer, code, 2026-12-02 | holds |
| Rename (Enter saves, Escape restores, 80 characters, blank refused in words); Delete with "Delete this chat? It is removed for good." and Delete chat; Delete all, with and without the count | apps/console/src/assistant/AssistantChats.tsx:19, :114, :135, :232 | writer, code, 2026-12-02 | holds |
| "Chats are kept for N days after their last message."; retention from the tenant | apps/console/src/assistant/AssistantChats.tsx:31; apps/control-plane/src/routes/assistant-conversations.ts:287 | writer, code, 2026-12-02 | holds |
| assistant:read alone: the panel opens on Chats, can read, rename and delete, not send; the two read-only lines | apps/console/src/assistant/AssistantPanel.tsx:280, :309, :316; apps/console/src/assistant/AssistantChats.tsx:36, :332; apps/control-plane/src/routes/assistant.ts:208 | writer, code, 2026-12-02 | holds |
| Cap words, one sentence before and during a reply; the console shows the server's | apps/control-plane/src/kernel/assistant/words.ts:53, :85; apps/control-plane/src/routes/assistant-replies.ts:384; apps/console/src/assistant/chat.ts:178 | writer, code, 2026-12-02 | holds |
| The three off lines (tenant, operator for this tenant, ASSISTANT_OFF) | apps/console/src/assistant/AssistantPanel.tsx:322; apps/control-plane/src/routes/assistant-replies.ts:105 | writer, code, 2026-12-02 | holds |
| Inconsistency noted: the dock's fallback for a refusal says "The model declined", and for the limit omits the numbers and the setting, while the server's words name the provider and the limit | apps/console/src/assistant/AssistantPanel.tsx:88, :95; apps/control-plane/src/kernel/assistant/words.ts:75 | writer, code, 2026-12-02 | holds; the page says so |
| The Auto switch and its two lines (on, off) | apps/console/src/assistant/Auto.tsx:24, :39, :40 | writer, code, 2026-12-02 | holds |
| The switch is shown while a tenant admin allows Auto; a chat in Auto keeps it, a new chat starts in Ask first | apps/console/src/assistant/AssistantPanel.tsx:283, :351, :352, :852 | writer, code, 2026-12-02 | holds |
| The effects table: reads run in both modes; a draft runs in Auto and asks in Ask first; a run asks unless listed in Auto; an approval and a removal always ask; a question pauses | apps/control-plane/src/kernel/assistant/tools.ts:61, :90; docs/adr/0010-the-assistant-acts-as-the-person.md section 3 (line 43) | writer, code, 2026-12-02 | holds |
| A draft open in an editor waits for Apply in Auto too | apps/control-plane/src/kernel/assistant/loop.ts:9, :479; apps/control-plane/src/routes/assistant-replies.ts:591 | writer, code, 2026-12-02 | holds |
| The past-tense lines, "Saved a draft of the flow ... (new)." | apps/console/src/assistant/Auto.tsx:58, :106; apps/control-plane/src/kernel/assistant/words.ts:141 | writer, code, 2026-12-02 | holds |
| Undo, and the line after it: "You undid this · <time>. The flow is back as it was." | apps/console/src/assistant/Auto.tsx:112, :132; apps/control-plane/src/routes/assistant-replies.ts:714 | writer, code, 2026-12-02 | holds |
| Undo refused when saved again since, or open in an editor (the two lines) | apps/control-plane/src/routes/assistant-replies.ts:754, :768 | writer, code, 2026-12-02 | holds |
| The sum-up: "Auto did these N things by itself in this task: ... Each is listed above, with Undo for a draft." | apps/control-plane/src/kernel/assistant/words.ts:149; apps/control-plane/src/kernel/assistant/loop.ts:278 | writer, code, 2026-12-02 | holds |
| Auto stops after 25 steps on one task, with its words and ASSISTANT_AUTO_STEPS | apps/control-plane/src/kernel/assistant/loop.ts:70, :337; apps/control-plane/src/kernel/assistant/words.ts:101; apps/control-plane/src/config.ts:379 | writer, code, 2026-12-02 | holds |
| The question card: label, one button per answer, Your answer, Answer, Don't answer, and the four records | apps/console/src/assistant/Auto.tsx:213, :233, :247, :265, :269, :278, :291 | writer, code, 2026-12-02 | holds |
| Turning Auto on in a chat is refused when a tenant admin turned it off: "A tenant admin turned Auto off for this tenant, so every change waits on a card for you." | apps/control-plane/src/routes/assistant-conversations.ts:251 | writer, code, 2026-12-02 | holds |
| The empty-chat line in Auto | apps/console/src/assistant/AssistantPanel.tsx:507 | writer, code, 2026-12-02 | holds |
| The question card's waiting lines and the stop lines for a question | apps/console/src/assistant/Auto.tsx:221; apps/control-plane/src/kernel/assistant/words.ts:81 | writer, code, 2026-12-02 | holds |
| Auto is recorded as mode auto beside via assistant | apps/control-plane/src/kernel/assistant/tools.ts:44; apps/control-plane/src/kernel/assistant/loop.ts:238 | writer, code, 2026-12-02 | holds |


## #602 (writer, 2026-12-08, commit `e9f99200`)

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `set_up_binding` sets up a PostgreSQL, MySQL or SQL Server source | `apps/control-plane/src/kernel/assistant/binding-tools.ts:217`; `e2e/assistant.spec.ts` "#601: VetSupply's MySQL is set up on a card…", passed on the walk instance | writer, run | holds |

## Edits for #686

Lines are current at commit `7be4f4d5` plus the working tree of the #686 docs pass, 2026-12-10. Paths are under `apps/console/src` unless they start `packages/` or `apps/`. Checked against the code by the writer, and against the walk instance (Fernhill's sandbox, http://localhost:8686, 1440 px, light) where the claim says walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| In Auto, a model's run goes without a card when a tenant admin listed the model or a pipeline it is in (or a pipeline inside the listed one) | `screens/AssistantSettings.tsx:86,786,860-862` | writer (#686), 2026-12-10 | holds |
| A tenant admin lists flows, scripts, models and pipelines | `screens/AssistantSettings.tsx:86,108` | writer (#686), 2026-12-10 | holds |
