---
"@volvel/sdk": patch
---

### For operators

- **Volvel gives up on an object store that does not answer.** Before, a page, a worker or a background step could wait without end when the store took a request and stayed silent. The documentation said that a request ends after 60 seconds, but that was not true. Now Volvel gives up after 60 seconds of silence, and tries up to three times. A large file on a slow line is not cut off.
