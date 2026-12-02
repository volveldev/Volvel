---
"@volvel/sdk": minor
---

### For tenant developers

- **Google Gemini can be the assistant's provider.** A tenant admin sets the provider `gemini` in the assistant's settings with a Gemini API key from Google AI Studio (not Vertex AI). The key is checked by listing the models it can use, read live from Google, so a new model appears without a Volvel release; Gemini 4 Neon (`gemini-4-neon`) is the one suggested. The assistant's tools go to Gemini with their input schemas whole, as JSON Schema.

### For operators

- **The instance reaches `generativelanguage.googleapis.com`** for a tenant that chose Gemini, through the same egress guard as every other call a tenant causes. Nothing reads `GOOGLE_GENERATIVE_AI_API_KEY`: each tenant's own key is the only one used.
