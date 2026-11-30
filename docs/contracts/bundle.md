# Bundle format

Formats 1 to 6. Last updated: 2026-11-30

A bundle is the unit of deploy: one workspace's manifests and its code, immutable once built. Its machine-readable form is `schemas/bundle.schema.json`. This document says what each format adds and what a reader and a writer owe each other.

## Rules

- **A bundle is written in the oldest format that can carry it.** A repository that uses nothing newer keeps deploying to an instance that has not been upgraded. A reader refuses a format it does not know.
- **An instance keeps reading every format.** A bundle stays deployable, promotable and a rollback target for as long as its core range is supported.
- **A bundle's digest is SHA-256 over its other fields**, written with sorted keys. A field that is not there is not hashed, so a bundle that says nothing new hashes as it always did.

## Formats

| Format | Adds |
| --- | --- |
| 1 | `manifests` and `code`. Every manifest is `ownership: "code"` |
| 2 | `assets`: the files of the bundle's apps, by checksum |
| 3 | Manifests with `ownership: "ui"`: the resources managed in the console. A format 3 bundle that carries one speaks for every console-managed resource of the workspace |
| 4 | On a manifest: `key`, `title`, `mcp` and `source` |
| 5 | In a `flow` manifest, an edge that leaves an approval by an outcome: `output` of `approved`, `refused` or `timed_out` |
| 6 | In a `flow` manifest, a `script` or `foreach` step's own `retries` and `timeoutSeconds` |

A file's `path` inside an app is made of parts separated by `/`. A part is letters, digits and `. _ @ ~ -`, and starts with a letter, a digit, or one `_` or `.` followed by one of those (so `_chunk.js` and `.well-known/assetlinks.json` are allowed; `.`, `..` and spaces are not). The path never starts with `_/`, which the platform keeps. A server that is not upgraded refuses a part that starts with `_` or `.`.

## The files of a widget

A `widget` manifest (a developer's widget, type `x/<name>`) lists its files in `assets` with `app` set to the widget's path, which is its type. A widget has exactly two files: `frame.html`, and one script named `view-<first eight characters of its SHA-256>.js` that the page loads, built from the widget's `entry` with React and `@volvel/widget-frame` inside it, no `import()` and nothing loaded from the network, at most 512 KB. A bundle with a widget is format 2 or later. The control plane stores each deployed version by type and version, keeps its files for as long as the version is kept, refuses to deploy a version again with other files, and serves them at `/_widgets/<tenant slug>/<type>@<version>/<file>` under `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data: blob:; sandbox allow-scripts`, at the apps address when the instance has one and at the console's address when it has not. A page's widget of this kind records the `version` it was placed with, and a deploy is refused when a page's version is not deployed.

## The core range

Every bundle says which cores run it, as `core: { min, below }`: the lowest core version it runs on, and the first it does not. A core older than `min` refuses it (the instance is behind). A core inside the range runs it. A core at or past `below` still runs it when `min` is no older than the oldest range that core supports (`bundleCompatibility` in `packages/manifest/src/bundle.ts`), which is what lets an instance be upgraded before every tenant rebuilds; for an older bundle it says the bundle is too old and must be built again.

## Sources

Two optional fields carry source text beside `code`, so the console can show a script's TypeScript and point a failure at its line. Neither changes what runs. A bundle that leaves them out is valid in every format, and a reader that does not know them refuses the bundle as it refuses any unknown field.

| Field | Holds |
| --- | --- |
| `sources` | `files`: the repository's own TypeScript, as `path` (relative to the repository root) and `content`, never a dependency's files; and `map`, a version 3 source map from `code` to those files, without their contents. At most 2000 files, and 4 MiB of text in all: beyond that the sources are left out |
| `consoleSources` | The code written in the console: `files` (`<path>.<kind>.ts` and its `content`), `line` (how many lines of `code` come before the console's compiled code, which sits after the repository's) and `map` for that part alone |

The digest covers both when they are there.

## What format 4 lets a manifest say

| Field | Meaning | When it is left out |
| --- | --- | --- |
| `key` | The resource's identity. It matches the resource across bundles and workspaces, and a rename does not change it. Written as a path is, and one resource's within a bundle | The key is the path |
| `title` | What people read | The resource has no title |
| `mcp.name` | The name of the tool an agent sees: `^[a-z][a-z0-9_]{0,63}$` | The name is derived from the path |
| `source` | `file`, the file that defines the resource, relative to the repository root, and `generated`, whether that file runs code to produce it | Nothing is known of where it is defined |

A manifest in a format 1 to 3 bundle carries none of these. A bundle in an older format that carries one is refused.

Because a manifest without a `key` has its path as its key, a bundle built before keys names the same resources it always did. Deploying one after a resource was renamed renames it back.

## What format 5 lets a manifest say

An approval leaves by one of three outcomes, each an edge with `output` set to `approved`, `refused` or `timed_out`, as a branch's case is. An edge with `error: true` out of an approval is then for a real failure only. A bundle with such an edge is format 5, and a format 1 to 4 bundle that carries one is refused. An older core refuses a format 5 bundle, as it refuses any format it does not know.

A flow in a format 1 to 4 bundle is read as it was written before outcomes: an edge out of an approval that names none is the `approved` path, and an `error` edge out of one is a `refused` edge and a `timed_out` edge to the same step (`upgradeFlowBody` in `packages/manifest/src/flow.ts`). The control plane does this each time it reads such a bundle, and does not change the stored bundle. A format 5 bundle is never read this way: an approval with only an error edge there has no path for a refusal, and a refusal ends the flow as failed.

## What format 6 lets a manifest say

A `script` step, and a `foreach` step that runs a script, may carry `retries` (`limit` from 0 to 10, and optionally `delaySeconds` from 0 to 3600 and `backoff`) and `timeoutSeconds` (1 to 3600). They replace the script's own for the runs that step queues, each item's run for a `foreach`. What `retries` leaves out is the script's. A bundle with either is format 6, and a format 1 to 5 bundle that carries one is refused. An older core refuses a format 6 bundle, as it refuses any format it does not know: a core before 0.8.1 answers "That is not a bundle." at `/body/formatVersion`, and the CLI says that the instance does not read bundle format 6.

## The key of a start inside a flow

A trigger node of a `flow` manifest may carry `key`: `^[a-z][a-z0-9_]*$`, up to 63 characters, unique among the flow's starts. It names the start for as long as the flow lives. A webhook's address, a form's address, a pause and when the start last fired follow the key when the node is renamed. Left out, the node's own name is the key, so a bundle written before keys behaves as it did: renaming such a node gives a webhook a new address, and the old one stops answering. A deploy that would do that lists it under `summary.breaking`. An older core refuses a bundle that carries `key` on a trigger node, as it refuses any field it does not know.
