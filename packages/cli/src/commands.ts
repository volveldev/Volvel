/**
 * Every command of the CLI, declared once. `volvel --help` is drawn from this
 * list, and so is the documentation's page of commands, so the two cannot
 * differ. What each command does is in `cli.ts`, which must have one handler
 * for each name here and none besides.
 *
 * This file imports nothing, so that whatever draws the page need not load
 * the CLI to read it.
 */

export interface CommandEntry {
  /** The first word after `volvel`. Several entries may share one: `tenant plan`, `tenant release`. */
  command: string;
  /** How it is written, with what it takes. */
  usage: string;
  /** What it does, in a sentence or two. */
  summary: string;
  group: (typeof COMMAND_GROUPS)[number];
}

export const COMMAND_NAME = "volvel";

export const COMMAND_GROUPS = [
  "Sign in",
  "Work on a tenant repository",
  "A tenant's access: its groups, service accounts, roles and what they are given",
  "Move a tenant",
  "See what ran",
  "Run the instance",
] as const;

const entry = <Name extends string>(
  command: Name,
  group: CommandEntry["group"],
  usage: string,
  summary: string,
) => ({ command, group, usage, summary });

const REPOSITORY = "Work on a tenant repository";
const ACCESS = "A tenant's access: its groups, service accounts, roles and what they are given";

