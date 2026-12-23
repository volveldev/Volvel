---
"@volvel/sdk": patch
---

### For operators

- **Stop ends the changes that Auto still had to make.** Before, the assistant made the other changes of the same step after **Stop**: it saved drafts and started listed flows. Now it finishes only the change that has begun. The line under the reply says what Auto did and which changes were not made. The same holds when the time limit of a reply ends it, or when the instance stops.
- **Turning Auto off works during a reply.** Before, the assistant went on without cards until the reply ended. Now it finishes the change that has begun, and each change after it waits on a card.
- **A flow taken off the list to run without asking is not started by a reply that goes on.** Before, the assistant read the list only when the reply began. Now it reads the list before each change. This holds for scripts, models and pipelines too.
- **The end of a task in Auto names the changes that failed.** Before, the last line named only the changes that were made.
- **A change that Auto made is kept as made, also when the reply then fails.** Before, an error on the instance, or an instance that was killed, could lose that. The assistant then believed that the change was not made, and could make it again. If Volvel cannot hide the secret values in the answer of a change, the result says that the change was made and that its answer is not shown.
- **When a change fails on the instance, the assistant no longer says that it was not done.** The change can fail after it was saved. The assistant is now told that this is not known, and to look before it tries again. The same holds for a change that you make with **Do it**.
