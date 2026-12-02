# Fact-check: administer/how-to/assistant/set-up-the-assistant

Commit: bf71dbdd plus the working tree (branch `docs/270-assistant-docs-walks-measures`), 2026-12-02. Written by the page's writer (#270).

Checked by: writer, code, 2026-12-02. The steps were run on a throwaway instance: see the run log.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Screen under Tenant, Governance, AI assistant | `apps/console/src/nav.ts:220`, `:225` | writer, code, 2026-12-02 | holds |
| Provider choices and their labels | `apps/console/src/screens/AssistantSettings.tsx:19`, `:23`, `:484` | writer, code, 2026-12-02 | holds |
| Key from the Anthropic Console, OpenAI platform, Google AI Studio (not Vertex AI) | `.changeset/assistant-gemini.md`, `packages/assistant/src/gemini.ts` | writer, code, 2026-12-02 | holds for Gemini (AI Studio, not Vertex AI); the console names for the other two are the providers' own |
| Key field, **Test key**, "The key works. It can use N models." | `apps/console/src/screens/AssistantSettings.tsx:507`, `:528`, `apps/control-plane/src/kernel/assistant.ts:151` | writer, code, 2026-12-02 | holds |
| Model list read from the provider; "(Suggested)" | `apps/console/src/screens/AssistantSettings.tsx:386`, `:536` | writer, code, 2026-12-02 | holds |
| **Turned on**; "Turning it on needs a working key and a model." | `apps/console/src/screens/AssistantSettings.tsx:189`, `:543`, `:550` | writer, code, 2026-12-02 | holds |
| **Monthly cap (tokens)**, empty for no cap, in and out together | `apps/console/src/screens/AssistantSettings.tsx:563` | writer, code, 2026-12-02 | holds |
| **Save**; "The assistant's settings are saved." | `apps/console/src/screens/AssistantSettings.tsx:281`, `:300` | writer, code, 2026-12-02 | holds |
| **Give it to someone** opens Give access with `assistant_user` chosen; needs `binding:write` | `apps/console/src/screens/AssistantSettings.tsx:109`, `:598`, `apps/console/src/screens/GiveAccess.tsx:118` | writer, code, 2026-12-02 | holds |
| A tenant admin does not have the assistant until they give it to themselves; no wildcard gives `assistant:write` | `apps/console/src/screens/AssistantSettings.tsx:591`, `packages/db/migrations/0112_assistant.sql:6`, `packages/manifest/src/permissions.ts:225` | writer, code, 2026-12-02 | holds |
| Result line "On, with <provider> and <model>. N members can use it." | `apps/console/src/screens/AssistantSettings.tsx:446` | writer, code, 2026-12-02 | holds |
| **Ask the assistant** beside Help for people given the role | `apps/console/src/Shell.tsx:1353`, `.changeset/assistant-dock.md` | writer, code, 2026-12-02 | holds |
| Operator-off words "The instance's operator has turned the assistant off…"; form can't be changed | `apps/console/src/screens/AssistantSettings.tsx:428`, `:119` | writer, code, 2026-12-02 | holds |
| Refused key: **Replace**; provider "didn't answer"; busy | `apps/console/src/screens/AssistantSettings.tsx:343`, `:304`, `:351` | writer, code, 2026-12-02 | holds |
| Permissions: `assistant_settings:write`, `binding:write` | `apps/control-plane/src/routes/assistant.ts:227`, `apps/console/src/screens/AssistantSettings.tsx:109` | writer, code, 2026-12-02 | holds |
| The off lines the screen shows when an operator turned the assistant off | apps/console/src/screens/AssistantSettings.tsx:438, :443 | writer, code, 2026-12-02 | holds |