export const COMMANDS = [
  entry(
    "login",
    "Sign in",
    "login --url <url> --token <api key>",
    "Save the instance and key to use.",
  ),
  entry("logout", "Sign in", "logout", "Remove the saved instance and key."),
  entry(
    "profiles",
    "Sign in",
    "profiles",
    "List the saved sign-ins. Give --profile <name> to login, or to any command, to use one besides the default; VOLVEL_PROFILE does the same.",
  ),
  entry("whoami", "Sign in", "whoami [--json]", "Show who the saved key acts as."),
  entry(
    "status",
    "Sign in",
    "status [--json]",
    "Show the instance's version and readiness. Exits 1 when it is not ready.",
  ),

  entry(
    "instance",
    "Run the instance",
    "instance triggers [pause [--reason <text>]|resume]",
    "Show whether every trigger in every tenant is paused, or pause or resume them all. Operators only.",
  ),

  entry("init", REPOSITORY, "init [directory]", "Write a starter repository."),
  entry(
    "widget",
    REPOSITORY,
    "widget new <name>",
    "Add a widget of your own to the repository: its definition (x/<name>), a view drawn with @volvel/widget-frame and a fixture of sample data, exported from the entry file.",
  ),
  entry(
    "build",
    REPOSITORY,
    "build [--entry <file>] [--resources <folder>]",
    "Build the bundle and list what it contains. The file that exports the code (src/index.ts) and the folder of console resources (platform) can be changed here, or by `entry` and `resources` in volvel.yaml.",
  ),
  entry(
    "schemas",
    REPOSITORY,
    "schemas",
    "Write each kind's file schema into .platform/schemas, and tell VS Code which files each checks, so that <name>.<kind>.yaml completes and is checked as typed.",
  ),
  entry(
    "types",
    REPOSITORY,
    "types",
    "Write .platform/volvel-env.d.ts, which gives your tables, events, variables and connections to @volvel/sdk, so that scripts are typed by their names. `build` and `dev` write it too.",
  ),
  entry(
    "convert",
    REPOSITORY,
    "convert [--dry-run] [--only <kind>,…] [--keep-references] [--entry <file>] [--resources <folder>]",
    'Turn the definitions in your code that are only data (tables, events, variables, schedules, roles and the like, written with literal values) into resource files, and take them out of the TypeScript. Scripts, connectors, apps made of files, and anything computed stay, each with the reason. A definition that stays may name one that moves: that name becomes its path (ctx.table(visits) becomes ctx.table("visits"), typed by .platform/volvel-env.d.ts), each change listed; --keep-references leaves such definitions in the code instead. It builds again and compiles the code that is left, and refuses to leave anything changed if the bundle is not the same or the code has new errors. --dry-run says what would change and writes nothing.',
  ),
  entry(
    "upgrade",
    REPOSITORY,
    "upgrade [--dry-run] [--dir <path>]",
    "Bring the repository's flow files to the shape 0.8 reads: an edge out of an approval says which outcome it is, `approved`, `refused` or `timed_out`. An edge that said nothing becomes `approved`, and an `error` edge becomes a `refused` edge and a `timed_out` edge to the same step. Comments and the order of the file are kept. A flow written in TypeScript with `defineFlow` is not rewritten: each edge is listed, by file and line, with what to write. It also renames each pipeline's `pipeline.yaml` to `folder.yaml`, with the same text (0.13). It says how many it renamed. A `pipeline.yaml` with a `folder.yaml` beside it is listed and left as it is. --dry-run lists what would change and writes nothing.",
  ),
  entry("run", REPOSITORY, "run <script> [--input <json>]", "Run one script on this machine."),
  entry(
    "run",
    REPOSITORY,
    "run <script|flow> --remote --tenant <slug> --workspace <slug> [--input <json>|@file]",
    "Run it on the instance from this build, as a preview and not the deployed version, in a dev workspace, and follow it. Nothing is deployed.",
  ),
  entry(
    "run",
    REPOSITORY,
    "run <model> --tenant <slug> --workspace <slug> [--downstream] [--upstream | --to <model>[,<model>…]] [--full-refresh [--yes]] [--check] [--no-wait] [--json]",
    "Run a deployed model on the instance, write its derived table, and follow the pipeline run until it ends, printing each model's status, its rows inserted, updated and deleted, or its error. --downstream also runs every model that reads it, directly or not. --upstream first runs every model it reads, directly or not, extracts included, then it; with --downstream too, the whole line through it. --to runs from this model to the models named (repeat it or separate them with commas); it goes with neither --downstream nor --upstream. --check starts nothing: it prints what would run, and what each model would rewrite: the values of the column it reads by, from and to, or its table whole. --full-refresh reads every row and replaces each table whole, whatever its write mode: for an incremental model whose SQL changed. When that replaces the rows of a model that adds rows on each run, it says which models and how many rows, and asks first. --yes answers for you. Where there is no terminal, it prints the same list as a warning and starts the run. An incremental model says which rows it read and the highest value it kept. --no-wait returns once the run has started. --json prints the run as JSON. Exits 0 when the run succeeded, 1 failed, 3 canceled, and 6 when the instance stopped answering and the run goes on. The flags --tenant and --workspace tell it from a script run on this machine.",
  ),
  entry(
    "run",
    REPOSITORY,
    "run --pipeline <path> --tenant <slug> --workspace <slug> [--from <day> --until <day> [--slice day|week|month]] [--downstream] [--full-refresh [--yes]] [--check] [--no-wait] [--json]",
    "Run a whole pipeline: every deployed model in the folder <path> and in its sub-pipelines, the folders under it, in the order they read each other, in one pipeline run, followed as a model's run is. It says which sub-pipelines it runs. A model of it that reads a model outside the folder does not run that one: it reads its table as it is. --downstream also runs the models outside it that read its models. A paused model of it, or a model of a paused sub-pipeline, is skipped, and --check says so. With --from and --until, a backfill of the pipeline and its sub-pipelines in one pipeline run: each model that reads by a timestamp or a date runs the range's slices, and each other model runs once, after the last slice of what it reads. It takes no --upstream or --to.",
  ),
  entry(
    "run",
    REPOSITORY,
    "run <model> --from <day> --until <day> [--slice day|week|month] [--downstream] [--check] --tenant <slug> --workspace <slug> [--no-wait] [--json]",
    "Backfill an incremental model that reads by a timestamp or a date: one pipeline run over the days from --from to --until, both included, written YYYY-MM-DD. The range is cut into slices, a day each unless --slice says week (Monday to Sunday) or month, at midnight UTC. A partitioned model is cut into its partitions, whole: its slice is its grain, and the range is widened to the partitions it touches. Each slice is a model run that reads and writes only its days, oldest first, one after another; a slice that does not succeed stops the slices after it, and a retry of what failed runs only those. --downstream also runs every model that reads it: an incremental one in the same slices, any other once after the last. A range of more slices than the instance allows (366 unless BACKFILL_SLICES_MOST says otherwise) is refused. --check starts nothing: it checks the backfill as a start would, and prints its slices, the model runs it would make, and what each model's last comparable run wrote. Prints each slice as it ends. Exits 0 when every slice succeeded, 1 when one failed, 3 canceled.",
  ),
  entry(
    "pull",
    REPOSITORY,
    "pull --tenant <slug> --workspace <slug> [--deployed] [--force]",
    "Write the workspace's console resources, drafts included, into platform/. A file changed here is kept unless --force. When the console moved a folder that holds resources this repository defines, it lists each line of TypeScript and each file to change, with what to write.",
  ),
  entry(
    "dev",
    REPOSITORY,
    "dev [app] --tenant <slug> --workspace <slug> [--port <n>] [--no-strict] | dev --widgets [--port <n>]",
    "Serve an app with reload, against that workspace's data, as yourself: an app made of files (built from its source), an interface (drawn from its file with Volvel's own screens) or a docs site (drawn from its pages with Volvel's own renderer, with search). With one app it needs no name; otherwise [app] is its path. An interface is drawn with Volvel's screens, which the CLI carries; set SCREENS_DIR to use another build of them. Field help is not drawn locally. What only the instance knows, such as the product's own terms in a docs page, is said on the page. The page is served under the content policy Volvel gives a deployed app, so what it would refuse fails here too; --no-strict leaves the policy off. A repository that defines widgets and no app, or `dev --widgets`, previews each widget instead, with no instance: its frame and content policy are those of a deploy, with controls for its config, data, state, size and theme, a log of the events it raises, and a rebuild when a file is saved.",
  ),
  entry(
    "deploy",
    REPOSITORY,
    "deploy --tenant <slug> --workspace <slug> [--preview] [--message <text>] [--json] [--allow-delete <path>] [--allow-move <path>] [--force]",
    "Build, upload and deploy the bundle. Stops before uploading when it would delete console resources the repository has no file for, unless --allow-delete names each. It is refused when the console changed or made a resource it would replace or remove since the repository last had it (run pull first); --force deploys anyway, and is written to the audit log. It is refused when the console moved a resource this repository defines, with its folder, and the repository still says the old path: write the new path and the key, as pull lists, or --allow-move <path> moves it back. With --preview, says what it would do and changes nothing. --message is kept with the version; in CI (CI is set) the subject of the last git commit is used when there is none. With --json, the one answer is a JSON document.",
  ),
  entry(
    "rollback",
    REPOSITORY,
    "rollback <version> --tenant <slug> --workspace <slug> [--message <text>] [--json]",
    "Roll back to an earlier version of the workspace's code, as a deploy of that version. Console resources stay as they are.",
  ),
  entry(
    "promote",
    REPOSITORY,
    "promote --tenant <slug> --workspace <slug> [--preview] [--message <text>] [--json] [--allow-delete <path>] [--confirm-breaking]",
    "Promote this workspace's bundle to the workspace it is linked to. Nothing is rebuilt. With --preview, exits 4 when a production promotion would be refused for breaking changes without --confirm-breaking. A failed push to the release branch is a warning: the promotion stands and the exit is 0. --message is kept with the version, as deploy's is.",
  ),

  entry(
    "tenant",
    ACCESS,
    "tenant plan --tenant <slug>",
    "What changing the tenant's access to match the repository's files would do.",
  ),
  entry(
    "tenant",
    ACCESS,
    "tenant release --tenant <slug> [--message <text>] [--allow-delete <kind>/<key>]",
    "Make the tenant's access what the files say. Files are named <key>.<kind>.yaml, such as tenant/groups/tech-desk.group.yaml.",
  ),
  entry(
    "tenant",
    ACCESS,
    "tenant pull --tenant <slug>",
    "Write the tenant's access as it is into the repository.",
  ),
  entry(
    "tenant",
    ACCESS,
    "tenant releases --tenant <slug>",
    "The access changes there were, newest first.",
  ),
  entry(
    "tenant",
    ACCESS,
    "tenant approve|decline|withdraw <number> --tenant <slug> [--comment <text>]",
    "Answer an access change that waits for a second person.",
  ),
  entry(
    "tenant",
    ACCESS,
    "tenant rollback <number> --tenant <slug> [--yes]",
    "Go back to the access an access change left. It says what that removes, and asks first; --yes answers for you, and is needed where there is no terminal to ask at.",
  ),
  entry(
    "tenant",
    ACCESS,
    "tenant approval [on|off] --tenant <slug>",
    "Say whether a change to the tenant's access waits for a second person. Without on or off, says which it is now. Turning it on needs two people who may change the access.",
  ),

  entry(
    "tenant",
    "Move a tenant",
    "tenant export --tenant <slug> --out <file> [--history]",
    "Write everything the tenant has to one file, as it arrives, so a tenant of any size needs only the disk for the file. The file's passphrase is read from VOLVEL_EXPORT_PASSPHRASE. Shows progress on a terminal. An instance that is writing as many exports as it allows is waited for, up to 10 tries, by the time it says. An export the instance ended is said so, with the setting that ended it, and its partial file is removed: nothing is resumed.",
  ),
  entry(
    "tenant",
    "Move a tenant",
    "tenant import <file> [--slug <slug>] [--location <name>] [--keep-sign-ins] [--yes]",
    "Bring an exported tenant into this instance. Operators only. The file is sent from disk as a stream, and the instance checks it from end to end and says what it holds. Then it asks before importing; --yes answers for you, and is needed where there is no terminal to ask at. The passphrase is read from VOLVEL_EXPORT_PASSPHRASE. The accounts the import creates have no password unless you give --keep-sign-ins, which keeps the passwords the export holds: use it only for your own tenant moved between your own instances, because whoever made the export knows them. Accounts that already exist here are never changed.",
  ),

  entry(
    "sources",
    REPOSITORY,
    "sources [<path>] --tenant <slug> --workspace <slug> [--table <name>] [--json]",
    "List the workspace's data sources, with how many of their tables workers have read and the changes found that break an extract. With a path: that source's tables as last read, with about how many rows each held and the copy that suits it (only changed rows when it has a key and an updated_at column, else the whole table), each table's history of changes, newest first, and what a change breaks, with the SQL models downstream in Postgres's words. Nothing of this is in the repository: it is the instance's record of the databases bound there.",
  ),
  entry(
    "sources",
    REPOSITORY,
    "sources read <path> --tenant <slug> --workspace <slug> [--table <name>]",
    "Ask a worker of the source's pool to read its tables again, or the one named, and wait up to 30 seconds for the answer, as a deploy does. What it finds is kept in the source's history.",
  ),
  entry(
    "sources",
    REPOSITORY,
    "sources bind <path> --tenant <slug> --workspace <slug> [--connector postgres|mysql|sqlserver] [--host <host>] [--port <n>] [--database <name>] [--user <name>] [--schema <name>] [--tls <level>] [--sign-in <kind>] [--entra-tenant <id>] [--client-id <id>] [--password-stdin | --password-file <file> | --password-env <name> | --certificate-file <file> | --no-password] [--reach instance|workers] [--pool <name> | --no-pool] [--json]",
    "Set where the data source points in this workspace, as Connect does in the console, or change only the settings given when it is set up already. The kind of database is the definition's unless --connector says otherwise. PostgreSQL takes --host, --port (5432), --database, --user, --schema (public) and --tls verify|off (verify). MySQL takes --host, --port (3306), --database, --user and --tls verify|encrypt (verify). SQL Server takes --host, --port (1433), --database, --schema (dbo), --tls verify|encrypt (verify) and --sign-in: sql-login (the default) with --user; entra-secret with --entra-tenant and --client-id, its client secret given as a password is; entra-certificate with --entra-tenant and --client-id, and --certificate-file, a PEM of the certificate and its unencrypted private key; or azure-identity, the worker's own Azure identity, with --client-id for a user-assigned one, on a source reached by workers only. A flag the kind does not take is refused. The secret is never an argument: it is read from standard input with --password-stdin, from a file, from the environment variable --password-env names, or asked for at the terminal, and never printed. It is kept when the host, port, user, sign-in and Entra tenant stay the same and encryption is not weakened; otherwise give it again. --no-password removes it. --reach workers has only a worker of the source's pool reach it, read-only; --pool names that pool over the definition's worker:, and --no-pool leaves it to the definition.",
  ),
  entry(
    "sources",
    REPOSITORY,
    "sources test <path> --tenant <slug> --workspace <slug> [--json]",
    "Test the source's binding as Test does in the console: from the instance, or through a worker of its pool when only workers reach it. Exits 0 when it was reached, 1 when it was not, and 5 when no worker of its pool is online to test it, saying which pool and when one was last seen.",
  ),
  entry(
    "sources",
    REPOSITORY,
    "sources unbind <path> --tenant <slug> --workspace <slug> [--yes] [--json]",
    "Remove the source's binding from this workspace, as Remove from here does in the console. It says first which extracts copy the source, and asks; --yes answers for you, and is needed where there is no terminal to ask at. The definition stays, and nothing in the database changes.",
  ),
  entry(
    "runs",
    "See what ran",
    "runs --tenant <slug> --workspace <slug> [run id] [--json]",
    "List recent runs, or show one with its logs. A flow run's ID shows how each of its steps ended. A pipeline run's ID, as volvel run <model> gives, shows how each of its models ended.",
  ),
  entry(
    "runs",
    "See what ran",
    "runs cancel --tenant <slug> --workspace <slug> [--queued|--all] [--older-than <s>]",
    "Cancel the workspace's queued runs; with --all, those going too, and its flow runs.",
  ),
  entry(
    "workers",
    "See what ran",
    "workers --tenant <slug> [--json]",
    "The tenant's workers heard from lately: each one's version, the databases it reads data sources of, and what it runs now. A worker older than 0.12 says nothing of what it reads, and is given Postgres sources only.",
  ),
  entry(
    "logs",
    "See what ran",
    "logs <run id> --tenant <slug> --workspace <slug> [-f]",
    "A run's or flow run's logs; with -f, follow it to its end. A pipeline run's ID shows or follows its models. Exits 0 when it succeeded, 1 failed, 3 canceled. With -f, exits 6 when the instance stopped answering and the run goes on.",
  ),
] as const satisfies readonly CommandEntry[];

