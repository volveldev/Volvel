---
title: Flags, environment and exit codes
description: Which flags each command takes, the environment variables it reads, what every exit code means, and what a flag does that the generated command list leaves out.
subjects: [cli, reference]
---

The list of every command is [The volvel command](../cli), drawn from the same source as `volvel --help`. This page says what that list names only in passing: which flags go with which command, the environment, and the exit codes. `volvel --version` (also `-v` and `version`) prints `volvel` and the CLI's version, and `volvel <command> --help` prints that command's lines.

## Flags by command

`--dir <path>` is the repository to read, and defaults to the current folder. `--entry <file>` and `--resources <folder>` say where the code is exported from and where the console's folder is; each beats the same word in `volvel.yaml` (see [Repository layout](repository-layout)). `--tenant <slug>` and `--workspace <slug>` name the target.

| Command | Flags |
| --- | --- |
| `login` | `--url`, `--token`, both required. |
| `whoami`, `status` | `--json`. |
| `init [directory]` | None. The folder must be empty, or hold only `.git`. |
| `build` | `--dir`, `--entry`, `--resources`. |
| `schemas` | `--dir`. |
| `run <script>` | `--dir`, `--entry`, `--resources`, `--input <json>` or `--input @<file>`. |
| `run <script or flow> --remote` | `--remote`, `--tenant`, `--workspace`, `--input`, `--dir`, `--entry`, `--resources`, and `--script` or `--flow` to say which when the path is both. |
| `run <model>` | `--tenant`, `--workspace` (both required), `--downstream`, `--upstream` or `--to <model>` (repeat it, or separate models with commas; `--to` with neither of the others), `--full-refresh`, `--yes`, `--from <day>` and `--until <day>` for a backfill, with `--slice day\|week\|month`, `--check`, `--no-wait`, `--json`. Any of `--tenant`, `--workspace`, `--downstream`, `--upstream`, `--pipeline`, `--to`, `--from`, `--until`, `--slice`, `--full-refresh` or `--no-wait` makes `run` start a model on the instance, not a script on this machine. |
| `run --pipeline <path>` | `--tenant`, `--workspace` (both required), `--downstream`, `--full-refresh`, `--yes`, `--from <day>` and `--until <day>` with `--slice`, `--check`, `--no-wait`, `--json`. No model's path, `--upstream` or `--to`. |
| `dev [app]` | `--tenant`, `--workspace` (both required), `--port <n>`, `--no-strict`, `--dir`, `--entry`, `--resources`. The port is a whole number from 1 to 65535 and defaults to 5174; a port that is taken is replaced by the next free one. |
| `deploy` | `--tenant`, `--workspace`, `--preview`, `--message <text>`, `--json`, `--allow-delete <path>` (repeat it), `--allow-move <path>` (repeat it), `--force`, `--dir`, `--entry`, `--resources`. |
| `promote` | `--tenant`, `--workspace`, `--preview`, `--confirm-breaking`, `--message <text>`, `--json`, `--allow-delete <path>` (repeat it), `--dir`. `--dir` only says where to read the commit for `--message`: there is no `--entry` or `--resources`. |
| `rollback <version>` | `--tenant`, `--workspace`, `--message <text>`, `--json`. No `--dir`: the commit for `--message` is read from the current folder. |
| `pull` | `--tenant`, `--workspace`, `--deployed`, `--force`, `--dir`, `--resources`. No `--entry`. |
| `logs <run id>` | `--tenant`, `--workspace`, `-f` or `--follow`. |
| `runs [run id]` | `--tenant`, `--workspace`, `--script <path>`, `--json`. |
| `runs cancel` | `--tenant`, `--workspace`, `--queued` or `--all` (not both), `--older-than <seconds>`. |
| `tenant plan`, `tenant release`, `tenant pull`, `tenant releases` | `--tenant`, `--dir`, and for `release` `--message` and `--allow-delete <kind>/<key>`. |
| `tenant approve`, `decline`, `withdraw <number>` | `--tenant`, `--comment <text>`. |
| `tenant rollback <number>` | `--tenant`, `--yes`. |
| `tenant approval [on\|off]` | `--tenant`. |
| `tenant export` | `--tenant` (or the slug as the first argument), `--out <file>`, `--history`. |
| `tenant import <file>` | `--slug`, `--location`, `--keep-sign-ins`, `--yes`. |
| `instance triggers [pause\|resume]` | `--reason <text>` with `pause`. |
| `sources [<path>]` | `--tenant`, `--workspace`, `--table <name>`, `--json`. |
| `sources read <path>` | `--tenant`, `--workspace`, `--table <name>`. |
| `sources bind <path>` | `--tenant`, `--workspace`, `--connector`, the settings of the kind of database (below), one way of giving the secret, `--reach instance\|workers`, `--pool <name>` or `--no-pool`, `--json`. |
| `sources test <path>` | `--tenant`, `--workspace`, `--json`. |
| `sources unbind <path>` | `--tenant`, `--workspace`, `--yes`, `--json`. |

