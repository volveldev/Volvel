---
"@volvel/sdk": patch
---

### For tenant developers

- **The assistant knows what it did before a step broke.** In Auto, the assistant can make several changes in one step. When a fault in Volvel stopped one of them, the assistant was told that the changes before it were not made. It then sometimes made them again, and a flow could start twice. The assistant is now told which changes were made.
- **A change no longer stays on "Being done…" when Volvel stops.** The card now says that it is not known whether the change was made, and where you can look. Volvel does not make the change again by itself.