/** The first word of every command there is. */
export type CommandName = (typeof COMMANDS)[number]["command"];

/** What is true of several commands, said once under the list. */
export const COMMAND_NOTES = [
  "build, schemas, run, dev, deploy, pull, tenant plan and tenant release read the repository in the current directory, or --dir <path>.",
  "build, run, dev and deploy take --entry <file>, where the code is exported from (src/index.ts); these and pull take --resources <folder>, where the console's resources are (platform). `entry` and `resources` in volvel.yaml say the same.",
  "Create an API key in the console under your account menu.",
  "VOLVEL_URL and VOLVEL_TOKEN override the saved settings.",
  "volvel --version prints the version. volvel <command> --help shows that command's lines.",
] as const;

const COLUMN = 40;
const WIDTH = 96;

function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line !== "" && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line === "" ? word : `${line} ${word}`;
  }
  if (line !== "") lines.push(line);
  return lines;
}

/** What `volvel --help` prints. */
export function usage(only?: CommandName): string {
  const out = [only ? `Usage: ${COMMAND_NAME} ${only}` : `Usage: ${COMMAND_NAME} <command>`];
  for (const group of COMMAND_GROUPS) {
    const entries = COMMANDS.filter(
      (command) => command.group === group && (only === undefined || command.command === only),
    );
    if (entries.length === 0) continue;
    out.push("", group);
    for (const one of entries) {
      const summary = wrap(one.summary.replace(/\.$/, ""), WIDTH - COLUMN);
      const head = `  ${one.usage}`;
      // A usage that fits beside its summary shares the line. A longer one takes its own.
      if (head.length < COLUMN - 1) {
        out.push(`${head.padEnd(COLUMN)}${summary.shift() ?? ""}`);
      } else out.push(head);
      for (const line of summary) out.push(`${" ".repeat(COLUMN)}${line}`);
    }
  }
  out.push("", ...COMMAND_NOTES);
  return out.join("\n");
}
