---
"@volvel/sdk": minor
---

### For tenant developers

- **Auto: the assistant works through a task by itself, and still asks before what it can't undo.** Turn on **Auto** beside the chat's composer, for that chat; every new chat starts in **Ask first**, where every change waits on a card. In Auto, reads and saving drafts run at once, and so does running a flow or script a tenant admin listed. Running anything else, deciding an approval, and removing or discarding anything still wait on a card. It never deploys, changes access or settings, or reaches a secret, in either mode. A draft open in someone's editor still waits for **Apply** there.
- **What Auto did is listed quietly in the chat**, each with its result and a link, and **Undo** on a draft it saved: the draft goes back as it was, unless someone saved it since. When the task ends, the chat sums up what changed.
- **The assistant asks when it isn't sure.** It asks a question, often with answers to choose, and waits for yours, in both modes and after a reload. You can choose, write your own, or not answer.
- **Auto stops after 25 steps on one task** and says so; say how to go on and it takes up to 25 more.
- **The audit marks what Auto did by itself** with `mode: "auto"` beside `via: "assistant"`, and a run it started carries the same in its trigger.
- **API:** a conversation has `mode` (`ask_first` or `auto`), set on create or with `PATCH`, refused with `auto_off` when a tenant admin turned Auto off. Its actions have `auto` and `undoneAt`, and `POST …/actions/:id/undo` undoes a draft Auto saved. A question is answered with `POST …/actions/:id` and `{decision: "answer", answer}`. `GET /tenants/:t/assistant` adds `auto` to `ready`.

### For operators

- **Tenant admins have two new settings** under Governance › AI assistant: whether Auto may be used (allowed by default; turning it off turns Auto off in every chat), and the flows and scripts the assistant may run without asking in Auto (empty by default). Both are audited, and travel with a tenant export.
- **`ASSISTANT_AUTO_STEPS`** (default 25, from 1 to 200) sets the most provider calls Auto makes by itself on one task.
