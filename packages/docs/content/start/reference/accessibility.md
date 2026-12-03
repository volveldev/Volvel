---
title: Accessibility
description: "The accessibility Volvel aims for, WCAG 2.2 AA, what was measured against it, and what is known not to meet it yet."
type: reference
---

Volvel aims to meet the Web Content Accessibility Guidelines (WCAG) 2.2 at level AA, in the console, the portal, apps and this documentation. It does not meet it everywhere yet. This page says what was measured, what is known to fall short, and how to report a barrier.

## What is checked on every change

- Every screen the browser tests photograph is checked with axe, and a serious or critical problem fails the change.
- The colors of the component kit are checked for contrast against the tokens, in light and in dark.
- Each change to a screen is walked by keyboard, and at desktop, tablet and phone widths, before it is merged.

## What was measured

On 29 November 2026, against WCAG 2.2 A and AA:

- **axe, with every level of impact:** 53 console screens, 12 instance screens, the portal's sign-in, password reset and home, 11 pages of apps (inside their widget frames too), and 5 pages of this documentation. Each was checked at 1440 px in light and in dark, and at 390 px in light.
- **By keyboard:** signing in, a table, the command palette, a create dialog and an app's form. No control was out of reach, and focus was never trapped.
- **By script:** target size (2.5.8) on 15 screens; focus not hidden by a sticky header (2.4.11); reflow at 320 px (1.4.10) on 16 screens, with no page scrolling sideways; and text spacing (1.4.12) on 6 screens.

## The assistant

For a person who has been given the assistant (see [The assistant](../../console/reference/assistant)):

- **Keys.** :kbd[⌘J] (:kbd[Ctrl+J]) opens the assistant beside the work and closes it again. :kbd[F1] opens the help in the same panel, and from inside the assistant it opens the help on the assistant itself. :kbd[⌘J] and :kbd[F1] move between the **Help** and **Assistant** tabs, and so do :kbd[←] and :kbd[→] on the tabs. :kbd[Enter] sends a message, :kbd[Shift+Enter] adds a line, and :kbd[Esc] closes the panel and gives focus back to where it was. Docked, the panel's left edge is a separator, "Resize the panel", whose value is its width: :kbd[←] and :kbd[→] change it by 16 px and :kbd[Home] puts it back. Popped out, the panel is a dialog that is not modal, "Help and Assistant", which does not hold focus; its grip, **Move or resize the panel**, moves it by 16 px with the arrow keys, and resizes it with :kbd[Shift] and the arrow keys. Every button in its header has a name and a tooltip. The header button **Ask the assistant** says the shortcut to assistive technology and whether the panel is open.
- **Focus.** When the panel opens, focus is in the box **Message the assistant**. The panel does not trap focus, and nothing behind it is made unreachable.
- **How a reply is announced.** The conversation is a log region named **Conversation**. A reply is not read word by word as it arrives. Each paragraph is said once, when it is whole, and the last one when the reply ends. The region can be reached by keyboard, to scroll it.
- **Changes it asks to make.** A card, "A change the assistant asks to make", is never given focus for you, and :kbd[Enter] in the message box never presses **Do it** or **Don't**. A card that arrives is said once, politely: "The assistant asks: <what it will do> Do it or Don't." Its outcome is said once: "Done: ...", "You declined the change.", "The change was declined: you wrote again.", "The change was refused, and nothing was done." or "The change expired, and nothing was done. Ask again if you still want it." Cards already in a chat when it opens are not said. While a change waits, a button above the message box, **Waiting for you**, moves focus to the card.
- **Chats.** In the Chats view, :kbd[Esc] goes back to the chat and does not close the panel. A chat deleted, or all of them, is said once: "Deleted <title>." or "Deleted all your chats."
- **Failures and states.** A message that was not taken, and why, is an alert and is said at once. A line that says the assistant is blocked, and **Reconnecting…**, are status messages. Your own messages are read with "You:" before them.

## Known not to meet it

- **Contrast (1.4.3).** The labels of the console's left rail, on every tenant screen, in both themes. Some counts on filters, empty cells of tables, colors in the script editor, and one link inside text.
- **Text spacing (1.4.12).** The rail's labels lose letters with WCAG's text-spacing settings.
- **Keyboard and focus (2.1.1, 2.4.3).** After the email step of signing in, and after Enter in a table's column filter, focus is lost. A table's column headers sort on a click only. A few panels that scroll cannot take focus.
- **Target size (2.5.8).** The names in some lists, the row checkbox of tables, and the flow editor's resizer are smaller than 24 px.
- **Names and roles (4.1.2, 2.5.3).** In this documentation, the links of the section tree sit inside a disclosure, and the Search link's name is not its text.

Each is an issue in the milestone "Accessibility: WCAG 2.2 AA" of the `volveldev/volvel` repository, which also lists what has not been assessed yet: menus, error states, screen readers, zoom and forced colors.

## Report a barrier

Open an issue in the `volveldev/volvel` repository on GitHub, and say which screen, what you were doing, and with what browser and assistive technology. It is answered as time allows, as [Versions, support and license](../../self-host/reference/running/versions-and-support) says.
