---
title: Set up the AI assistant
type: how-to
description: "Choose a provider, paste its API key, test it, pick a model, turn the assistant on, set a monthly cap in tokens, and give the assistant to the people who should use it."
subjects: [access]
---

## Set up the AI assistant

The assistant answers from the documentation and from the screen a person is on, reads what they may read, and proposes changes that wait for them. It uses the tenant's own API key with the provider you choose, so you set it up once for the tenant and then give it to people.

### Before you start

- You need `assistant_settings:write` to change the settings and `binding:write` to give the assistant to people. A tenant admin has both.
- The instance's operator has not turned the assistant off. If they have, the screen says "An operator of this instance turned the assistant off for this tenant." or "An operator turned the assistant off for this whole instance, with ASSISTANT_OFF." and the form cannot be changed.
- You have, or can make, an account with one of the three providers. You pay that provider for what the assistant uses. See [What the assistant costs](../../explanation/assistant/what-it-costs).
- You have read [What the assistant sends](../../explanation/assistant/what-the-assistant-sends). The provider you choose receives what that page lists.

:::steps
1. Open **Tenant**, then **Governance**, then **AI assistant**.
2. In **Provider**, choose **Anthropic (Claude)**, **OpenAI (ChatGPT)** or **Google Gemini**.
3. Get an API key from the provider's own console: the Anthropic Console, the OpenAI platform, or Google AI Studio. For Google, use a key from AI Studio, not one from Vertex AI.
4. Paste the key into **Key** and press **Test key**. A line under the key says "The key works. It can use 14 models." (the number is however many the key can use), or why it did not work.
5. In **Model**, choose one. The one marked "(Suggested)" is a good start. The list is read from the provider with your key.
6. Turn on **Turned on**.
7. Optional: in **Monthly cap (tokens)**, enter the most tokens the tenant may use in a month, sent and written together. Leave it empty for no cap.
8. Press **Save**. The notice says "The assistant's settings are saved."
9. Under **Who can use it**, press **Give it to someone**. **Give access** opens with the role `assistant_user` already chosen. In **Who**, choose the person or group, and press **Give access**.
:::

### The result

The screen says "On, with <provider> and <model>. N members can use it." Each person you gave `assistant_user` sees **Ask the assistant** beside Help in the header. Nobody else does.

::screenshot{name=console/assistant-settings alt="The AI assistant screen turned on: a green line saying it is on with its provider and model, the Provider, Key and Model fields, Turned on checked, Monthly cap empty, the usage this month, and Who can use it with Give it to someone."}

### Give it to yourself too

A tenant admin does not have the assistant until they give it to themselves. Using the assistant is its own permission, `assistant:write`, and no wildcard gives it, not even the `*:*` of a tenant admin. Repeat step 9 with your own name if you want to use it.

### If it does not work

- **Turned on** says "Turning it on needs a working key and a model." Test the key, and choose a model.
- The line under the key says the provider refused the key. Press **Replace** and paste a key that works.
- The line says the provider "didn't answer", or that it is busy. The settings are left as they were. Press **Test key** again in a minute.
- **Give it to someone** is missing. You need `binding:write`.
- A person you gave the role to does not see the assistant. The role must be given at the tenant, to them or to a group they are in. Check it under [Check what someone can do](../access/check-what-someone-can-do).

## Related

- [AI assistant](../../reference/screens/assistant), every control and state of the screen.
- [What the assistant sends](../../explanation/assistant/what-the-assistant-sends).
- [What the assistant costs](../../explanation/assistant/what-it-costs).
- [Give access](../access/give-access).
- [Ask the assistant](../../../console/how-to/assistant/ask-the-assistant), for the people you gave it to.
