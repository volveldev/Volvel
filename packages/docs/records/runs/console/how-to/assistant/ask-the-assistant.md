# Run log: console/how-to/assistant/ask-the-assistant.md

- Instance http://localhost:8270 (Fernhill seeded, the assistant on with the scripted provider), branch `docs/270-assistant-docs-walks-measures`, 2026-12-02. Maya Brooks (`assistant_user`) in Playwright, headless Chromium, 1440 px, light; the dev workspace's **Runs** screen. Amara Okafor in a second browser.
1. Pressed **Ask the assistant** in the header. The panel opened docked beside the page, and the address gained `?assistant=`. The chat was empty and said "Ask about this screen or the product". Focus was in **Message the assistant**.
2. :kbd[Ctrl+J] closed the panel and :kbd[Ctrl+J] again opened it. :kbd[F1] showed the **Help** tab; :kbd[Ctrl+J] showed the **Assistant** tab.
3. Typed "how do approvals work" and pressed :kbd[Enter]. The reply came with the lines "Used search_docs" and "Used read_doc_page", and the address gained `?assistant=<id>`.
4. Typed "reorder the lowest line". The box appeared: "Start `inventory/reorder` with line …, clinic northside, sku FOOD-GI, … quantity 500." with "Waits for you. Nothing is done until you press Do it." and the buttons **Do it** and **Don't**, and the line "The assistant proposed a change, and nothing is done yet. Press Do it to make it (Apply, when its draft is open here), or Don't."
5. Pressed **Don't**. The box said "You declined." The conversation read back from the API shows the action `declined`.
6. Typed "order more of the lowest line" and pressed **Do it** on the box. The panel showed "Doing it: start_inventory__reorder…". The conversation read back shows the action `done`.
7. Reloaded the page. The address kept `?assistant=<id>` and the same chat opened with its messages.
8. Pressed **New chat**. The address went back to `?assistant=` and the chat was empty. Typed "draft a flow for large orders". The box said "Save a draft of `assistant/large-orders`: 8 lines changed. Nothing changes in the running workspace until someone deploys it." with **Do it** and **Don't**; it was not pressed, so nothing was saved.
9. In a new chat typed "tell me everything" and pressed **Stop** while it was written. The text so far stayed, and the line read "Stopped. What was written so far is kept, and nothing more was asked of the provider."
10. Resized the window: at 900 px the panel was over the edge (`over`), at 390 px it was the whole screen (`full`). :kbd[Esc] closed the panel and the address lost `?assistant=`.
11. As Amara (no `assistant_user`): no **Ask the assistant** button; the address with `?assistant=` opened the panel with the title "Assistant" and the line "You don't have the assistant. A tenant admin can give it to you."
- Not run: the Apply button (needs a draft open in its editor), the palette and account-menu entries, Shift+Enter, **Continue**, **Jump to latest**, the cap, the off and not-set-up states, a provider failure, 768 px exactly, dark, a phone's on-screen keyboard. The tenant's settings were not changed.
