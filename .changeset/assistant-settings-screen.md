---
"@volvel/sdk": minor
---

### For tenant developers

- **Set up the AI assistant on one screen.** A tenant admin opens **AI assistant**, under Governance, chooses Anthropic, OpenAI or Google Gemini, pastes the provider's key and presses **Test key**, then chooses a model from the ones that key can use (the suggested one is marked), turns it on and saves. The key is stored encrypted and never shown again. A monthly cap in tokens is optional: past it, the assistant says so and stops until the 1st. The same screen shows what the assistant used this month and who used the most, and how many members can use it.
- **Using the assistant is given separately.** No one has it until they are given the `assistant_user` role, a tenant admin included. **Give it to someone** on the screen opens Give access with that role already chosen.
- **The screen says what will happen first.** Turning the assistant off, removing the key and changing the provider each say who is affected before saving. A refused key, a provider that does not answer, and an assistant turned off by the instance's operator are each said in plain words.
