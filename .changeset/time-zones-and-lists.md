---
"@volvel/sdk": patch
---

### For operators

- **A schedule always shows its time zone.** The field was empty for a zone stored by its current
  name, such as `Asia/Kolkata` or `Europe/Kyiv`, because the list had only the old names. The list
  now has the current names, and you can still search for the old ones. The same is true for the time
  zone of a workspace.
- **Words you type while the assistant starts a new chat stay in the box.** Before, they were lost
  from that chat, and they came back in the next new chat.
- **A list no longer mixes rows from two searches or shows a page twice.** This happened when you
  asked for more files and then searched, or when you selected **Next** two times quickly under
  **End users**.
- **A new logo shows at once.** For some minutes after you replaced a logo, a page you opened again
  sometimes showed the old one. This is true for the logo of a tenant and for the logo of the console.
