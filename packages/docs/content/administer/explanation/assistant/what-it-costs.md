---
title: What the AI assistant costs
description: "The tenant pays its own provider for the assistant's tokens: how tokens are counted per message, conversation and month, what cached input is, where to see usage, what makes a conversation cost more, what the Thinking setting does, and what the monthly cap does."
subjects: [access]
---

The assistant is paid for by the tenant, to the provider the tenant admin chose, with the tenant's own API key. The instance has no key of its own to spend. This page says how use is counted, where you see it, and how the monthly cap stops it.

## How use is counted

A provider counts in **tokens**: pieces of text, in and out. After each call to the provider, Volvel keeps what the provider reported: the tokens **sent** to it, how many of those it read from its cache (**cached**), and the tokens it **wrote**. They are kept per message, and added up per conversation and per month. Volvel does not estimate them.

### Cached input

Each step of a conversation sends the instructions, the tools and the conversation so far again. A provider keeps what it was sent recently in a prompt cache, and when a step starts with the same text, it reads that part from the cache instead of reading it anew. Those are the **cached** tokens. They are part of the tokens sent, not added to them.

Each provider bills cached tokens at a fraction of the price of other tokens sent; its price list says how much. So two months with the same tokens sent can cost quite different amounts: the more of them cached, the less they cost. On the Fernhill example in 0.9.1, steps after the first read most of their input from Anthropic's cache.

Cached tokens still count toward the monthly cap in full, as tokens sent.

Anthropic, OpenAI and Gemini each report a cached figure with every call, 0 when nothing was read from the cache. A provider that reports none shows none, not 0. Cached tokens are counted per month from 0.9.1 on; a conversation counts those of its messages kept from before.

Your provider's own bill is the one that charges you. The figures in Volvel are what the provider reported for each call.

## Where to see it

Open **Tenant**, **Governance**, **AI assistant**, and read **Usage this month**: the tokens used against the cap, how many were sent, how many of those were cached, and how many were written, how many conversations were started this month, and the five people who used the most. It is for whoever may read the assistant's settings, and it never shows what anyone said.

The same figures are in the API: `GET /tenants/{t}/assistant/usage?month=YYYY-MM`, in total and per person, for a month counted in UTC, with `cached` beside `input` and `output` (`null` when no cached figure was reported). A month is kept for 13 months. Each person reads their own conversations' tokens, cached among them, from `GET /tenants/{t}/assistant/conversations/{id}`, per conversation and per message; nobody else can.

Deleting a conversation does not lower the month's figures, so a cap cannot be dodged by deleting. A conversation is counted among the conversations started only while it is kept. Its tokens stay counted.

## What makes a conversation cost more

- **A long conversation.** Each step sends the conversation so far, with the instructions and the tools' descriptions. The longer it is, the more each message sends. Start a new chat for a new subject. A conversation too long for the model is sent with its oldest messages left out, and says so.
- **Tool results.** When the assistant reads rows, run logs or a page of the documentation, what it reads goes to the provider on that step and stays part of the conversation sent on the steps after it. Reads are kept short: 10 rows unless it asks for more, a flow run summed up by step, a flow or script as its draft or what is deployed, not both. Once the results a chat sends back pass about 40,000 tokens, the oldest are sent as a one-line note, and the assistant reads again what it needs. An operator sets that threshold with `ASSISTANT_TRIM_AT`.
- **Several steps in one reply.** A reply is not one call to the provider. The assistant calls it, runs the tools it asked for, and calls it again with the results, until it has finished. One reply makes at most `ASSISTANT_MAX_STEPS` calls (20 by default), and each call is counted.

- **Thinking.** A model that thinks writes its thinking before each answer and each step, and the provider bills it as tokens written, at the price of output. How long it thinks is the **Thinking** setting, below.

The model you choose decides the price per token, and the provider sets it.

What a step sends again, the tools, the instructions and the conversation so far, is mostly read from the provider's prompt cache, which the provider charges for at a lower price. OpenAI and Gemini cache by themselves; for Anthropic, Volvel marks what may be cached. The instructions stay the same for the whole conversation, and where the person is goes with their message, so a message sent from another page still reads the conversation so far from the cache. The tools stay the same too, whatever the workspace holds: the assistant has one tool that runs any script and one that starts any flow, each given the path, and reads what a script or flow takes only when it needs to. A tool the person can never use in the workspace is left out. A change to a flow or a table is sent as the part that changes, not the whole. Tokens read from the cache are still counted as sent, and count toward the cap; **Usage this month** says how many of them were cached, as [above](#cached-input).

On the Fernhill example, the instructions and tools every step sends for its practice owner are about 24,000 characters, about 6,000 tokens, in 0.9.1. In 0.9.0 the tools alone were about 7,200 tokens a step, and grew with each script and flow.

## How hard it thinks

**Thinking** on the settings screen sets how long the model thinks before it answers, for the whole tenant:

| Setting | What it does | What it costs |
| --- | --- | --- |
| **Light** | Thinks briefly. For questions and small changes; it may miss a step in a long task. | The fewest tokens written, and the quickest replies. |
| **Standard** | Thinks as much as most tasks need. The default. | The provider's usual. |
| **Thorough** | Thinks longest before each step. For long or tricky tasks. | Each step can write several times the tokens, and replies are slower. |

Each provider is sent its own setting:

| Provider | Light | Standard | Thorough |
| --- | --- | --- | --- |
| Anthropic (Claude) | effort `low` | effort `medium` | effort `high` |
| OpenAI (ChatGPT) | reasoning effort `low` | reasoning effort `medium` | reasoning effort `high` |
| Google Gemini 3 and later | thinking level `low` | thinking level `medium` | thinking level `high` |
| Google Gemini 2.5 | a thinking budget of 1,024 tokens | 2,048 tokens | 4,096 tokens |

A model that does not think is sent nothing and is not affected: Claude models before Claude Opus 4.6 and Claude Sonnet 4.6, OpenAI models that do not reason, and Gemini 2.0 and earlier. An OpenAI model that takes only one effort, such as `gpt-5-pro`, is sent the one it takes.

On Claude, effort also sets how much the model writes and how many tools it calls, not only how long it thinks. A change applies from the next message, in every conversation.

**Usage this month** says how many tokens were used at each setting, on a line that starts "By thinking:", so you can see what a change did. The usage API gives the same under `thinking`.

## The monthly cap

**Monthly cap (tokens)** is optional. It counts tokens sent and written together, for the whole tenant, in a month. Empty means no cap.

The cap is checked before each call to the provider. Past it, the person who sends a message reads "Stopped for this month: this tenant has used its monthly cap of tokens. The assistant starts again on <YYYY-MM-DD> (UTC), or when a tenant admin raises the cap under Governance › AI assistant.", and a reply that is already being written when the cap is reached stops with the same words. The assistant is stopped for everyone in the tenant until the 1st of the next month (UTC), or until a tenant admin raises the cap. The settings screen says "Stopped for this month." with the date it starts again.

A cap set below what was already used this month stops the assistant at once.

## Related

- [AI assistant](../../reference/screens/assistant), the screen.
- [Set up the AI assistant](../../how-to/assistant/set-up-the-assistant).
- [What the assistant sends](what-the-assistant-sends).