`--profile <name>` goes with any command, before or after it: see [Sign in to more than one instance](../../how-to/cli/sign-in-with-profiles). `--json` is described in [JSON output](json-output).

Notes on single flags:

- `--allow-delete <path>` names a resource a deploy or promotion may delete. On `tenant release` it names `<kind>/<key>`.
- `--port` and `--older-than` take whole numbers. Anything else is refused: `--port is a whole number from 1 to 65535, not "abc".`
- `--keep-sign-ins` on `tenant import` keeps the password each account the import creates had in the export. Without it those accounts have no password, because whoever made the export knows every password in it, and each person sets one through a link. Use it for your own tenant, moved between your own instances. An account that already exists on the instance is never changed.
- `--message` needs some words. An empty one is refused: `--message needs some words.`
- `--yes` on `sources unbind` answers its question for you. Where there is no terminal to ask at, such as in CI, it is needed, and without it the command exits 2.
- `--yes` on `run` with `--full-refresh` answers its question for you. The command asks when the run replaces the rows of a model whose `writeMode` is `append`. It names each such model with its rows, and `n` starts nothing and exits 1. Where there is no terminal to ask at, `--yes` is not needed: the command prints the same list as a warning on standard error, and starts the run.
- `--input` is read as JSON, or as the contents of a file when it starts with `@`. A file that is not there is `There is no file at <path>.` Text that is not JSON is `--input must be JSON, or @ and a file of JSON, for example --input '{"customer":"ada"}'`.

## The settings of `sources bind`

`volvel sources bind <path>` sets where a data source points in one workspace, as **Connect** and **Change** do in the console. The kind of database is the one the source's definition declares; `--connector postgres|mysql|sqlserver` says another. Each kind takes its own settings, and a flag it does not take is refused with exit code 2, naming the ones it does: `MySQL does not take --schema. It takes --host, --port, --database, --user, --tls.`

