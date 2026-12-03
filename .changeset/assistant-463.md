---
"@volvel/sdk": patch
---

### For tenant developers

- **Usage shows cached input.** Under Governance › AI assistant, **Usage this month** now says how many of the tokens sent the provider read from its prompt cache, as in "62,000 sent, 46,000 of them from the provider's cache, and 4,000 written.", with a line saying what that means: each provider bills cached tokens at a fraction of the price of other tokens sent, and they still count toward the cap. Each of the people who used the most shows theirs too, "50,000 sent · 46,000 cached · 3,000 written". A provider that reports no cached figure shows none, not 0. The docs page *What the AI assistant costs* explains cached input.
- **API:** the usage (`GET /tenants/{t}/assistant/usage`), a conversation and each of its messages give `cached` beside `input` and `output` in their tokens: a number, or `null` when the provider reported none.

### For operators

- A migration adds the cached count to each conversation, filled from its kept messages, and to the month's counter, which counts it from this release on.
