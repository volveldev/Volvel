# Fact-check record: develop/reference/command-line/flags-and-exit-codes.md

Lines are current at commit `5ebf1c80` (branch phase-31-write-the-docs). Paths are under `packages/cli/src` unless they start with `apps/`, `packages/`, `examples/` or `docs/`. Written by the writer. Checked by: second agent, 2026-11-23.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Flag table per command. | `cli/cli.ts` parseArgs of each command: build 262, schemas 275, dev 593, deploy 425, promote 634, rollback 736, logs 1089, runs 992, cancel 951, remote run 1113; `cli/pull.ts:225`; `cli/local.ts:30`; `cli/access.ts:106` | second agent, 2026-11-23 (writer: writer, read from the code 2026-11-23 (not run)) | holds as read |
| Port 1-65535 default 5174; `--port is a whole number...` | `cli/cli.ts:236-246,604` | second agent, 2026-11-23 (writer: writer, read from the code 2026-11-23 (not run)) | holds as read |
| `--message needs some words.` | `cli/cli.ts:172-175` | second agent, 2026-11-23 (writer: writer, read from the code 2026-11-23 (not run)) | holds as read |
| `--input` errors. | `cli/input.ts:6-19` | second agent, 2026-11-23 (writer: writer, read from the code 2026-11-23 (not run)) | holds as read |
| Environment variables. | `cli/cli.ts:36-96,167-185,1410`; `cli/cli.ts:801-807`; `cli/dev.ts` (SCREENS_DIR) via `commands.ts:100` | second agent, 2026-11-23 (writer: writer, read from the code 2026-11-23 (not run)) | holds as read |
| Exit codes 0, 1, 2, 3, 4, 130 and the `Unexpected:` line. | `cli/cli.ts:1360-1415`; `follow.ts:157`; `cli/cli.ts:682` | second agent, 2026-11-23 (writer: writer, read from the code 2026-11-23 (not run)) | holds as read |
| `--version`, `-v`, `version`; `<command> --help`. | `cli/cli.ts:1377-1384`; run | second agent, 2026-11-23 (writer: writer, run on the instance 2026-11-23) | holds as run |
| Unknown option exits 2 with Node's message. | run: `Unknown option '--bogus' ...` exit 2 | second agent, 2026-11-23 (writer: writer, run on the instance 2026-11-23) | holds as run |
| Exit 2 for an unknown command and for `Unknown option`; exit 130 for a real Ctrl+C (SIGINT) of `logs -f`; `--port abc`, `--input nope`, `--input @missing.json`, an `init` into a folder with files, and `--message ""` give the texts the page quotes. | `cli/cli.ts`; run | second agent, 2026-11-23, run | holds as run |

## `volvel run <model>`, checked again (0.10, issue #410), 2026-12-04

Commit `6c27126c`. Written by the writer, from the code and the runs in the run logs of the pipelines how-tos; a second agent checks later. No change to the page was needed.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `run <model>` flags: `--tenant`, `--workspace` (both required), `--downstream` or `--to` (repeat or commas; not both), `--no-wait`, `--json`; any of the first five makes `run` start a model on the instance. | `packages/cli/src/model-run.ts:66-92,186-188`; `commands.ts:118-120` | writer, 2026-12-04 | holds as run |
| Exit 1 for a failed pipeline run, 3 for canceled, 130 for Ctrl+C. | `model-run.ts:167-176`; `follow.ts:161` | writer, 2026-12-04 | holds as run for 1; 3 and 130 as read |
