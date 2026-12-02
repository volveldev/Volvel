# Run: administer/how-to/assistant/set-up-the-assistant

Instance http://localhost:8270 (a throwaway instance, built from branch `docs/270-assistant-docs-walks-measures`), tenant `docs-setup` made for this run by the operator `admin@example.com` through `POST /tenants` with `addCreator`, which makes the operator a member of it holding `tenant_admin` (in place of an access grant); 2026-12-02. Browser: Playwright, headless, 1440 px, light, signed in as `admin@example.com`; the steps were done in the console, at `/t/<tenant id>/assistant`.

The instance has no real provider key. The run used the provider **Scripted, for tests** and the key `scripted-ok`, which the instance offers for tests only. So the real providers' consoles (step 3) and the real model lists were not run, and the number of models is the scripted provider's (2), not the "14" the page gives as an example. Not done: 768 and 390 px, dark, keyboard-only.

| Step | What was done | What was seen |
| --- | --- | --- |
| 1 | Opened the screen. | The page said "The assistant isn't set up yet. Choose a provider, paste its key and test it, then choose a model and turn it on." |
| 2 | Chose **Scripted, for tests** in **Provider**. | The note under **Key** named the scripted provider. The real three (**Anthropic (Claude)**, **OpenAI (ChatGPT)**, **Google Gemini**) were in the list. |
| 3 | Not run: needs a real provider account. | |
| 4 | Pasted `scripted-ok` into **Key**, pressed **Test key**. | "The key works. It can use 2 models." |
| 5 | Chose "Scripted, quick (Suggested)" in **Model**. | The list was "Scripted, quick (Suggested)" and "Scripted, thorough". |
| 6 | Turned on **Turned on**. | |
| 7 | Entered 5000000 in **Monthly cap (tokens)**. | Accepted. |
| 8 | Pressed **Save**. | No confirmation dialog. "The assistant's settings are saved." The key line read "Stored · set just now by admin@example.com", with **Replace** and **Remove**. The state line read "On, with the scripted provider and scripted-quick. 0 members can use it." |
| 9 | Pressed **Give it to someone**. In **Give access**, **Role** had `assistant_user` chosen. Typed `admin` in **Who** and chose admin@example.com. Pressed **Give access**. | The notice "admin@example.com holds assistant_user in the whole tenant." The state line went to "1 member can use it." After a reload it still said so, and **Ask the assistant** was in the header. |
- 2026-12-02, later: the words of the screen when an operator turned the assistant off were changed in the page and checked in the code only (`AssistantSettings.tsx`); not run.
