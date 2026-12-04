---
"@volvel/sdk": minor
---

### For tenant developers

- **A model is kept where it was last deployed from.** A model deployed from your repository (`volvel deploy`, CI, or a git sync pull that changes it) now shows **In the repository** in Build › Pipelines, on the pipeline graph, in its editor and in search, and its editor is read-only until you choose **Take it over**. Once a taken-over model's draft is deployed it shows **In the console**, and a deploy of the repository is refused until `volvel pull` brings the change back, or `--force` takes it back. A model made in the console shows **In the console**. Other resources kept as files show what they did before.
