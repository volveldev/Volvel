---
"@volvel/sdk": minor
---

### For tenant developers

- **Anthropic can be chosen as the assistant's provider.** A tenant admin gives a Claude API key in the assistant's settings; it is checked with Anthropic, and the models it can use are read from Anthropic each time, so a new Claude model appears without a new Volvel. Claude Opus 5.5 (`claude-opus-5-5`) is suggested when the key can use it; the admin chooses, and the tenant pays Anthropic for what it uses. Claude thinks before it answers when the model can (adaptive thinking), and its thinking is kept with the conversation so later turns work, but it is never shown. A refused key, a busy or failing Anthropic, and an answer Claude declined each end the reply in plain words.

### For operators

- **With Anthropic chosen, the instance calls `api.anthropic.com`** for the tenant, through the same egress guard as webhooks and connectors, and with the tenant's key only. An `ANTHROPIC_API_KEY` or `ANTHROPIC_BASE_URL` in the instance's environment is never read. A long reply is not cut at the guard's 10 seconds.
