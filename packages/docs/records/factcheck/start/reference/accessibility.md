# Accessibility

## Written (issue #42, 2026-11-29)

Owner's decision, 2026-11-29: aim for WCAG 2.2 AA and say so as a goal. Every claim of "What was measured" and "Known not to meet it" is from the #42 sweep (run, not read): 267 page checks with `@axe-core/playwright` and the tags wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22a and wcag22aa, no impact filter, on a Fernhill instance at 1440 light and dark and 390 light; seven rules fired, all serious (color-contrast, nested-interactive, label-content-name-mismatch, target-size, scrollable-region-focusable, frame-focusable-content, link-in-text-block); keyboard walks of five flows; scripted checks of 2.5.8, 2.4.11, 1.4.10 and 1.4.12. Filed as #123 to #129. "What is checked on every change": `e2e/visual.ts` (axe, serious and critical fail), `packages/ui`'s contrast test, and the polish gate in CONTRIBUTING (read in code).

## The assistant (#270), 2026-12-02

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Mod+J opens and closes the assistant; F1 and Mod+J move between the tabs; arrows on the tabs | apps/console/src/kit/shortcuts.ts:37; apps/console/src/help/store.ts:136, :142; apps/console/src/help/SideDock.tsx:127 | writer, code, 2026-12-02 | holds |
| The button states the shortcut and whether the panel is open (aria-keyshortcuts, aria-expanded) | apps/console/src/Shell.tsx:1358, :1359 | writer, code, 2026-12-02 | holds |
| Focus goes to the message box on open; the panel traps no focus; Esc gives focus back | apps/console/src/assistant/AssistantPanel.tsx:337; apps/console/src/help/SideDock.tsx:74, :106 | writer, code, 2026-12-02 | holds |
| The conversation is a log region named Conversation with live announcements off; each whole paragraph is said once in a polite region, the last when the reply ends | apps/console/src/assistant/AssistantPanel.tsx:248, :575, :600 | writer, code, 2026-12-02 | holds |
| The region is reached by keyboard | apps/console/src/assistant/AssistantPanel.tsx:581 | writer, code, 2026-12-02 | holds |
| A message not taken is an alert; the blocked line and Reconnecting are status messages; the person's own messages carry 'You:' for a screen reader | apps/console/src/assistant/AssistantPanel.tsx:655, :605, :231; apps/console/src/kit/Reconnecting.tsx:9 | writer, code, 2026-12-02 | holds |
| F1 from inside the assistant panel opens the help on the assistant (topic volvel-assistant) | apps/console/src/help/store.ts:145; apps/console/src/Shell.tsx:760 | writer, code, 2026-12-02 | holds |
| A card is never focused for the person; Enter in the composer never presses a button | apps/console/src/assistant/Confirmation.tsx:46; apps/console/src/assistant/ActionCard.tsx:353 | writer, code, 2026-12-02 | holds |
| A card arriving and its outcome are said once, politely; cards present at open are not said | apps/console/src/assistant/ActionCard.tsx:422; apps/console/src/assistant/AssistantPanel.tsx:149, :695 | writer, code, 2026-12-02 | holds |
| "Waiting for you" is a button that moves focus to the card | apps/console/src/assistant/AssistantPanel.tsx:699 | writer, code, 2026-12-02 | holds |
| Esc in the Chats view goes back to the chat only; a deletion is said once ("Deleted <title>.", "Deleted all your chats.") | apps/console/src/assistant/AssistantPanel.tsx:583; apps/console/src/assistant/AssistantChats.tsx:128, :158, :328 | writer, code, 2026-12-02 | holds |
