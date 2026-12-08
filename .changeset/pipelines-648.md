---
"@volvel/sdk": patch
---

### For tenant developers

- **A run that ends just as you open it shows that it ended.** A run's page, the run drawer and
  a flow step's run could show a run as running until a reload when it ended between the page
  reading the run and reading its log: the page took the log's "done" as the run's and stopped
  asking, while still showing the state read before. This was most often seen on "Run the failed
  run again", whose new run is opened as it starts. The page now reads the run once more and
  shows how it ended.
