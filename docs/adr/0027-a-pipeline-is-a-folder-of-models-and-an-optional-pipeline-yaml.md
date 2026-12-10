# Decision 0027: a pipeline is a folder of models and an optional `pipeline.yaml`

Status: **accepted**. The owner chose the file on 2026-12-09 (decision 2 of #687).
Date: 2026-12-09.
Prompted by: #668, part of 0.12.2 (#687).
Amends: the 0.10.0 default "a pipeline is a folder" (#412). Builds on decisions 0002 (a resource's path and key), 0012 (a model) and 0015 (the pipeline graph).

## Summary

A pipeline is the models in one folder, as before, and an optional file of its own: `pipeline.yaml` in that folder. The file is a resource of kind `pipeline` whose path is the folder's: `platform/vetbase/pipeline.yaml` is the pipeline `vetbase`. It holds a description and nothing else:

```yaml
schemaVersion: 1
body:
  description: Copies VetBase visits each night, then counts them per clinic and day.
```

1. **The file is optional.** A folder of models with no `pipeline.yaml` is a pipeline, with nothing said of it. Every repository from before 0.12.2 builds and deploys as it did.
2. **A file with no models is refused**, by the build and by the deploy, in one check (`checkBundleManifests`): "vetbase has a pipeline.yaml and no models. Add a model, or remove the file." A pipeline's models are the models whose folder is its path; a model in `vetbase/old/` is the pipeline `vetbase/old`'s.
3. **One validator.** The kind's schema says what the body may hold (`additionalProperties: false`), and the CLI and the deploy refuse an unknown key in the same words.
4. **It is a resource like any other.** Deploy, `volvel pull`, git sync, a rollback, a clone, a promotion and an export carry it with no code of their own. Its draft, its review and its history are a model's.
5. **Where it is kept follows where it was last deployed from**, as a model's does (#485): in the repository after `volvel deploy`, in the console after a deploy of its draft. Taking it over takes over the file alone, not the pipeline's models.
6. **It is named for what it is, not for its path.** Every other workspace kind is `<path>.<kind>.yaml`; a pipeline's file is `<path>/pipeline.yaml`, as a page of documentation is `docs/<path>.md`. `resourceFileName`, `resourceOfFile`, `fileOf` and `movedFile` say it, in `packages/manifest/src/files.ts`. A file named `vetbase.pipeline.yaml` is refused with the name it is to have. A `pipeline.yaml` at the top of a folder of resources is refused (the models there are in no pipeline), and one outside every root is nobody's: a CI system's file of that name is left alone. A pipeline's file says no `path` of its own.
7. **A rename of a pipeline moves its folder**: each model with its key, and the file. It is one request, `POST …/drafts/batch`, and one deploy. The folder's pause is kept by path, and a rename of the pipeline's resource carries it, as a rename carries every model's.

## Context

| Fact | Evidence |
| --- | --- |
| A pipeline was only a folder, with nowhere to say what it is for | `packages/manifest/src/kinds.ts`, the model kind's comment; `docs/master-spec.md`, Pipeline |
| The redesign shows a sentence under each pipeline's name on the list, its page and its lane | boards 01, 02 and 03 of the owner's mock (#687) |
| A path is unique across kinds, in files as in a workspace | `read()` in `packages/manifest/src/files.ts`; `checkBundleManifests` |
| A page of documentation is already a kind whose file is not `<path>.<kind>.yaml` | `DOC_KIND` in `packages/manifest/src/files.ts` |
| A folder's pause is a `trigger_pause` row at the folder's path, and a rename carries a resource's path state | `routes/pipelines.ts`, `models/pauses/*`; `PATH_STATE` in `kernel/rename.ts` |
| Where a model is kept is `meta.keptIn`, set by the deploy | `keptInRepository` in `kernel/execution/deploy.ts` |

## What may be added to the file later, and how

The file says what a pipeline is for. What else is the pipeline's, and not each model's, may come into it: an owner to tell, a schedule its models share, the pause the folder has today. Each is added the same way:

- as an optional key of the body, so that a file from before it is valid, and the kind's `schemaVersion` stays 1; a change that makes an old file wrong is version 2, with an upgrade, as other kinds have done;
- by a decision of the owner, recorded by amending this one, saying where the setting lived before and how it moves;
- with its console place, its CLI behaviour and the check that refuses a wrong value, in the one validator, in the same change.

Until then the file holds `description` alone. The pause stays at `…/models/pauses/<folder>` and the API keeps the word "folder" (#687, settled default 7).

## Options considered

- **The description on each model.** It says what one model is for, and it is there already. A pipeline's sentence would then be one model's, chosen by a rule nobody sees.
- **A setting kept by the console, not in a file.** The console and the repository would then be two models of one pipeline (framework principle 14), and a pull would lose it.
- **`<folder>.pipeline.yaml` beside the folder**, as every other kind is named. It would keep one naming rule, and put the pipeline's file outside the folder it describes, where a person moving the folder leaves it behind. The owner chose the file inside the folder.
- **A `definePipeline` in the SDK.** Nothing a pipeline holds needs code. It can be added under the rules above if one ever does.

## Consequences

- The console reads each pipeline's description from the graph and the status answers (`pipelines[]`, with `description`, `file`, `keptIn` and `draft`), so the list, the page and lineage need no other request.
- `GET …/resources?kind=pipeline` lists the files, and search finds them.
- The kinds reference has a page for the kind, drawn from its schema.
