---
"@volvel/sdk": minor
---

### For tenant developers

- **The assistant opens beside the work, in the help's slot.** A member given the assistant (the `assistant_user` role, or a role that names `assistant:write`) has an **Ask the assistant** button beside Help in the header, ⌘J or Ctrl+J, an entry in the palette and one in the account menu. It opens as a second tab of the panel where Help opens: docked beside the work on a wide screen, over the edge on a tablet, and the whole screen on a phone. F1 and ⌘J move between the two tabs, and each keeps its place. Nobody else sees any of it, a tenant admin who was not given the role included.
- **The reply is written as it arrives, and Stop ends it.** What arrived stays, marked as stopped. Each message sends where the person is (the screen, its help topic, what is open, the flow editor's chosen step), so the assistant can answer about it. Links that leave the instance are marked, pictures in a reply are never loaded, and HTML is shown as words.
- **A failure says what happened, and keeps what was typed.** The provider's refusals, a busy provider, the tenant's monthly allowance, an assistant that is off or not set up, a lost connection and being offline each have a line of their own, and a message that was not taken goes back into the composer.
- **A reload or a shared link opens the same conversation.** The address says `?assistant=<id>` while the panel is open, and what is typed but not sent is kept for the tab.
