---
title: What the AI assistant costs
description: "The tenant pays its own provider for the assistant's tokens: how tokens are counted per message, conversation and month, where to see usage, what makes a conversation cost more, and what the monthly cap does."
subjects: [access]
---

The assistant is paid for by the tenant, to the provider the tenant admin chose, with the tenant's own API key. The instance has no key of its own to spend. This page says how use is counted, where you see it, and how the monthly cap stops it.

## How use is counted

A provider counts in **tokens**: pieces of text, in and out. After each call to the provider, Volvel keeps what the provider reported: the tokens **sent** to it and the tokens it **wrote**. They are kept per message, and added up per conversation and per month. Volvel does not estimate them.

Your provider's own bill is the one that charges you. The figures in Volvel are what the provider reported for each call.

## Where to see it

Open **Tenant**, **Governance**, **AI assistant**, and read **Usage this month**: the tokens used against the cap, how many were sent and how many were written, how many conversations were started this month, and the five people who used the most. It is for whoever may read the assistant's settings, and it never shows what anyone said.

The same figures are in the API: `GET /tenants/{t}/assistant/usage?month=YYYY-MM`, in total and per person, for a month counted in UTC. A month is kept for 13 months.

Deleting a conversation does not lower the month's figures, so a cap cannot be dodged by deleting. A conversation is counted among the conversations started only while it is kept. Its tokens stay counted.

## What makes a conversation cost more

- **A long conversation.** Each step sends the conversation so far, with the instructions and the tools' descriptions. The longer it is, the more each message sends. Start a new chat for a new subject. A conversation too long for the model is sent with its oldest messages left out, and says so.
- **Tool results.** When the assistant reads rows, run logs or a page of the documentation, what it reads goes to the provider on that step and stays part of the conversation sent on the steps after it.
- **Several steps in one reply.** A reply is not one call to the provider. The assistant calls it, runs the tools it asked for, and calls it again with the results, until it has finished. One reply makes at most `ASSISTANT_MAX_STEPS` calls (20 by default), and each call is counted.

The model you choose decides the price per token, and the provider sets it.

What a step sends again, the tools, the instructions and the conversation so far, is mostly read from the provider's prompt cache, which the provider charges for at a lower price. OpenAI and Gemini cache by themselves; for Anthropic, Volvel marks what may be cached. The instructions stay the same for the whole conversation, and where the person is goes with their message, so a message sent from another page still reads the conversation so far from the cache. Tokens read from the cache are still counted as sent, and count toward the cap.

## The monthly cap

**Monthly cap (tokens)** is optional. It counts tokens sent and written together, for the whole tenant, in a month. Empty means no cap.

The cap is checked before each call to the provider. Past it, the person who sends a message reads "Stopped for this month: this tenant has used its monthly cap of tokens. The assistant starts again on <YYYY-MM-DD> (UTC), or when a tenant admin raises the cap under Governance › AI assistant.", and a reply that is already being written when the cap is reached stops with the same words. The assistant is stopped for everyone in the tenant until the 1st of the next month (UTC), or until a tenant admin raises the cap. The settings screen says "Stopped for this month." with the date it starts again.

A cap set below what was already used this month stops the assistant at once.

## Related

- [AI assistant](../../reference/screens/assistant), the screen.
- [Set up the AI assistant](../../how-to/assistant/set-up-the-assistant).
- [What the assistant sends](what-the-assistant-sends).
