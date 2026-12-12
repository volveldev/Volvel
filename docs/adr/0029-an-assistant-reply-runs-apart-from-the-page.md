# Decision 0029: an assistant's reply runs on the instance apart from the page that asked for it

Status: **accepted**, 2026-12-12, by the owner. For 0.12.3 (#725), from the owner's decisions of 2026-12-11.
Date: 2026-12-12.
Amends: decision 0010 (the assistant), section 9, "What bounds it": a lost connection no longer ends a reply.

## Summary

Until 0.12.3 a reply lived as long as the request that asked for it. Closing the connection ended it (#359): `stopped` when the person pressed Stop first, `cut_off` otherwise. A reload, a closed tab, or going to `/docs` in the same tab therefore cut a reply short, and nothing told the person when a reply finished or waited on them.

The owner decided on 2026-12-11 (#725) that closing the chat never ends a turn, that a reply survives a reload, a closed tab or leaving the console, and that only Stop and the time limit end it early. A dot on the assistant's button says when a reply is ready or waits on the person.

1. **A turn runs apart from its connection.** The replica that takes the message, or the decision on a card, runs the turn to its end (`AssistantTurns`, `kernel/assistant/turns.ts`). The request that started it follows it on its stream, and closing that stream only stops following.
2. **Its events are kept as it goes.** Each event is numbered from 1 and kept in memory on that replica and, in batches every 200 ms, in `assistant_turn_event` (migration 0141). Only a conversation's latest turn is kept: the next one removes it. A tenant export never carries it: the reply itself is in the conversation's messages, which travel with history.
3. **A page comes back by attaching.** `GET …/conversations/:id/reply?after=<n>` sends the events after `n`, then each one as it is written, until the turn's `stop`. Each event's SSE `id` is its number, so a stream that drops reads on from where it was. On the replica that runs the turn the events come from memory. On another, from the table, looked at again every 300 ms. The conversation says `replying` and `turnFromSeq` (the last message kept before the turn), so a reloaded page draws the messages up to there, then the turn from its events.
4. **A turn is found again after a reload.** `GET /tenants/:t/assistant/replies` lists the person's conversations whose reply is being written, or ended and not seen. The console asks on opening a tenant and when the browser tab is shown again, attaches to each one still written, and puts a dot on the assistant's button for the others.
5. **What the person has not seen is kept with the conversation.** A turn that ends sets `unseen` to `ready`, or to `waiting` when a change or a question waits on the person, and to nothing when the person pressed Stop. `POST …/seen`, which the console sends when the conversation shows, clears it. The turn's `stop` is sent only after `unseen` is written, so a page that says it saw the reply is never answered by an older mark.
6. **Stop ends it wherever it runs.** `/stop` notes `stop_asked_at`, as since #359, and ends the turn at once when this replica runs it. The replica that runs it reads the note every second. The turn ends `stopped`, and every stream that follows it says so.
7. **An instance that stops ends its turns `cut_off`.** On a graceful stop (`preClose`), each turn is aborted, keeps what it wrote, and ends `cut_off`, waiting up to 10 seconds. A replica that fails writes no more beats: the replica that runs a turn writes `replying_beat` every 5 seconds, and a turn with no beat for 30 seconds is lost. The next request that reads the person's conversations ends it `cut_off`, keeping the text it streamed in the step it was writing (the text after its last `usage` event). `cut_off` now means only this: the instance lost the turn. Its words say so: "Cut off: the instance stopped while it wrote this reply."
8. **The limits hold as before.** The time limit (`ASSISTANT_TURN_SECONDS`) is the turn's own clock, not the connection's. One reply at a time in a conversation (`conversation_busy`) and two at once for a person (`too_many_streams`) are counted from turns whose beat is fresh, so a reply with no page reading it counts. The refusal says a reply is still being written in another chat. The rate limit per person is unchanged.

## Context

| Fact | Evidence |
| --- | --- |
| A closed connection aborted the loop's signal | `routes/assistant-replies.ts`, `reply.raw.once("close")`, before this change; decision 0010, 9 |
| The console's stream already lived outside the panel, so closing the panel kept reading it | `apps/console/src/assistant/chat.ts`, `run()` |
| "New chat" stopped a reply being written | `AssistantPanel.tsx`, the New chat button, before this change |
| The Assistant tab's dot lit on every streamed event | `noteAssistantActivity()` in `help/store.ts`, before this change |
| Replicas share state through Postgres (claims, `pg_notify`) | `kernel/stream.ts`, the claim in `assistant-replies.ts` |

## Options considered

- **Keep the events in memory only.** Simpler, but a page that comes back to another replica would read nothing, and a lost turn would leave no text to keep. Rejected.
- **Keep the reply's text in its message as it streams, with no event log.** A page coming back would read the message, then follow by polling. It loses the tool lines, the cards and the stop as they happened, and writes the message many times a second. Rejected.
- **`pg_notify` for each event.** Fast across replicas, but a notification is lost when nobody listens, so a page coming back still needs the kept events. The poll every 300 ms on another replica is enough for a reply read in a chat. Kept for later if replicas grow.
- **Resume a lost turn on another replica.** The loop's state between steps (a tool call in flight, a step half streamed) is not kept, and running a step twice could call a tool twice. Rejected: a lost turn ends `cut_off`, and the person presses **Continue**.

## Consequences

- A reply costs what it costs whether or not anyone reads it. The monthly cap, checked before each step, still bounds it.
- A person can have two replies running with no page open. Stop is in each chat, and the Chats view marks the chats whose reply is being written.
- The `/docs` site has no dot of its own. A reply that ends while the person reads it shows its dot when they return to the console (#725 asks before building a signal there).
- The API description of the reply's stream, `/stop` and the new routes says the above.
