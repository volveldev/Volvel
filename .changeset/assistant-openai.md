---
"@volvel/sdk": minor
---

### For tenant developers

- **OpenAI can be the assistant's provider.** A tenant admin chooses `openai` in the assistant's settings with the tenant's own OpenAI key. Checking the key lists the ChatGPT models it can use, read live from OpenAI, so a new model appears without a Volvel release. `gpt-6.2-sol` (GPT-6.2 Sol) is suggested, or the newest Sol the key can use; any listed model may be chosen. Models that cannot chat, such as embeddings, speech and images, are left out.
- **OpenAI keeps nothing of a conversation.** Each request asks OpenAI not to store it (`store: false`) and carries the whole conversation from Volvel's own copy, with OpenAI's encrypted reasoning sent back as it came.
- **An OpenAI account out of credit says so.** The assistant says the provider account has run out of credit and that a tenant admin can add credit or change the key, rather than asking to try again.

### For operators

- **The assistant reaches `api.openai.com` for a tenant that chose OpenAI,** through the same egress guard as every other outbound call. It never reads `OPENAI_API_KEY` or `OPENAI_BASE_URL` from the instance's environment.
