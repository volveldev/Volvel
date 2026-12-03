---
"@volvel/sdk": patch
---

### For operators

- **A tenant admin sets how hard the assistant thinks.** **AI assistant** has a new setting,
  **Thinking**: Light, Standard or Thorough, each with what it costs. Providers bill thinking as
  tokens written, so Light spends the least and Thorough the most. Each provider is sent its own
  setting: Claude's effort, OpenAI's reasoning effort, Gemini's thinking level (a thinking budget on
  Gemini 2.5). A model that doesn't think is sent nothing. Every tenant starts on Standard, which
  sends Claude, OpenAI and Gemini 3 the `medium` setting: before, nothing was sent, and some models
  thought harder by default.
- **Usage says what was used at each setting.** **Usage this month** adds a line, "By thinking:",
  and the usage API a `thinking` field. Each assistant message keeps the setting it was written
  with.