| Kind | Settings |
| --- | --- |
| PostgreSQL | `--host`, `--port` (5432), `--database`, `--user`, `--schema` (`public`), `--tls verify\|off` (`verify`: encrypted, the server's certificate checked). |
| MySQL | `--host`, `--port` (3306), `--database`, `--user`, `--tls verify\|encrypt` (`verify`; `encrypt` does not check the certificate). |
| SQL Server | `--host`, `--port` (1433), `--database`, `--schema` (`dbo`), `--tls verify\|encrypt` (`verify`), and `--sign-in` with what it takes: `sql-login` (the default) with `--user`; `entra-secret` or `entra-certificate`, a Microsoft Entra service principal, with `--entra-tenant <id or domain>` and `--client-id <id>`; `azure-identity`, the worker's own Azure identity, with `--client-id` for a user-assigned one, only on a source reached by workers. |

On a source that is set up already, only the settings given change; the rest stay as they are. Another kind of database, or another way of signing in to SQL Server, starts again from nothing, and needs every setting the new one takes.

**The secret is never an argument.** A password, a client secret or a certificate written on the command line stays in the shell's history and in the list of processes, so `--password`, `--client-secret` and `--certificate` are refused. Give it in one of these ways:

| Flag | Reads |
| --- | --- |
| `--password-stdin` | Standard input, to its end, without the last line end: `printf '%s' "$PASSWORD" \| volvel sources bind …`. A password, or a SQL Server's client secret. |
| `--password-file <file>` | A file, without its last line end. |
| `--password-env <name>` | The environment variable named, such as `--password-env SOURCE_PASSWORD`. |
| `--certificate-file <file>` | For `entra-certificate`: a PEM file of the certificate and its unencrypted private key. Its thumbprint and end date are read from it. |
| `--no-password` | No password: for a database that lets its user in without one. On a source set up already, it removes the stored one. |

With none of them, the command asks at the terminal, and nothing typed is shown; where there is no terminal, it is refused. The stored secret is kept, and need not be given, when the host, port, user, way of signing in and Entra tenant stay the same and encryption is not weakened. Otherwise it is not sent to the new address, and the command asks for it again: `The host, port, user or encryption changed, so the stored password will not be sent there.` No secret is printed, and none is in `--json`.

`--reach workers` has only a worker of the source's pool reach it, read-only; `--reach instance` has Volvel connect to it itself again. `--pool <name>` names the pool over the definition's `worker:`, and `--no-pool` leaves it to the definition, else the default pool. Left out, both stay as they are.

## Environment

| Variable | Used by | What it does |
| --- | --- | --- |
| `VOLVEL_URL` | every command that talks to an instance | The instance's address, in place of the saved one. |
| `VOLVEL_TOKEN` | the same | The API key, in place of the saved one. A saved key is used only with the address it was saved for. |
| `VOLVEL_PROFILE` | the same | The profile to use. `--profile` sets it. |
| `XDG_CONFIG_HOME` | sign-in | The folder that holds `volvel/`. When it is not set, `~/.config`. |
| `CI` | `deploy`, `promote`, `rollback` | When set to anything but `false` or `0`, a version's note defaults to the subject of the last git commit, cut at 500 characters. |
| `VOLVEL_EXPORT_PASSPHRASE` | `tenant export`, `tenant import` | The passphrase of the export file. It is not read from a flag, so it does not show in a process list. |
| the one `--password-env` names | `sources bind` | The data source's password or client secret. |
| `VOLVEL_DEBUG` | every command | When set, an unexpected fault prints its stack. |
| `SCREENS_DIR` | `dev` | Another build of the files that draw an interface. |

## Exit codes

| Code | When |
| --- | --- |
| 0 | The command did what it was asked. `logs` without `-f` on a run that has not ended also exits 0. A pull or promotion that finished but warned exits 0. |
| 1 | The build failed, the instance refused, a flag or file was wrong (`CliError`), a run, or a model's pipeline run, **failed**, `volvel pull` kept files you changed, `volvel status` found the instance not ready, or something unexpected happened. An unexpected fault prints one line, `Unexpected: <message>. Run again with VOLVEL_DEBUG=1 for the trace.` |
| 2 | An unknown command, which also prints the usage. A flag the command does not take, or one without its value, which prints one line, such as `Unknown option '--preview'`. For `sources bind`, `test` and `unbind`, also a setting the kind of database does not take, one a new binding needs and was not given, a secret given as an argument, or `unbind` without `--yes` where there is no terminal to ask at. |
| 3 | A run that `run --remote`, `run <model>` or `logs -f` followed was **canceled**. |
| 4 | `volvel promote --preview` to a production workspace that would refuse for breaking changes without `--confirm-breaking`. |
| 5 | `volvel sources test` of a source only workers reach, when no worker of its pool is online to test it. The message names the pool and when a worker of it was last seen. Start a worker, then test again. A source tested and not reached exits 1. |
| 6 | The command stopped before it knew how the run, or the change it asked for, ended. This is never the result of a run. See [When the instance does not answer](#when-the-instance-does-not-answer). |
| 130 | Ctrl+C while following a run. The run goes on. |

## When the instance does not answer

An instance does not answer for a short time when it restarts, for example during an upgrade. What the command does then depends on what it was doing.

**It follows or waits.** This is `run --remote`, `run <model>`, `logs -f`, `sources read` and `sources test`. The command asks again for up to 2 minutes. If the second try gets no answer, it says so once: `Trying again for up to 2 minutes.` When the instance answers, the command goes on, and its exit code is the run's.

If there is still no answer after 2 minutes, the command stops with exit code 6. The run does not stop. The message gives the command that follows it again: `volvel logs <run id> -f --tenant <slug> --workspace <slug>`. The command also stops with exit code 6 when the instance refuses to show a run that the command already follows, for example because someone revoked the API key. It does not try a refusal again.

`sources read` also exits 6 when no worker answers in 30 seconds. The instance keeps the request for 10 minutes.

**It asked for a change.** This is, for example, `deploy`, `promote`, `rollback`, `tenant import`, or the start of a run. The command sends the request once. If the connection ends before the answer comes, the command does not know whether the change was made. It exits 6 and says where to look. Look there before you run it again.

If the command could not connect at all, nothing was sent. It then exits 1 with `Could not reach <address>.`

`tenant export` changes nothing, so it asks again for up to 2 minutes before the file starts to arrive. If the connection ends while the file arrives, the export stops with exit code 1. Run it again.

## Related

- [The volvel command](../cli)
- [Run the command line in CI](../../how-to/cli/run-the-cli-in-ci)
- [Error codes](../errors), the codes the instance answers with
