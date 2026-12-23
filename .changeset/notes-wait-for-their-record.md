---
"@volvel/sdk": patch
---

### For tenant developers

- **A widget with a rule about the record waits for the record.** While the record was read, and when it
  could not be read, a widget with **Only when…** was shown as if its rule held. A page could say "Not
  paid yet." about a paid invoice for a moment. Now the widget appears when the record is there and the
  rule holds. A widget that reads the record itself is drawn while it loads, as before.
