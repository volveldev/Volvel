# Changelog

From 0.6.0 on, each version's entry is gathered from the changesets of the pull requests it holds (see `.changeset/README.md`). The entries before it are below them.

Versions before 1.0 may change the API, the manifest format and the worker protocol. Each entry says what an operator and a tenant developer need to do.

## 0.14.0, released 2026-12-19

### For operators

- **The browser now runs only the console's own scripts on a console page.** The console sends a
  strict content security policy. The browser refuses any other script, `eval`, plugins and a
  `<base>` element. It reports each refusal to the instance, and the instance writes the report to
  its log.
- **If the policy stops the console from working in a browser, you can relax it for a short time.**
  First, look in the log. If the log shows the policy as the cause, set
  `CONTENT_SECURITY_POLICY=report-only`, and report the log entries to Volvel as a problem.
- **Every answer from the instance now has the standard security headers.** These are
  `X-Content-Type-Options: nosniff` and `Referrer-Policy: strict-origin-when-cross-origin`. The
  console's pages and the documentation also send `Cross-Origin-Opener-Policy: same-origin`. Apps
  keep the headers that they had.
- **An instance whose `PUBLIC_URL` starts with `https:` tells the browser to use only https for a
  year.** The instance's own addresses send `Strict-Transport-Security`.

- **The database now keeps each workspace's rows to that workspace.** The row policy of each table
  checks that a request is for the table's own workspace and tenant. A request that names another
  workspace, or no workspace, reads no rows and changes no rows.
- **The first start on this version updates the row policies of every table.** Before it starts to
  answer requests, the instance updates the tables one at a time, for up to 15 seconds. Each table
  is locked for a moment.
- **The instance finishes the other tables in the background.** These are the tables that another
  statement holds, and the tables not reached in the 15 seconds. The instance tries again each
  minute until no table is left, and a deploy of a workspace also does the tables of that workspace.
  The log line "row policies brought up to date" gives the number of tables and the time it took.
- **A filter on an open table can use fewer indexes.** Postgres now uses an index only for a filter
  whose operator is safe to run before the row policy. This is because the workspace check is part
  of the row policy of each table. Equality and ranges on a column of the same type still use their
  index.
- **Some other filters on an open table now read the whole table.** Examples are `LIKE 'abc%'`,
  `lower(name) = …`, a JSON containment, and a comparison between two types, such as a date column
  and a timestamp. Tables with row rules already worked this way.

- **A database location moves to a new address of the same database at once.** Volvel compares the
  Postgres system identifier and the database name on the old and the new server. If they are the
  same, Volvel saves the new address.
- **A move to any other database needs a reason, and every tenant in the location is told.** Send
  the reason as `reason`. Each tenant that keeps its tables in the location gets an entry with that
  reason in its own audit log.
- **Only an operator who is signed in to the console can change the address of a location.** A new
  address sent with an API key is refused with 403. An API key can still register a location, change
  its description and remove it. If a script of yours changes the address of a location, change the
  address in the console instead.
- **The Edit dialog on Database locations says what a new address does.** If the move needs a
  reason, the dialog shows **Reason for the move**.

- **To build Volvel from source, you now need pnpm 10.34 or later.** Before, pnpm 9 was enough.
  Install pnpm 10.34 or later, then run `pnpm install --frozen-lockfile` as before. The image and
  the published packages do not change.
- **A build does not use a version of a dependency in its first day.** pnpm does not install a
  version that is less than one day old, except Volvel's own packages. So a version that is
  withdrawn on its first day does not get into a build.

- **An import now refuses a file whose identity records name someone that the file does not list.**
  These records are directory records, the members of pushed groups, the groups that a provider maps
  to, group memberships, memberships in end-user groups, and bindings. If one of them names a
  person, a group or an identity provider that is not in the file, the import refuses the file. The
  refusal names the table.
- **A file that a tenant export made passes this check.**
- **Directory sync now changes only the end users of its own tenant.** Over SCIM, a directory can
  send a change, such as a new email address, or turn a person off. Such a change now goes only to
  an end user of the tenant that owns the provider. The same is true for the groups that a directory
  pushes.
- **An import no longer ties an existing account to single sign-on.** A member who already has an
  account on the instance keeps it, as before. The import leaves out their single sign-on links, and
  what a directory pushed about them over SCIM. The import's result and its entry in the tenant's
  audit log name these people and say what was left out.
- **These members are tied again at their next sign-in through the provider.** First, prove the
  domain of the provider on this instance. The directory then pushes them again.
- **For the people that an import creates, the file still brings their links and pushed records.**

- **Long text no longer slows the control plane more than its length.** The control plane reads long
  addresses, form answers, request bodies and messages in one pass.
- **A secret value longer than 16 KB is masked only in the form that it was given.** Volvel masks a
  shorter secret in more forms: in a URL, in JSON, in base64, and without its `Bearer`, `Basic` or
  `Token` word.
- **Two secret values that overlap in a text now become one `[redacted]`.** Volvel finds all the
  secret values in one pass over the text.
- **If the secret values of a run hold more than 2 MB of text together, Volvel masks the whole
  text.**

- **A password link stops working when the account changes.**
  When a member's account joins another tenant or gets access at the instance, its unused password
  links end. If the person still needs a link, make a new one.
- **A link that the console showed to its maker is checked again when someone opens it.**
  Where the instance sends no mail, the console shows the link to the person who made it. When the
  link is opened, Volvel checks the rules below again. If a rule fails, the link says that it ran
  out.
- **Such a link works only while these rules hold.**
  The account belongs only to the tenant where the link was made, and holds nothing at the instance.
  The maker still holds as much as the account. If an operator made the link, the operator still has
  access to each tenant of the account.
- **Links of this kind that were made before the upgrade stop working.**
  Make a new link for each person who still needs one.

- **Importing a tenant checks every table and model definition first.**
  Volvel checks the definitions and the bundles in an export archive as a deploy checks them. It
  also checks each table's row rules before it puts them in place.
- **An import refuses a row rule that names an attribute that is not a plain name.**
  A plain name starts with a lowercase letter, and holds only lowercase letters, digits and `_`. The
  whole archive is refused, and nothing is written.
- **A table whose stored row rules are not valid admits no rows.**
  Volvel looks for such tables when a data store opens. The instance log names each one, and the
  other tables work as before.
- **To fix such a table, deploy it with valid rules.**
  A deploy that needs to compile such rules again is refused, and its message names the table.

- **A problem with one schedule no longer holds up the others.**
  Sometimes the scheduler cannot find a schedule's next time. The run that is due still starts. Then
  the schedule moves on to a later time that the scheduler finds, and the other schedules that are
  due fire.
- **The schedule keeps its problem, and its tenant sees it.**
  The console shows the problem where it says why a trigger did not start a run.
- **One tick of the scheduler ends after 20 seconds.**
  The schedules that are still due fire at the next tick.
- **Previews of schedule times have a limit for each person.**
  The schedule preview, the next runs of a model and the value of an expression take 240 requests a
  minute from one signed-in person. Before, the value of an expression had this limit for each
  address.

- **Volvel checks every server that a data source connects to.**
  A SQL Server can redirect a connection to another server, and Volvel now checks that server as it
  checks the source's host. The control plane checks it against `EGRESS_ALLOW`, and a worker checks
  it against `WORKER_SOURCE_ALLOW`. If the setting does not allow the server, Volvel refuses the
  connection.

- **The worker's image now runs as `node`, uid 10001, after it reads its credential file as root.**
  Its scripts run as `node` too, so they cannot read a file that only its owner can read. Before,
  the image ran as `node`, uid 1000, and the file had to be readable by uid 1000.
- **Keep `worker-token` at mode 600.**
  The `umask 077` step in the guide makes it so. If your own user is uid 10001, give the file to
  root.
- **A worker that is started as root does not start while its scripts' user can read its credential file.**
  It names the file and says how to fix it. A worker that is started as another user logs a warning
  instead. `--token-stdin` keeps the credential away from the worker's scripts.
- **Kubernetes `runAsNonRoot` refuses the worker's image.**
  The image names no user of its own. With `runAsUser: 10001` it starts and logs a warning, so give
  it the credential with `--token-stdin`.
- **The start as root needs the capabilities `SETUID` and `SETGID`.**
  It also needs `DAC_OVERRIDE` when root does not own the credential file. Docker gives all three by
  default. `docker exec` into the container opens a shell as root.

- **A managed worker reaches name servers only on port 53.**
  On the worker host itself, only Docker's name server at `127.0.0.11` is open to workers. The host
  refuses any other name server on the worker host, such as `127.0.0.53`, and logs a warning that
  names it.
- **The firewall refuses more addresses to workers.**
  It refuses loopback, link-local, broadcast and multicast addresses, and the worker host's own
  addresses. `WORKER_EGRESS_ALLOW` does not open them.
- **The worker host starts each worker through `volvel-confine`.**
  This program is in the image, and `VOLVEL_CONFINE` can name another path to it. At start, the host
  checks it and logs "workers are confined". If the program is missing, or its limits do not hold,
  the host starts no worker.
- **The worker host sets kernel limits for workers.**
  `deploy/compose/compose.yaml` now sets `sysctls` on the worker host: no System V IPC, and no port
  below 1024 for workers. If you run the worker host with your own Compose file, add the same
  `sysctls`.
- **Where it can, the worker host sets these limits itself.**
  It does so on Fly, and there it also turns `io_uring` off. It logs a warning for each limit that
  it cannot set.
- **The worker host closes every place that every user can write.**
  This now includes `/run/lock`, `/var/lock` and `/dev/mqueue`. At start, the host also finds any
  other such place, closes it and logs a warning. The image build stops if the image has such a
  place that the host does not know.
- **The worker host empties a worker's user before it gives the user to another worker.**
  This now includes the user's System V objects. If something stays, the host holds the user back
  and sweeps it again every 60 seconds. Before, it held the user back until the host restarted.

- **A bad message from a script's process fails only that run.**
  The worker now talks to each script's process on a pipe of its own, and it limits the size of each
  message. If a message is not in the form that Volvel's runner writes, that run fails. The worker
  goes on to the next run.
- **A run whose worker stops now fails at once.**
  If its script allows retries, the run is tried again. This is true for a worker that the control
  plane or a worker host starts. A run on a worker that you start yourself ends 30 seconds after the
  worker's last heartbeat.
- **A script's process is stopped 6 seconds after its run's time limit.**
  The worker also stops the processes that the script started. The time counts from the start of the
  process, and the worker stops it even when it sends nothing.
- **A worker that starts as root switches to the user that `VOLVEL_WORKER_USER` names.**
  A worker host or a control plane that runs as root starts each worker in this way. The worker then
  checks its user, and does not start if it still holds the root user, the root group or a
  capability. `VOLVEL_WORKER_USER` must name a user and a group other than root.
- **With `volvel-confine`, each script's process is confined too.**
  A worker host that uses `volvel-confine` starts each script's process through it. With Landlock
  ABI 6 or later, each process has a Landlock domain of its own, with the signal scope, inside its
  worker's.
- **Upgrade the instance before your standalone workers.**
  If a newer worker reports to an older instance, its run output is saved as empty.

- **A clone with Safety off needs more permissions.**
  Such a clone copies the secret values, connection credentials and data source passwords of the
  workspace. It now also needs `data_source:write` there, and `promotion:write` when it is a
  production workspace. A role that cloned with Safety off before can be refused now, so add these
  permissions to the role, or clone with Safety on.
- **A clone checks its permissions again when it starts copying.**
  If someone loses one of them while the clone waits its turn, the clone stops and names the
  permission. Nothing is copied.
- **A clone that fails gives its reason in plain words.**
  For an unexpected error, it shows "An unexpected error stopped it. The instance's log has the
  details." The error itself is in the instance's log.

- **SECURITY.md now describes the assistant and pipelines.** It says what the assistant sends to its
  model provider, and which changes wait for a person on a card. It says how the database keeps each
  workspace's rows to that workspace, and who writes the derived table of a model.
- **SECURITY.md now says how Volvel is tested for security.** It lists the checks that run on every
  pull request, and the tests for each of these controls. The security pages of the documentation
  say the same.
- **SECURITY.md says what happens to a security problem that Volvel finds to be real.** The problem
  gets a private security notice on GitHub. After a release with the fix is out, the notice is
  published. For now, it is published without a CVE ID.

- **The `volvel/volvel` and `volvel/worker` images now have Debian's security updates.** At each
  build, an image gets the security updates of its Debian base.
- **The images no longer contain `npm` or `npx`.** Volvel does not use them. If one of your scripts
  runs `npm` in a Volvel container, install the tools that it needs in an image of your own.

- **An import refuses a damaged list of contents with a reason.** This is a `manifest.json` that is
  not an object, or that has no list of files. The import gives its usual words, such as "The
  export's list of contents cannot be read.", and not an internal error.

- **A worker without a worker host keeps its bundle folder to its own user.**
  Only that user can read the folder. The worker does not use a folder that is a link, or a folder
  that another user owns.
- **Health check files are written directly, not through a link.**
  This is true for a worker without a worker host, and for the worker host itself.

- **A secret at the cut of a long message is now masked whole.**
  The control plane masks secret values in a failure's message and stack, and in the reason that a
  landing session was dropped. Then it cuts these texts to 8,000, 32,000 and 2,000 characters, as
  before. A worker now sends up to twice those lengths, so a secret across the cut is masked as one
  value.
- **Upgrade the control plane before the workers.**
  A control plane older than this release refuses a failure's message of more than 8,000 characters.
  An older worker works with this control plane.
- **Process mode is for tenants whose code you write.**
  With `MANAGED_WORKERS=process`, the control plane starts workers without the worker host's system
  call filter and firewall. The documentation and `deploy/fly/README.md` now say so.

### For tenant developers

- **Listing the API keys of a service account that is not in your tenant now answers 404.** Before,
  the list came back empty.
- **Resuming a model that is not paused now answers 404.** Before, the API answered 500. The
  console's **Resume** button calls this route: `DELETE …/models/pauses/<path>`.

- **The assistant now asks before it saves a script or a code model, also in Auto.** A worker runs
  the code of such a draft to read its input and output. The card now says so. In Auto, the
  assistant still saves other drafts without asking.
- **An assistant card now shows each value in full.** A long value shows 12 lines, and **Show all**
  shows the rest. The values in the card's sentence show as plain text, without formatting.
- **Undo in Auto deletes a draft that the assistant was the last to save.** If a person saved the
  draft after the assistant, Undo changes nothing and says so.

- **The assistant now masks a secret wherever the console does.** The console and the assistant mask
  each value of 8 characters or more that the workspace holds: its secrets, connection credentials
  and data source passwords. They mask it in every run, step, flow run and log line.
- **A secret that passes from one step to the next is masked too.** A script that did not ask
  for the secret can get its value from a step before it and pass it on. The value is masked there
  too.
- **A secret is masked in other forms too.** These forms are a URL, base64, hex, upper case, and
  JSON inside JSON.
- **The assistant masks a tool's answer before the model provider gets it.** It masks the answer by
  the values of the workspace that the tool read, before it sends the answer and before it keeps it.
  It also masks what the model writes, by the values of each workspace that a tool read in the
  conversation. You see these masked, and they are kept masked.
- **What was masked stays masked, also after you lose access to a workspace.** In a conversation
  from before this release, the earlier messages are masked by the values of every workspace in the
  tenant.
- **A secret that is a JSON object is also masked by its fields.** An example is the key file of a
  Google Cloud service account. Each text field of 8 characters or more is masked wherever it shows,
  and each line of 32 characters or more in a field. Fields that are the same in all key files, such
  as `type` and `token_uri`, are not masked. Another field that is also a common word or address is
  masked in all text.
- **If Volvel cannot read the secret values, it shows nothing in clear.** Volvel masks with the
  values of the last read, as long as the secrets did not change since then. If they changed, the
  request fails with the code `busy`. Try again after some seconds.
- **If the assistant made a change but cannot show its answer, it says that it made the change.**
- **The settings of a connection, a connection group member or a data source now have a size
  limit.** Settings over 32 levels deep, or with over 10,000 values, get a 400.
- **What you type is not masked.** The assistant shows it to you as you typed it, and sends it to
  the model provider as you typed it.
- **The assistant does not write `[redacted]` over a value.** It refuses a change that puts
  `[redacted]` in place of a value that it saw masked, and says why. Change that part in the editor.
- **Do it refuses a change whose input held a value that the assistant masked.** Text `[redacted]`
  that you or the model wrote goes through as written.
- **A tenant export masks the conversations with the assistant.** This includes the conversations
  from before this release. The export leaves out the model's reasoning.
- **On import, a change that the assistant proposed and that waited for you arrives expired.** Ask
  the assistant again.
- **The operations list masks a run's output summary in the same way.** This is true for the run of
  a script and for the run of a flow.
- **Masking does not find every form of a value:**
  - A value split over two log lines is not masked.
  - A value in another encoding, such as UTF-16, is not masked.
  - If a secret is also a common word, such as `postgres`, that word is masked in all text.
  - After you change a secret, its old value is no longer masked in output that was kept before the
    change.
  - A value longer than 16 KB is masked whole and line by line, but not in base64 or hex. A part of
    it that is not a whole line is not masked, such as a part of one long line.

- **Volvel now runs a query only as the text that it checked.** Volvel checks a query, then writes
  its SQL again to run it. It now reads that SQL again before it runs it. If the SQL does not give
  the same query, Volvel refuses the query.
- **Some names in a query must now be plain names.** These are the name of a `WITH` query, a window
  in `WINDOW` and `OVER`, a join, and an argument before `=>`. Write them with lower-case letters,
  digits and `_`, without quotes. Volvel refuses a name such as `"Recent loans"` there.
- **Other quoted names still work.** A column's `AS` name, for example, can still have spaces and
  capital letters in double quotes. A word of SQL in double quotes, such as `"select"`, is still a
  name in the places above. Most of the names that Volvel now refuses already failed at run time.
- **Write a type after `pg_catalog.` in lower case.** Volvel refuses `pg_catalog."INT4"`. Write
  `pg_catalog.int4` or `int`.
- **Filters and row counts now work for SQL that ends in a comment.** An example is SQL that ends
  with `-- by number`. A table's filters by column and its count of rows now work for that SQL. A
  model preview also counts the repeated keys of that SQL.

- **Other computers on your network can no longer reach `volvel dev`.** It listens on `127.0.0.1`
  and `::1`. The widget preview of `volvel dev --widgets` does the same. To open your app on another
  device, such as a phone, deploy the app.
- **`volvel dev` answers only requests for this computer, from its own pages.** It answers a request
  for `localhost`, `127.0.0.1` or `[::1]` at its port. It refuses a request for another host name,
  and a request that a page of another site sends. Open the app at the address that `volvel dev`
  shows.
- **`volvel dev` sends your token only to your instance.** It makes each call from the path and the
  query of the request. A request whose path names another address gets an error.
- **The pages of an app now call the API with a token of their own.** In `volvel dev`, the pages of
  an interface or of an app made of files get a token for this run. A deployed page of an app made
  of files also has its own token. For a call with this token, `volvel dev` sends your token to the
  instance, and for a call without it, it sends no token.
- **In your own `fetch` call, send the `Authorization` header that `appAuthorization()` gives.** The
  helpers of `@volvel/app` already send the token.
- **In `volvel dev`, a picture beside the docs pages is served as the instance serves it.** Its type
  comes from its file name, and a script in it does not run.

- **A docs app now holds only pictures.** The types are `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`,
  `.avif` and `.svg`. If a bundle gives a docs app another file, the upload is refused, and the
  error names the app and the file. `volvel build` already puts only pictures in a docs app.
- **A picture in a docs app is served by the type that its file name gives.** The type comes from
  the extension, not from the bundle. The picture is served in a sandbox at each address: the
  console's address, the apps address and a hostname that you registered. A page of your
  documentation shows it as before.

- **An idempotency key now belongs to the caller that sent it.** The same key from another person or
  API key starts its own run. The same key from the same caller still returns the first run. A
  webhook keeps the keys of its senders apart from the keys of other webhooks.
- **A run shows its idempotency key as the caller sent it.** The run API and
  `ctx.run.idempotencyKey` show it. A run that Volvel started, such as a flow step or a schedule,
  shows Volvel's own key, such as `flow:…` or `schedule:…`.
- **A key that starts with one of Volvel's own prefixes gets a 400 answer.** Volvel uses these
  prefixes, such as `flow:` and `schedule:`, for the runs that it starts. Any key without one of
  these prefixes is from a caller.
- **Two runs can now have the same `ctx.run.idempotencyKey`.** Two callers can send the same key. If
  a script gives the key to another system, and two callers can start the script, give that system
  `ctx.run.id`.
- **After the upgrade, a key that you sent before the upgrade starts a new run.** Runs from before
  this release keep their keys in the old form, without the caller. So Volvel does not find the
  earlier run.
- **Only a test run in a dev workspace lets you decide its approvals yourself.** A test run of a
  draft or of a local build in a dev workspace is a test run. A run of what is deployed is an
  ordinary run, also from `test-runs`, and its approvers decide its approvals. In a dev workspace, a
  person with `resource:write` can still test a deployed flow as a test run.
- **Outside a dev workspace, a test run of a flow starts only at its manual trigger.**
- **An Answer step can set fewer headers.** It can set `content-type`, `content-language`,
  `content-disposition`, `cache-control`, `etag`, `last-modified`, `expires`, `vary` and
  `retry-after`. It can set `location` only with a status from 300 to 399. It can also set headers
  whose names start with `x-`, except the headers of the server, such as `x-forwarded-for` and
  `x-flow-run`.
- **A flow does not set the headers that a proxy in front of Volvel acts on.** These are the names
  that start with `x-accel-`, `x-sendfile`, `x-lighttpd-`, `x-envoy-` or `x-litespeed-`.
- **A deploy refuses any other header, such as `link` and `set-cookie`.** In a flow deployed before
  this release, the Answer step fails on such a header. Remove the header from the step.
- **A rerun starts the script that ran.** If the script was renamed, a rerun on the active version
  starts it at its new path. It does not start another script that now has the old path.
- **A retry starts the flow that ran.** If the flow was renamed, a retry on the active version or on
  another version starts it at its new path. If that version has no such flow and another flow has
  the old path, the retry gets a 409 answer.
- **An approval link shows nothing to a person who can no longer decide.** The link page answers 403
  for a member who was suspended, who lost `approval:write`, or who is no longer an approver.
- **You can now type a header name or a status in an Answer step.** Before, the box put the chosen
  name back after the first letter. The other lists that search as you type, such as **Who** in
  **Give access**, are fixed too.
- **The status list of an Answer step now has the redirect statuses.** These are 301, 302, 303, 307
  and 308. When the status is not a redirect, the list of header names marks `location` "on a
  redirect only".

- **An email field accepts the same addresses as before.** A form now checks the length of an answer
  first. Then it checks the shape: no spaces, one `@`, and a `.` after it with text on both sides.

- **People outside a tenant get 404 from its list of access changes.**
  This is the same answer as for a tenant that does not exist.
  A caller who is not signed in gets 401. A member without `access:read` sees only the access changes that they asked for.
- **A person who leaves a tenant can no longer act on their own requests there.**
  When they list their promotion requests, or withdraw a promotion request or an access change that
  waits, they get 404. A suspended member gets 403 for the same requests.
- **A person reads their own runs and flow runs only while they belong to the tenant.**
  This includes the run event stream. A member who was removed gets 404. A suspended member gets 403.
- **An app that is open to anyone no longer makes a person part of its tenant.**
  A person with no other place in that tenant now gets 404 there, the same as for a tenant that does
  not exist. Before, they got 403.
- **An operator whose access grant is revoked or expired is no longer part of the tenant.**
  `GET /tenants/{t}/access/member/{id}` answers 404 for them.
- **Signing out without a session writes no audit entry.**
  `POST /tenants/{t}/end-user-auth/sign-out` ends the request's session of that tenant, and writes
  one `app_session.ended` entry to the audit log. A request without a session of that tenant gets
  204, and the audit log gets no entry.

- **A member's password link stops working when the member's account changes.**
  When the member joins another tenant or gets access at the instance, their unused password links
  end. If they still need a link, make a new one.
- **A link that the console showed to you works only while two rules hold.**
  The member belongs to your tenant alone, and you hold as much as they do. If a rule fails, the
  link says that it ran out. Make a new one.
- **When the instance sends no mail, an end user's link works only while its maker can still make it.**
  The console shows an invitation or a reset link to the person who made it. The link works while
  that person holds `end_user:write` in the tenant, and otherwise says that it ran out. Links that
  went by mail, and links that end users ask for themselves, do not change.
- **An end user's emailed link is not shown to staff.**
  When the instance sends mail, an invitation or a reset link goes to the end user only. The console
  says that the link was emailed, and the API answers `url: null` with `emailed: true`. When the
  instance sends no mail, you get the link to pass on, as before.
- **Only a link that went by mail proves an end user's email address.**
  A link that went by mail proves it, as before. A link that you pass on does not prove it.
- **A link that staff made before the upgrade no longer proves an address.**
  Before this release, staff saw an end user's invitation or reset link even when it was also
  emailed. After the upgrade, such a link that nobody used still works, but it does not prove the
  person's email address.

- **A promotion request goes only to the workspace that it names.**
  If the workspace that asked now links to another workspace, the decision is refused with 409 and
  nothing is deployed. Ask for the promotion again.
- **When you change where a workspace promotes to, its waiting requests are superseded.**
  The new link needs `deployment:read` in the workspace that it goes to.
- **Only people who can promote see what a promotion changes.**
  Other people see the version and the target workspace, and they can ask for the promotion. The
  preview of a request needs `promotion:write` in its workspace.
- **A promotion can name the version and the workspace that you checked.**
  Send the preview's `bundle.digest` as `digest`, and its `target.id` as `targetId`, to
  `POST …/promotions`. If the workspace deployed again after the check, or now links to another
  workspace, the promotion is refused with 409.
- **The console sends both values, and checks again after a 409.**
  The **Promote to** button sends `digest` and `targetId`. When it gets a 409, the console checks
  the promotion again, and shows the workspace and the version that are there now.
- **A direct promotion goes only to the workspace that was checked.**
  If the link changes while the promotion waits, the promotion is refused with 409 and nothing is
  deployed.
- **To copy a workspace, you need `deployment:read` in it.**
  The copy links to the workspace that it came from, so it needs the same permission as a new link.
- **A preview waits up to 5 seconds for a busy workspace.**
  A preview of a deploy or a promotion waits for a workspace that another change holds. After 5
  seconds, it is refused with `busy`, and the console says that the workspace is busy and shows
  **Check again**.
- **Each person can get 30 previews a minute.**
  This counts previews of deploys and promotions together.

- **`volvel pull` writes files only inside the repository.**
  It does not write a file whose path leads out of the repository, or out of the folder that you
  pull into. It also does not write through a link to a place outside them. It lists each such file
  with "is not a path inside the repository, so it was not written".
- **A deploy refuses a resource's file whose path is not a plain path in the repository.**
  The path in `source.file` starts at the root of the repository, with `/` between its folders. A
  path that starts with `/`, or that has an empty folder name, a `\` or a `:`, is refused. A name in
  the path cannot be `git~1` or start with `.`, as `..` and `.git` do.
- **A deploy also refuses a resource's file in `node_modules`, `dist` or `build`.**
  `volvel build` does not read these folders. A bundle that `volvel build` makes already follows all
  of these rules.
- **`entry` and `resources` in `volvel.yaml` must be paths inside the repository too.**
  A path that leads out with `..`, or that has a name that starts with `.`, is refused.
- **A resource whose file breaks these rules stays in the console's folder.**
  Such a file can come from an earlier deploy or from a tenant import. `volvel pull` and Git sync
  write the resource in the console's folder, and a deploy from the console keeps it there.
- **A secret value under a key such as `constructor` is now masked.**
  A schema can mark every value of an object as secret with `additionalProperties`. Then every key
  of the object is masked, also a key with the name of a built-in property of JavaScript objects.
  The run's texts mask the value too.

- **A time that the clocks skip now fires at the moment the clocks jump.**
  A schedule reads its cron line on the clock of its time zone. On the spring day in London, the
  clocks go from 01:00 to 02:00, so `15 1 * * *` in `Europe/London` now fires at 01:00 UTC. Before,
  it fired at 01:15 UTC.
- **A schedule's times stay in order when the clocks change.**
  A time that the clock shows twice fires once, the first time. A line whose hour is `*` fires each
  real hour. This is also true in zones whose clocks change by 30 minutes or by 2 hours, such as
  `Australia/Lord_Howe` and `Antarctica/Troll`.
- **A deploy checks a schedule for the coming year.**
  A deploy and the schedule preview refuse a cron line if the scheduler finds no next time at some
  point in the next year.
- **`H` in a cron line now keeps one value for each schedule.**
  Before, `H` took a new value each time the scheduler read the line. Now the value comes from the
  schedule's resource and its key, and it stays the same at each run and after each deploy. So two
  schedules with the same line usually run at different times.
- **A deploy checks `H` again when you change a schedule's key.**
  If `H` stands for a value that the line already has, such as `3` in `0 3,H * * *`, the deploy says
  so.
- **The value of `H` changes once, after you upgrade.**
  A schedule that you deployed before keeps its next time. After that run, it uses its new value and
  keeps it.

- **A data source's host is a host name or an IP address.**
  A path, such as `/var/run/postgresql`, is refused by the binding and by the worker. Volvel
  connects to a source over the network, not through a Unix socket.
- **Check the host of each data source binding before you upgrade.**
  A host that is not a host name or an IP address now fails a deploy of the binding and a read from
  the source. For example, a host with a space at the end fails. To fix it, edit the host so that it
  holds only the server's name or address, and deploy again.
- **A MySQL connection is closed if the server refuses its session settings.**
  The control plane sets each MySQL session to UTC and read-only, with a limit of 15 seconds for
  each statement. If the server refuses these settings, Volvel closes the connection and shows the
  error from the server. Before, Volvel used the connection without the settings.

- **A query refuses a field name after a value in brackets.**
  Volvel now refuses `(details).name` and `(x).lower` in a query. Write a column after its table,
  such as `l.id`, and read a JSON field with `->>`. For the fields of a function's rows, call the
  function in `FROM`, such as `jsonb_each(details) as e`, and use `e.key`.
- **A query names a column alone or after its table.**
  Volvel now refuses a column with a schema in front, such as `q.clinics.id`. It also refuses a
  table followed by the name of a function that a query cannot call, such as `l.pg_typeof`. To read
  a column with such a name, write the name without its table.
- **After a function in `FROM`, its name alone gives its value.**
  After `unnest(tags) as t`, write `t` for the value. To use a name after `t.`, name the columns, as
  in `unnest(tags) as t(tag)`, and then write `t.tag`. The columns `key` and `value` of `jsonb_each`
  and `jsonb_array_elements` still work.
- **`FROM` takes only a function call.**
  Volvel now refuses a value such as `cast('a' as text)` there.
- **A query refuses an operator with a schema in more places.**
  Volvel already refused `OPERATOR(public.+)` in an expression. Now it also refuses it in
  `ORDER BY … USING`, and before `ANY`, `ALL` or a subquery. `OPERATOR(pg_catalog.<)` and an
  operator without a schema still work.

- **A deploy checks a widget's settings as it checks every other schema.**
  It checks the `config` of a widget and its event payloads as it checks the input of a script. It
  refuses a pattern that RE2 does not run, and the problem gives its place, for example
  `/body/config/$defs/name/pattern`.
- **Each widget's settings are checked on their own.**
  Two widgets can give their `config` the same `$id`. Each page is checked against the settings of
  its own widget.
- **A widget whose settings cannot be checked shows a problem on the page.**
  A widget from an earlier deploy can have a pattern in its settings that RE2 does not run. A page
  that places the widget shows the problem at `/config`, and the check of the page does not fail.

- **The worker builds each call's address itself.**
  It builds it from the run's own address and the names in the call. It refuses a name that is
  empty, `.` or `..`, or that holds a control character. The calls of the SDK do not change.
- **A landing call names its session by its ID.**
  The worker refuses a landing call whose session is not an ID. It also refuses a chunk number or a
  first row that is not a whole number from 1.

- **A script on a managed worker cannot make a unix socket or use System V IPC.**
  `socket()` makes only IPv4, IPv6 and netlink routing sockets. A unix socket, a vsock socket or any
  other kind fails with `EACCES`, and so does `net.createServer().listen()` on a socket path.
- **Some other system calls fail on a managed worker too.**
  System V shared memory, message queues, semaphores and the kernel keyring fail with `EPERM`, and
  `io_uring` fails with `ENOSYS`. The other system calls that Docker refuses by default are refused
  on every platform, Fly included.
- **Pipes to a child process still work.**
  To reach a service, use TCP. To pass data to a child process, use its pipes.

- **A log line with values that JSON cannot hold is kept, with a note in their place.**
  A `BigInt` and an object that holds itself are examples. If the fields of a log line are not an
  object, they are kept as a note too. The run goes on.
- **A long log line is kept, cut.**
  The control plane keeps the first 8,000 characters of a message, as before. The worker sends at
  most 64 KB of a message. If the control plane refuses a line because of its size, the worker sends
  the line again, cut.
- **A worker sends log lines at each heartbeat, and also as soon as 512 KB of them wait.**
  It keeps up to 16 MB of lines that the control plane did not take. Past that, it drops the oldest
  lines first, and the run says how many lines it lost.
- **A script's process has at most 16 calls in progress.**
  A 17th call waits until one ends. The calls of the SDK wait in the same way.
- **A call with a body of more than 36 MB fails, and the run goes on.**
  The error says the size. A call with a body that JSON cannot write also fails, and the run goes
  on.
- **A script's process that sends its worker an unknown message fails its run.**
  Such a message is one that Volvel's runner, the code that starts your script, does not send. The
  run's error starts with "Its worker stopped the script: its process sent", and then says what was
  wrong. The calls of the SDK do not change.
- **A script cannot use `process.send` to talk to its worker.**
  The runner does not use Node's IPC channel. Use the context that the script is given.

- **The documentation now says how Volvel keeps the values that your own code gives back.** Volvel
  keeps them as they were given. These values are what a script returns and a file that a script
  writes. They are also what a flow passes between steps or puts in an approval's detail.
- **Do not return a secret from a script, and do not pass one between steps.** If you do, the secret
  is in plain text in the run, the flow's steps, the file and the tenant's export. The console masks
  it on its screens, but it stays in plain text where it is kept.

- **Volvel now refuses a JSON Schema whose check does not end, at save.** Such a schema checks the
  same value again before it goes into a property or an item, such as `{"$ref": "#"}` or `{"anyOf":
  [{"$ref": "#"}]}`. Volvel names the place in the schema. A schema that refers to itself through a
  property or an item, such as a tree, works as before.
- **A `$ref` must name a part of the same schema.** Volvel accepts `"#"`, `"#/$defs/<name>"`, and
  `"#<name>"` for an `$anchor`. Each of these can also start with the schema's own `$id`. When you
  save a schema, Volvel refuses a `$ref` to another document, or to a part that is not there.
- **Volvel also refuses `$dynamicRef`, `$recursiveRef`, and an `$id` below the top of a schema.** If
  a deployed schema uses a form that Volvel now refuses, a value checked against it gives a problem.
- **When a schema check cannot finish, you get a problem that names the field, not an error.** One
  cause is a value nested too deeply for a schema that refers to itself. Another cause is a schema
  in a deployed bundle that does not compile.
- **An expression can now read a name such as `valueOf` or `constructor`.** Every JavaScript object
  has these names, and before, the check of an expression stopped with an error on them. Now Volvel
  checks them like any other name, as a field or a step. If no such field or step is there, a
  problem says so.

- **`volvel tenant export` and the Export screen now say the same about secrets in an export.** Your
  script or flow can return a value, pass it between steps or write it into a file. The export holds
  that value as given, in plain text, also for a secret. Volvel masks the secret only where it shows
  the value. The command prints this in short lines, and the "Export a tenant" page explains each
  line.

- **A page filter named `constructor` now takes its default when it is not set.**
  Before, the page refused to read its data each time that this filter was not set.
- **A page reads each filter in its link by its own name.**
  A link with a name such as `?cf.__proto__=…` or `?f.constructor=…` is read like any other, and it
  changes no other filter. A table whose widget ID is `constructor` gets only the filters that were
  set for it.
- **A webhook form field named `__proto__` is now kept.**
  Before, the field was lost.
- **The flow check refuses `__proto__` as the name of a field in a step.**
  This is the name of a script step's input or of a Set step's value. The problem names the step.
  Give the field another name.
- **A schema property named `__proto__` keeps its place in the order of the fields.**

- **A Set step value with a backslash in its name now works in later steps.**
  For later steps, the console showed an expression such as `calc['a\b']`, and that expression did
  not find the value. Now the console shows `calc['a\\b']`.

- **A secret at the cut of a long message is now masked whole.**
  This is true for the message and the stack that your script fails with. It is also true for a log
  line so large that the worker cuts it and sends it again.

## 0.13.1, released 2026-12-15

### For operators

- **Events reads as a log, like Runs.** Each event has its own row, newest first. Events of one name are not put together. The **When** column gives the time to the second: `Today 09:14:07` is a time of today. Its tooltip gives how long ago.
- **Each event shows its data in the list.** A new **Data** column gives the first fields of the event's data on one line. For example, `pet Poppy · clinic northside` is the data of a visit. On a phone, the data is under the event's name.
- **You can narrow the Events list as you narrow Runs.** Search for a part of an event's name. Select a time window, a source, or **Started a run** or **Nothing listens**. In the panel of an event, **Show only** shows the events of that name or of that script. The address keeps the filters, so a reload or a saved view keeps them.
- **Runs gives the time to the second.** The **Started** column of Runs gives the time as Events does.

### For tenant developers

- **Data › Tables shows the title and the icon of a folder of derived tables.** A model makes a
  derived table, so the folder holds models and no tables. Before, the list showed only the
  folder's path, such as `revenue`. Now it shows the title from the folder's `folder.yaml`, as
  **Scripts** does. A folder that holds only models, with no derived table yet, is not shown on
  **Tables**.

- **Four lists use the same layout as Scripts.** Tables, Data sources, Connections and Variables fill the work area, and the search is in the toolbar. Select a row to see its details in a panel beside the list. The panel's main button opens the item's page, for example **Open table**.
- **Tables shows each table's own name in its folder.** The full path is in the name's tooltip, and the description is under the name. The **Who sees rows** column shows a short word, such as `Everyone` or `1 rule`. The **Derived** and **With rules** chips show only those tables.
- **A link with `?item=` on Connections opens the connection's details.** A link with `?setup=` still opens the form to set up the connection.

- **A row's inspector on a table's Rows tab closes again after Next or Previous.** Before, the
  inspector of a row that was not on the page shown stayed open: the × and Escape did nothing. Now
  they close it, and the address loses the row. If the row has edits that are not saved, the
  console asks first, as before.
- **A member or an end user opened from a link closes again.** This is for a person who is not on
  the first page of **Members** or **End users**. Before, the panel stayed open after **Close**.

- **Every folder list in the console works the same way.** Scripts, Flows, Tables, Data sources, Connections, Variables, Apps, App Builder, Dashboards, Extensions and the triggers on Operate use one shared list. App Builder, Dashboards and Extensions now fill the work area, as Scripts does.
- **A row in a folder steps in 22 px for each level, with a guide line for each folder above it.** The row shows its own name, such as `book`. A folder row shows its title and its path, such as **Alerts** `alerts`. The next column says what the folder holds, such as `2 scripts · 1 draft`.
- **A folder opens and closes with motion.** It opens over 180 ms, and its rows fade in one after the other. It closes over 140 ms. If your system asks for reduced motion, folders open and close at once.
- **Each list has Your order | A–Z, and one button for every folder.** If a folder is closed, the button says **Expand all**. If all folders are open, it says **Collapse all**. **A–Z** sorts each folder by name, folders first. It changes your view only, and the console keeps your choice.
- **Alt and a click open or close a folder and every folder in it.** The console keeps the open folders of each list until you close the browser tab.
- **In a dev workspace, you can move a row in Your order.** Drag the row's handle, or press Alt and the up or down arrow. The console saves the new `order:` of the folder as a draft of its `folder.yaml`.
- **A row's drag handle and ⋯ show when you point at the row or move the focus to it.** The ⋯ that each folder showed all the time is gone. On Scripts, **Uses** shows the tables and connections as chips. Screen readers hear the list as a tree, and the folder buttons are not Tab stops.

- **A folder's ⋯ has fewer actions.** It has **Open folder**, the kind's **New … in** and the folder's title, such as **New script in Billing**, then **Edit folder…** and **Move or rename…**. **Delete folder…** comes last, in red. A line under each action says more: under **Delete folder…**, what is in the folder, such as "3 scripts, 1 flow".
- **Edit folder… opens a panel at the side, and the list stays in view.** The panel changes the folder's title, description, icon and order. **Save** saves them as one draft of the folder's `folder.yaml`. **Edit details…**, **Edit icon…** and **Remove title and description** are gone. To delete the file, clear the title, the description and the icon, then press **Save**.
- **The order in the panel has a tab for each kind, such as Scripts 3.** The panel opens on the tab of the list that you came from. A kind's tab orders only that kind, and the other names in the folder's `order:` keep their places. **All** orders the whole list. **Sort A–Z** sorts the tab by name.
- **Move… and Rename… are one action, Move or rename….** It opens the same dialog, which asks for the new place and the new name.

- **The buttons of a row show when you point at the row or move the focus to it.** This is on every list of the console. On App Builder, a row shows **Open**, **Rename** and a ⋯ menu that holds **Delete draft**. If the repository manages an app, **Rename** is off, and its tooltip says why. A button that a row needs first stays in view: **Set** on Variables, **Set up** on Connections and **Connect** on Data sources. On a phone or a touch screen, the buttons are always in view.
- **An action that deletes, removes, revokes or ends is in the ⋯ menu of its row.** Examples are **Delete** on Secrets and Files, **Revoke** on API keys, and **End** on Sessions. Other examples are **End access** on Operator access, **Remove** on Operators, and **Disable** on All members. **Remove from here** and **Use default** are there too.
- **In a folder list, the buttons of a row are not Tab stops.** Use the arrow keys to move to the buttons. The left and right arrows move from one button to the next.
- **App Builder shows more about each app in less room.** The **App** column shows the name of the app in code letters, with its title under it and a **Draft** mark. **Pages** says `4 pages · 4 tables`, or `1 page · reads appointments` for an app that reads one table. **State** says the version, such as `v1`, or **Not published**.
- **Variables shows a default value with the word "default" after it.** For a value of several lines, the list shows the first line. The tooltip and the **Set** drawer show the full value.
- **Flows says a schedule as a sentence.** **Started by** says "Mondays at 09:00", not `0 9 * * 1`, in the words of the Pipelines screen. A second way to start a flow follows it: "and by hand".
- **Data sources, Connections and Variables have filter chips.** Data sources has **Not set up**, **Failing** and **Breaks an extract**. Connections has **Not set up**, **Failing** and **Needs reconnecting**. Variables has **Set here** and **Uses default**. Each chip shows its count.

- **A resized column in a console table moves only the edge that you drag.** Before, when you
  resized a column in the middle, the columns on its left changed width too. Now the columns on
  its left keep their widths, and the columns on its right move with the edge. If the columns get
  wider than the table, the table scrolls sideways. If they get narrower, the empty space is at the
  right end of the table. The arrow keys on a column's edge, and a double click to fit the column,
  work the same way. **Reset widths** gives every column its default width again. This is the same
  in a model's columns.

- **A long suggested answer wraps in its button.** The assistant's question card shows a button for each suggested answer. Before, a long answer stayed on one line and went past the edge of the card in the Help panel. Now the button keeps to the width of the card and gets taller. In a narrow card, **Answer** goes under the field, so the field shows all of its placeholder. The note under the card now says "Select one, or write your own."

- **Pipelines uses the same folder list as Scripts and Flows.** Each pipeline is a folder row, and its models are rows in it. A pipeline's row gives what it is for and its models, with a dot for each status. It also gives what starts it, its last and next run, and where it lives. **Open** opens the pipeline's page.
- **A pipeline opens and closes as every folder does.** Click its row, or use the arrow keys. **Expand all** and **Collapse all** work on every pipeline. With **Your order** and **A–Z**, you set the order of the list for yourself. After a reload, the closed pipelines stay closed.
- **Saved queries on Queries use the same folder list.** The editor and the rows stay beside the list. A query in a folder shows its own name. **Your order**, **A–Z** and **Expand all** are over the list.
- **A folder's title keeps its words whole in a narrow list.** This is true in every list, also on a phone. When the room is small, the folder's path is cut first, and the folder's **⋯** goes under its title. A word that is wider than the whole column ends with "…". Before, at a phone's width, a title such as **Billing** was broken in the middle of the word.

- **On a phone, the cells of Secrets no longer break inside a word.** The **Used by** and
  **Last set** columns are hidden on a narrow screen. What they say is under the secret's name. A
  long name wraps after an underscore.
- **In the console's lists, a long name or path wraps at a mark, not in the middle of a word.**
  The marks are `/`, `_`, `@`, `.` and `-`. This applies to the emails and role keys on
  **Members & access › Access**, to **Used by**, and to an app's address on **App Builder**. On a
  wider screen, when there is room, a column is at least as wide as its longest word.
- **A list's column of row actions is as wide as its buttons.** A column with only a ⋯ takes
  the width of the ⋯, on a phone too, and the other columns get the rest of the row. When you
  point at a row, its buttons show, and they do not make the row taller. On **Members & access › Access**,
  the **In the repository** tag is under the name.

- **On Variables, the Set and Change buttons start at the same place in every row.** This is
  the same on Connections for **Set up** and on Data sources for **Connect**. A row's ⋯ is at
  the end of the row in every row.
- **A folder row is as tall as its text.** A folder's ⋯ shows over the end of the row's first
  line, as you point at the row or move to it with the keyboard. Before, a ⋯ without room went to a
  second line, and the hidden ⋯ left that line empty. On a touch screen the ⋯ is in view.
  If there is no room beside the title, it goes under the title. A folder that only a draft holds
  is now marked **Draft**, not **Draft, never deployed**.
- **While a page loads, a list's description does not show and then fold.** On your first
  visit to a list, the console first gets your settings from the server. Then the description
  shows. On a later visit, or after a reload, it stays behind the ⓘ beside the title.

## 0.13.0, released 2026-12-14

### For operators

- **After the upgrade, a run of a pipeline runs its sub-pipelines too.** A sub-pipeline is a folder
  of models inside a pipeline's folder. A retry of a run made before 0.13 also runs them, because
  a retry runs what the pipeline holds at the time of the retry. Tell the people who run pipelines
  by hand or from CI before you upgrade.

- **A folder's pause moves with the folder.** When a deploy moves every resource out of a folder,
  the folder's pause and the assistant's settings for the folder move to the new path.
- **A rollback to a version from before a move asks first.** It would put the moved resources back
  at their old paths. The console names how many, and the rollback goes on only when you select
  **Roll back**.

- **If a tenant's work writes during its deletion, the deletion no longer fails with a 500
  error.** Before, the deletion and the instance's write of figures, once a minute, sometimes
  waited for each other. Postgres then stopped the deletion with "deadlock detected". Now the
  figures of a tenant that is being deleted wait for the next write.
- **A deletion that meets a write tries once more, then refuses with a 409 error.** The error
  says "Work in this tenant was still writing, so nothing was deleted. Try again in a minute."
  The deletion of a workspace does the same. Nothing is deleted, and you can send the request
  again.
- **A cancel of a pipeline run that ended a moment before answers with the run.** Before, it
  answered with a 500 error. The Fernhill example's `setup.mjs --reset` now cancels the
  tenant's pipeline runs too, before it deletes the tenant.

On a phone, more lists of the console are easy to read:

- **Git sync**, **Files that differ**: a long path goes onto a second line before it is cut. Point at a cut path to see all of it. Its tag stays at the end of the first line.
- **Git sync**, **Branches**: the name of each workspace has the width of the row. The branch is under the name.
- **Deploy**, **Versions** and **Not yet run here**: the version, its tags and its button are the first line. The message and the time are the second line, and the author is the third. On a wide screen, each version is one line, as before.

### For tenant developers

- **A folder can have a `folder.yaml`, which gives it a title, a description, an icon and an order.**
  The file is optional, and it is kept in the folder that it names, such as
  `platform/inventory/folder.yaml`. It is a resource of the new kind `folder`, and its path is
  `inventory/folder`. A deploy refuses a `folder.yaml` in a folder with nothing in it, and a
  `folder.yaml` at the top of `platform/`.
- **`folder.yaml` replaces `pipeline.yaml`.** In 0.13, `volvel build` and `volvel deploy` still
  read a `pipeline.yaml` as the folder's `folder.yaml`, and they show a warning. Run
  `volvel upgrade` to rename each `pipeline.yaml` to `folder.yaml`. It says how many files it
  renamed, and `volvel upgrade --dry-run` lists them first. A folder with both files is refused.
  From 0.14, a `pipeline.yaml` is refused.
- **No other resource can have a path that ends in `folder`.** That path is for a folder's file.
  A deploy refuses a query, a model or another resource at a path such as `reports/folder`.
  Give it another name before you upgrade.
- **The instance reads older bundles as before.**
  When the instance starts after the upgrade, it makes each deployed pipeline's file the
  `folder.yaml` of its folder. The console then works with no deploy first. A bundle from a 0.12
  CLI, a rollback and a promotion of an older version deploy a pipeline's file as the folder's
  `folder.yaml`. Drafts of a pipeline's file become drafts of its `folder.yaml`. `volvel pull` and
  git sync write `folder.yaml`, and the first push after the upgrade removes `pipeline.yaml` in the
  same commit.

- **`GET …/folders` gives the folders of a workspace, with their titles, for every kind.**
  A folder is a part of a path, such as `inventory` for `inventory/reorder`. Each folder in the
  answer has the title, the description, the icon and the order that its `folder.yaml` gives it.
  It also has the number of resources of each kind in it and under it, deployed and in drafts.
  Add `?kind=script,flow` to get only the folders that hold those kinds. Add `?drafts=true` to get
  the tree as it will be after you deploy your drafts.
- **`GET …/folders/<path>` gives one folder, with its sub-folders and its items in its order.**
  Each item has its kind, path, key and title. It also says which one manages it, the console or
  the repository, and what its draft changes. A folder that you moved answers at its old path for
  90 days, as a renamed resource does.
- **The answers show only what you can read.** A folder that holds nothing that you can read is
  not in the answer. The counts include only what you can read.
- **Each resource and each draft now has its `folder` and its `folderTitle`.** `GET …/resources`
  and the draft list give the folder that each one is in, and the title of that folder.

- **A docs folder says its title, description, icon and order in its `folder.yaml`.** The file is
  beside the folder's pages, such as `platform/docs/handbook/front-desk/folder.yaml`. The order of
  the pages is now `order:` in that file. Before 0.13, the folder's `index.md` said these, and the
  order was `pages:`.
- **An `index.md` can leave out its title.** Then it takes the title and the description of its
  folder's `folder.yaml`. A title that the page gives stays on the page. Any other page still needs
  a title.
- **Run `volvel upgrade` to move what each `index.md` says of its folder.** It moves `pages:`,
  `icon:`, the title and the description into the `folder.yaml` beside it, and says how many
  folders it moved. If the `folder.yaml` already has another title or description, the page keeps
  its own. `volvel upgrade --dry-run` lists the files first.
- **In 0.13, an `index.md` with `pages:` or `icon:` still orders and marks its folder, with a
  warning.** If the folder has a `folder.yaml`, the build reads the order and the icon from that
  file only. `volvel build`, a deploy and the page editor show the warning. For example:
  "handbook/index.md says pages:. Folder order is now in handbook/folder.yaml. Run volvel upgrade
  to move it."
- **The warning for a name the order does not find is now `order_unknown`.** It was
  `pages_unknown`. It names the `folder.yaml` that lists the name.
- **The Documentation screen writes each folder's `folder.yaml`.** The tree shows a folder by the
  title in its file. A drag, a rename or a delete writes the new order in the file. If the folder's
  `index.md` still says `pages:` or `icon:`, the same change moves them into the file. **New
  folder** saves the folder's `folder.yaml` with its title, and an empty `index.md`. A folder's
  menu has **Edit icon…**, which saves the icon in its `folder.yaml`.

- **A run of a pipeline now runs its sub-pipelines too.** For example, `revenue/forecast` is a
  sub-pipeline of `revenue`. A run of `revenue` runs every deployed model in `revenue` and in each
  folder under it, in one pipeline run. The models run in the order they read each other, across
  all of the folders. Before 0.13, the run took only the models directly in the folder.
- **A retry of an older run of a pipeline runs its sub-pipelines too.** A run made before 0.13 ran
  only the models directly in its folder. Its retry now runs the sub-pipelines with them.
- **A folder whose models are all in folders under it is a pipeline.** `GET …/models/graph` and
  `GET …/models/status` list it. Each pipeline now says its `parent` and its `children`, and its
  `title` from its `folder.yaml`.
- **The status names the folder whose pause holds a model.** A model with `pausedBy: "folder"`
  has `pausedByFolder`, the path of the nearest paused folder above it. A pause of a pipeline
  holds its sub-pipelines. A sub-pipeline's own pause stays when its parent resumes.
- **The check of a run says each model's pipeline.** `POST …/models/run` with `check: true` gives
  each model its `pipeline` and `heldBy`, the pause that holds it. The plan's `pipelines` lists the
  pipelines of the run with their titles. The assistant's card for a run of a pipeline lists its
  models by pipeline and sub-pipeline.
- **The plan of a run and its page group the models by pipeline and sub-pipeline.** The plan of
  **Run the pipeline** lists the models in groups, with a count for each, and says which models a
  pause skips. Its button says how many models run, such as **Run 7 models**. The run's page
  groups the model runs in the same way, in the list and on the graph.
- **A parent pipeline's page shows each sub-pipeline as a group that opens.** The group shows the
  sub-pipeline's title, its number of models and its worst status. It opens in place, in the
  graph and in the list. A sub-pipeline whose parent is paused says "Paused with its parent", with
  a link to the parent.
- **Lineage puts each sub-pipeline's lane under its parent's.** The lane shows the parent's title
  before its own, such as "Revenue › Forecast".

- **The lists of each kind show the workspace's folders.** A folder is a part of a path: the
  script `inventory/check` is in the folder `inventory`. Each folder is a row, with its title, its
  path and how many items it holds. These lists show folders: Flows, Scripts, App Builder, Apps,
  Extensions, Tables, Queries, Data sources, Dashboards, Connections, Variables and Triggers. A
  folder that holds nothing of the list's kind is not shown. The items in no folder come last.
- **A folder opens and closes in place.** The folders are open at first. Click a folder's row to
  close it, or use the arrow keys: Right opens a folder, and Left closes it or goes to the folder
  above it. The address keeps the closed folders, so a reload or Back keeps them.
- **A search finds an item by the title of its folder too.** The list shows what the search finds
  in its folders, opened. Clear the search to see the folders as they were.
- **A folder's ⋯ menu has Open folder and New … here.** New … here starts a new item with the
  folder's path, such as **New script here**.
- **Pipelines shows sub-pipelines inside their parents.** A sub-pipeline is a row inside its
  parent's row, after the parent's models. Open the parent to see it. A pipeline with a title in
  its `folder.yaml` shows the title, with its path beside it.

- **You can move or rename a folder in the console, with everything in it.**
  On a pipeline's page, open **⋯** and select **Rename** or **Move**. On **All resources**, select
  **Move a folder**. Before anything is saved, the dialog shows what moves, what names a moved path,
  and which lines of the repository's code to change. The move is one set of drafts, and one
  deploy makes it. Each resource keeps its key and its history, and its old path works for 90 days.
- **A move changes at most 500 things.** A bigger move is refused, and the dialog says how many
  changes it needs. A move is also refused when a resource is already at a new path, or when a
  draft deletes a resource in the folder.
- **On the Deploy screen, a moved folder is one group.** Its resources are under it, each as a
  rename. **Delete drafts** on the group deletes the whole move. **Old paths** on **All resources**
  has a chip for each moved folder.
- **A resource that your TypeScript defines moves with its folder, and stays the repository's.**
  `volvel pull` lists each line of code that says an old path, and what to write:
  `path: "<new path>", key: "<key>"`. Until the code says the new path, `volvel deploy` is refused
  with the code `moved_back`, so that it does not move the resource back. To put a resource back at
  its old path, deploy with `--allow-move <old path>`.

- **All resources is now the page of a folder.** The top of the workspace is at `resources`, and a
  folder is at `resources/f/<folder>`, such as `resources/f/inventory`. The page shows the
  folder's title, path and description, its sub-folders, and then its resources in one group for
  each kind. The search looks through the folder at any depth. The search and the kind filter stay
  in the address.
- **New starts things in the open folder.** **New** offers **Folder** first, then each kind that
  the console makes, and **Page** for a page of documentation. A new folder is a draft until you
  add something to it and deploy.
- **What a draft deletes or moves stays on the folder page, marked.** A sub-folder or a resource
  shows "Removing", or "Moving to" and its new path, in the words of the Deploy screen.
- **You can pin a folder in the palette.** On a folder's page, press Ctrl+K and select
  **Pin to the palette**.
- **A folder's ⋯ has the same actions everywhere.** On the folder page and in the folder tree of
  each kind's screen and in **Saved queries**, it offers **Edit details…**, **Edit icon…**,
  **Move…** and **Rename…**. **Open folder** on a kind's screen opens the folder page.
- **You can remove a folder's title and description.** Select **Remove title and description**.
  The folder's `folder.yaml` is deleted when you deploy, and what is in the folder stays.
- **You can delete a folder and everything in it.** Select **Delete folder and everything in it…**.
  The dialog lists each resource first, and you type the folder's path to confirm. It saves one
  set of drafts. A resource that your TypeScript defines stays, and the dialog says to delete it
  in the repository.
- **On the Deploy screen, a deleted folder is one group.** Its resources are under it.
  **Delete N drafts** on the group deletes all of its drafts, and each resource stays as it is
  deployed.
- **`GET …/folders/` answers the top of the workspace**, and `?deep=true` lists what is under a
  folder at any depth.

- **Search and the command palette find folders by their titles.** A folder's title comes from its
  `folder.yaml`. Search finds the folder first, then what is in it. A result shows its title, and
  its path beside it in code type. A resource in a folder says the folder's title first: "In
  Inventory". Select a folder to open its folder page.
- **The palette keeps a folder in Recent, and you can pin a folder.** When nothing matches, the
  palette says so and offers **Search All resources** for the same words.
- **The breadcrumb shows each folder by its title.** It is between the section and the page. Each
  folder is a link: to the folder page, to the pipeline's page in **Pipelines**, or to the
  section's list or its tree of pages, opened at that folder. Hold the pointer over a folder to
  see its path. A long trail shows the first item and the last two, and **…** opens a menu of the
  rest. On a narrow screen, the trail is one link back, to the folder or to the section.
- **A pipeline's page shows the pipeline's title, with its path beside it.**
- **The AI assistant knows your folders.** `list_resources` lists the folders with their titles,
  and gives the folder of each resource. Its `query` also matches a folder's title. The assistant
  says a folder by its title and its path: Inventory (`inventory`). It can draft a folder's file,
  with a title, a description, an icon and an order. It does not move a folder. It tells you to
  move the folder on its folder page.
- **`GET …/search` returns folders and titles.** A folder has the kind `folder`, and its `ref` is
  its path. Each resource and folder has `path`, `folder` and `folderTitle`. Its `title` is its own
  title. Without a title, `title` is its path. Its `hint` starts with the folder's title, "In
  Inventory". `GET /me/recent-items` keeps a folder and gives each item's `path`.

- **The documentation says how to organize a workspace in folders.** A new guide makes a folder,
  gives it a title, a description, an icon and an order, and puts resources in it. Each step is
  given for the console and for the repository.
- **The documentation says how to move a folder that holds scripts from TypeScript.** The console
  moves the folder. Then `volvel pull` lists each line of your code that says an old path, with
  the path and the key to write there. The Folders page now says what a move does.
- **The screen pages say what the folders add.** All resources shows the folder's page. Pipelines,
  a pipeline's page and lineage show a pipeline's title from its `folder.yaml`. Each screen that
  lists resources in folders says what the folder's **⋯** holds.

- **Delete on a pipeline or a page that is only renamed in a draft deletes the draft.**
  Before, it said that the resource was not found. Now the draft is deleted, and the pipeline or
  the page keeps the path that it is deployed at. A copy of each draft stays in its history. The
  dialog says this before you select **Delete**. To delete the deployed one, open it at its
  deployed path and delete it there.
- **A draft that deletes a resource at a path where nothing is deployed is refused with a reason.**
  `PUT …/drafts/<path>` with `deleted: true` answers 409, and says which deployed path the draft
  renames. `POST …/drafts/batch` deletes the draft there. A second draft of a renamed resource at
  its deployed path is refused in the same way. The assistant's `delete_resource` says the same.

- **Reset widths is on the left of a list's toolbar in the console.** After you change the width of
  a column, it shows before the search and the filters. Before, it was under the list, on the
  right, and on a long list you had to scroll to find it. A list with no toolbar shows it on a
  line above the headings. The columns of a model show it there too.

- **A button that shows only an icon has no outline at rest.** Examples are the ⋯ menus,
  **Close** (✕), copy, the panel toggles and the row actions. This is true in the console and in
  the actions of an app. When you point at the button, when its menu is open, or when it is on,
  it shows its outline. A button with words keeps its outline. In Windows high contrast mode,
  every button has an outline.
- **`IconButton` in `@volvel/ui` draws an icon-only button.** Its `label` is required. The label
  is the name of the button for a screen reader, and its tooltip. For the trigger of a menu, use
  `iconClassesOf()`. It gives the same look.

- **A table heading's filter and ⋯ menu no longer cover the column's name or its ⓘ.** In an app
  table, the two buttons now have their own room after the ⓘ. When they show, the heading does not
  move. In a column of numbers, they are at the start of the heading. They have the look of the
  other icon-only buttons: no outline until you point at them.

- **A picture in the documentation opens the same way each time.** Before, a picture that was opened a second time moved up and to the side. The close button and the words under the picture did not show. Now each press shows the whole picture in the middle of the window, with the close button and its words. This fix is in Volvel's `/docs` and in each docs app.
- **The page behind an open picture does not scroll.** The closed picture goes back to the place of the small picture.

- **A backfill of a pipeline now covers its sub-pipelines, as a run of it does.** A sub-pipeline is
  a folder of models inside a pipeline's folder. The backfill is one pipeline run, cut into the
  slices of its range. Each model that reads by a timestamp or a date runs each slice. Each other
  model runs once, after the last slice of what it reads. A model of a paused sub-pipeline is
  skipped.
- **`POST …/models/run` takes `pipeline` with `range`.** Before 0.13, a pipeline with a range was
  refused. A pipeline with no model that reads by a timestamp or a date is still refused, in
  words. A retry of the backfill keeps its range.
- **`volvel run --pipeline <path> --from <day> --until <day>` backfills a pipeline.** Its output
  names the sub-pipelines that the run covers, as the output of `volvel run --pipeline` now does.
  `--check` names them too.
- **Backfill… on a pipeline's page backfills the whole pipeline.** Before 0.13, it backfilled the
  first model of the pipeline and the models that read it. Now **What it will do** lists every
  model, grouped by pipeline and sub-pipeline, with a count for each, and says which models a
  pause skips. The run's page says "Asked for a backfill of the pipeline revenue and its
  sub-pipelines", with the range.
- **The assistant can backfill a pipeline.** Its card names the sub-pipelines, the slices, the
  models that a pause skips, and the models of each pipeline.

- **You select a docs folder's icon from the icons a site can draw.** On the Documentation screen,
  **Edit icon…** in a folder's menu opens a grid of the icons, each with its name. You can search by
  name, or select **No icon**. **Save** writes the icon in the folder's `folder.yaml` as a draft.
  The tree shows the folder with its icon. A site draws the icon of each folder directly in its own
  folder: on its home page and in its menu of collections. For any other folder, the grid says that
  a docs site does not draw its icon.
- **A `folder.yaml` with an icon that a site cannot draw gets a warning.** `volvel build`, a deploy
  and the page editor of the folder's `index.md` show it. The warning names the nearest icon in the
  list, for example: "handbook/front-desk/folder.yaml says icon: lifebuoy. A docs site has no icon of
  that name, so it does not draw it. The nearest name is life-buoy." The site still builds, and
  shows the folder with its usual `book-open` icon.
- **The reference lists the names of the icons.** See "A folder's file" in the reference for
  documentation.

- **The console's help panel stays still while a picture in it is open.** Before, the help behind an open picture scrolled with the wheel or by touch. Now the wheel, touch, the keys and a scroll bar do not move it. Nothing moves to the side. After the picture closes, the help is at the same place. The docs sites use the same rule.
- **Escape closes the picture and leaves the help panel open.** Before, Escape closed the picture and the help panel together. Now the focus goes back to the small picture, and a second Escape closes the help panel.

- **A pull in Git sync does not move a folder back after the console moved it.** A resource that
  your TypeScript defines stays at its new path, because Git sync does not build code. A branch
  that still has the old paths gives nothing to a pull. The next push writes the files at the new
  paths. If a file at an old path also changed on the branch, the pull asks you to select a side.
  **Take branch** puts that one resource back at its old path.

- **On the graph of a pipeline run, each sub-pipeline's frame holds only its own models.** The
  graph puts the parent's models above or below the frame, and no card covers the frame's title.
  The models still run from left to right in the order they read each other. A line from a model
  outside the frame goes to the frame's edge. This is also true for a backfill, and for a run
  with sub-pipelines inside sub-pipelines.

- **A run of a whole pipeline is named by the pipeline, not by its first model.** The name is the
  title in the pipeline's `folder.yaml`, with the pipeline's path beside it, for example "Sales
  (sales)". A pipeline with no title is named by its path. A run of one model, or of models you
  select, keeps the name of its first model.
- **The same name is used in each place that names a run.** These places are the run's page, its
  breadcrumb, **Runs** and its panel, the **Runs** tab of a pipeline, the failure alerts, the
  assistant's card, `volvel run` and `volvel runs <id>`. A run keeps the title that its pipeline
  had at the start of the run. If you rename the pipeline later, the name of the earlier run does not
  change.
- **The search of Runs finds a run of a pipeline by the pipeline's title and path.** The API gives
  `pipelineTitle` on a pipeline run, and `pipeline` with `pipelineTitle` on each model run in
  `GET …/activity`.

- **A group of a pipeline counts its own models, and counts its sub-pipelines apart.** Before, the
  group of a parent pipeline also counted the models of its sub-pipelines. For example, `revenue`
  said "4 models" and its sub-pipeline `revenue/forecast` said "1 model", in a run of 4 models.
  Now `revenue` says "3 models and 1 sub-pipeline", and the groups add up to the run. The same
  words show in the run's confirmation, the run's page and its graph, and the backfill sheet. They
  also show on the sub-pipeline groups of a parent's page. The run's total, such as **Run 4
  models**, still counts every model.

- **A folder's icon from a docs site now shows on every screen that lists folders.**
  Before, an icon such as `credit-card` showed only on the folder's page. The folder rows of
  **Scripts**, **Flows**, **Triggers** and the other screens showed a plain folder, and so did the
  tree of **Saved queries**. Now these places use one rule. The **Documentation** tree shows only an
  icon that a docs site can draw.

- **A folder move writes the new path in every field that names a moved resource.** Before, the
  move did not change a flow step's `with` lists, such as the event of a `tell` step. The deploy
  of such a move was refused. The move now also changes these fields: the flows that a step may
  start (`allow`), the table of a form field (`x-row-of`), and the path in a widget's step that
  starts a flow or a script.
- **A move of a folder of pages changes the app that serves them.** An app's `docs` says the new
  folder.

- **After a folder moves in the console, `volvel pull` lists every line of your code that says an old path.**
  It lists the same lines as the move's review. A line can name a resource that your TypeScript
  defines, or a resource of the console, such as an event. If the pull keeps files, it lists the
  lines too.
- **`volvel pull` says when a file is at the old path of a moved resource.** It says
  `moved in the console to <new path>. Delete this file`. Run the pull again with `--force` to
  delete these files. If `--force` changes no kept file, the pull does not tell you to use it.
- **`volvel pull` does not keep the `folder.yaml` files of a docs folder.** Before, it listed them
  as `not in the console`.

- **A folder's move says what it changes in a resource outside the folder that your code defines.**
  The move keeps the path of that resource. It changes only the paths in it that name what moves.
  On **Deploy**, the row of that resource now says so. It does not say that the resource moves.
  The dialog of the move lists these resources under **Change the repository's code**. Write the
  new paths in your code too.

- **A pull in Git sync warns about an old `pipeline.yaml` or a `pages:` list, as `volvel deploy`
  does.** The warnings use the same words as the command line. While the branch has such a file,
  a notice on the Git sync screen lists the warnings, also after a reload. **History** keeps the
  warnings of each push and pull. To remove them, run `volvel upgrade` in the repository and
  commit the result.

- **You can move a page or a folder up and down on the Documentation tree with the keyboard.**
  Focus a row and press Alt+↑ or Alt+↓ (⌥↑ or ⌥↓ on a Mac). The row's ⋯ menu also has
  **Move up** and **Move down**, with the same keys beside them. Each move saves the same draft
  of the folder's `folder.yaml` that a drag saves, and the row keeps the focus. A top-level
  folder has no **Move up** or **Move down**, because the top level is in order by name.

- **In Git sync, Push counts a `pipeline.yaml` that a pull made a `folder.yaml`.** After a pull of
  a branch with an old `pipeline.yaml`, the workspace keeps the folder's file as `folder.yaml`.
  **Files that differ** listed the new and the old file, but the button said **Push 0 changes**
  and was turned off. Now the button counts each file that the list shows, and the
  push writes `folder.yaml` and removes `pipeline.yaml`.

- **On a phone, Git sync's History shows each message.** On a narrow screen, each row of
  **History** has two lines. The first line has the kind, the outcome, the commit and a tag such
  as **2 warnings**. The second line has the message and the time. A long message wraps to two
  lines before it is cut. On a wider screen, a row stays on one line.

- **A tree in the console is one stop of the Tab key.** Tab goes to the open row, or to the row
  that last had the focus. The arrow keys move between rows and open and close folders. A row's
  buttons are no longer stops of Tab. Press Shift+F10, or the menu key, to open a row's ⋯ menu.
  On a row with nothing to open, → goes to its buttons, and ← or Esc goes back to the row. This
  is the same in the Documentation tree and in **Saved queries** and the table browser on
  **Queries**.

- **The console writes the `folder.yaml` of a folder of pages beside its pages.** A folder that
  holds only pages keeps its file under the docs root, as `platform/docs/guide/folder.yaml`.
  Before, the console wrote it in the resource folder, as `platform/guide/folder.yaml`. That file
  still works. `volvel upgrade` moves it beside its pages, and the next push from Git sync moves
  it too.

## 0.12.4, released 2026-12-13

### For operators

- **0.12.4 holds everything that 0.12.3 lists, and you install 0.12.4.** The publish of 0.12.3 stopped before its packages were on npm and its images were on Docker Hub, so 0.12.3 was not released. Upgrade from 0.12.2 to 0.12.4. The notes of 0.12.3, under it in the changelog, say what changes. They all apply to 0.12.4.
- **The documentation's pictures show the 0.12.3 screens.** The pages for the script editor, a connector's editor and testing a script use the new layout and the new button words.

## 0.12.3, released 2026-12-13

### For operators

- **A reply of the assistant runs apart from the request that asked for it.** On a restart, each reply that is being written ends and keeps what it wrote. If an instance fails, its replies end about 30 seconds later, as soon as a page or a new message reads the chat. Decision 0029 describes this.

- **A switch's knob sits in the middle of its track.** Before, the knob sat near the top of the track. Each switch now lines up with the first line of its label. A hint under the label does not move it. You see this in **When it runs**, in a pipeline's **Pause**, in the assistant's **Auto** and in a form's **Required**.

- **Buttons look like buttons.** Before, some buttons looked like plain words until you pointed at them, for example **New** on **Resources**. Now the lightest button has an outline. A menu button also shows an arrow. Icon buttons have the outline too, for example **Help** and the assistant in the top bar. Each outline is easy to see, on light and dark pages. A normal button has a darker outline than the lightest button. A button that you cannot use keeps its outline, but it is pale. Links in a sentence stay links.

- `GET …/runs` has a new filter, `of=drafts` or `of=deployed`. The list gives `scriptVersion` and `startedBy.name` for each run. The new route `GET …/runs/count` gives the number of runs and the number that failed, with the same `script` and `of` filters.

### For tenant developers

- **A closed chat no longer stops the assistant's reply.** The instance writes the reply, not the page. You can close the panel, reload the page, close the tab or go to the documentation. Back in the chat, you see the reply where it is, or in full. **New chat** no longer stops a reply.
- **A dot on the assistant button says that a reply is ready or waits for you.** If a reply ends in a chat that you do not see, the dot shows. The button's name says "a reply is ready" or "waiting for you". Press the button to open that chat. If the chat shows, the dot goes. A reload keeps the dot. The **Assistant** tab shows the same dot while the help shows. **Chats** marks each chat with a reply that is being written, ready or waiting.
- **Only Stop and the time limit end a reply early.** If the instance stops while it writes a reply, the reply says "Cut off: the instance stopped while it wrote this reply." You can still have two replies at once. A reply that no page shows also counts.

- **The deploy check shows that it is checking.** Before, the deploy review kept the last answer on screen while a new check ran. A slow check then looked like a refusal of the new choice. Now the panel shows "Checking 3 changes…" with a spinner, and the last answer under it, dimmed and named **Last check**. **Deploy** shows "Checking…" and waits for the new answer. A check that fails to run shows an error and **Try again**, not "cannot be deployed". The promotion preview, a promotion request and the app builder's **Publish** check work the same way.

- **A row of tabs that fits shows no scrollbar.** Before, such a row showed a small scroll arrow and a scrollbar. The model editor, a pipeline's page and an app's **Tabs** widget showed it. A narrow row of tabs still scrolls sideways, and it shows the open tab. The tabs in the documentation get the same fix.

- **A chart on a saved query can be a heatmap, a line or a pie.** Before, the chart's Display tab did not read the query's columns. So it grayed every chart type that needs a group, a date or a split. Now the columns of the query's result decide, as the columns of a table do. A result with two text columns before its numbers can be a heatmap, and a result that starts with a date can be a line. **Along the bottom** and **Up the side** offer the result's columns.

- **A table's readers filter it by a column.** A filter button is on each heading of a Table widget. Text is found with "contains". A number or a day takes a from and a to. A status takes one or more of its values. The filters narrow the rows that the page's filters leave, and the table's row rules still apply. The filters that are set are listed above the table. They are in the page's address, so a link shares them. When the rows come a page at a time, the instance filters every row, and "Showing 25 of" counts the rows that match.
- **A table's readers put its columns in another order.** A reader drags a heading, or uses **Move left** and **Move right** in its menu. Alt with an arrow key also moves a column. The instance keeps the order for each person who is signed in, an app's end users too. **Reset columns** goes back to your order. A column that you add later goes in its place in your order.
- **You can turn each off for one table.** The table's **Look** settings have **Viewers can filter by column** and **Viewers can rearrange columns**. Both are on, also for the tables you have now. In YAML and in `defineInterface`, write `filterByColumn: false` or `rearrangeColumns: false` in the table's `config`.
- **A widget view gets the filters too.** `RowsData` has `filterBy()`, `filtered`, `filteredOnServer` and `filtering`. A view in a frame gets them through a `filter` message. The widgets SDK reference describes them.

- **Status chips line up with their row.** Before, a chip such as Booked sat up to 3 pixels low in a table row. The chip also made its row a little taller. Now the words in the chip sit on the same line as the words beside them. The row keeps its height. Tables, lists, record details and the phone layout of a table get the fix.

- **A search in the console forgives a small typo.** The list searches, the pickers and the palette match each word as typed or spelled nearly so. For example, `invoce` finds `flows/invoice`. A result that matches as typed comes before a near spelling.
- **The searches of the API find near spellings too.** A list route that takes `search` returns the best matches first, and `nextCursor` pages through them in that order. The palette's search ranks its results the same way.

- **Scripts, Triggers and All resources have a search box.** Scripts are found by path and description. Triggers are found by name, by what they start and by kind. Resources are found by path, kind and key, and chips show one kind at a time.
- **Every list's search box works the same way.** The search is kept in the address, so a link or a reload keeps it. The `/` key puts the cursor in the box, and `Esc` empties it. While you type, the list says how many rows show, such as "12 of 48". If nothing matches, the list says so and offers **Clear**.

- **You can change the width of a column in the console's lists.** Each column heading has a handle on its right edge. Drag it, or move it with the arrow keys. A double click fits the column to its widest value. The console keeps the widths for you, for each list. **Reset widths** goes back to the widths the console chooses. A model's **Columns** tab has the same handles.
- **A list sizes its columns by what they hold.** A column with long values gets more room than an empty column. For example, **Path** on **Resources** is wider than **Key**. If a cell cuts a value, the keyboard focus on the cell shows the full value.

- **A `quiet` button has an outline.** `Button` with `variant="quiet"` now shows an outline in the `line-control` color. A normal button now has a darker outline, and a `danger` button has a full red outline. The menu button of an app widget, and the download button on a widget, also have an outline.

- **Set aside is now Delete draft.** On **Operate › Deploy**, the button on a draft is **Delete draft**. The button for the selected drafts is **Delete 3 drafts**, with the number of drafts. The confirmation says what happens: the resource goes back to its deployed version, and a new resource is not created. A copy of the draft stays in its history, under **History**.
- **The other places use the same words.** The assistant's card says "Draft deleted." A draft's history marks a deleted draft with **Deleted**. The API reason `set_aside` does not change.

- **On Deploy, the buttons for the selected drafts are over the list.** A bar at the top of the list has **Delete 3 drafts** and **Clear**. It also says how many drafts are selected. The bar stays in view while the list scrolls. On a phone, it is above the list.
- **The deploy panel says what Deploy takes.** With no draft selected, it deploys all of them. With some selected, the button says **Deploy 3 selected drafts**. The command palette uses the same words.

- **On Deploy, you can select all drafts, or all drafts of one kind.** The box **Select all 6** in the bar over the list selects every draft. Each heading has a box too, such as **Select all models**. It selects the drafts of that kind. When only some are selected, the box shows a dash. Then a click selects all of them.
- **A table's heading box shows a dash when only some rows are selected.** The console's tables and the tables in apps do this.

- **Buttons use one verb for one act.** A draft is deleted with **Delete draft**, not **Discard draft**. A resource is deleted with **Delete**, and a table is retired with **Retire table**. Changes that are not saved are dropped with **Discard changes**. An earlier version comes back with **Restore**, not **Bring back**.
- **Lists use Select.** A table's box is **Select all shown**, and its bar says "3 selected" with **Clear**. The data grid, the flow editor and the Deploy screen use the same word, such as **Select all models**.
- **Buttons that made a thing say Create.** For example, **Create app**, **Create token** and **Create a password reset link**.
- **Other buttons say what they do.** **Take out** is now **Remove from group**. **Go back to this** on an access change is now **Roll back to this**. **Look again** is now **Try again**.
- **A draft's earlier versions open from History.** The button on a Deploy row and on a table's draft was **Earlier**. It is now **History**.

- **Each field that holds code is now a code editor, with colors.** This applies to JSON, JSON Schema, XML and certificates in the console. One example is **What it carries, as JSON Schema** on an event. Others are a script's input schema, a flow's start and a `json` column in a row. **As JSON** in a form uses the editor too, for example in **Publish an event**. When the code has more than 3 lines, the editor shows line numbers. The editor marks a missing quote or bracket. The field grows with the code to 20 lines. Then it scrolls.
- **Beautify is in each JSON field.** Press **Beautify** or Shift+Alt+F to put each entry on its own line. Undo takes it back.
- **Tab indents the code.** To go to the next field, press Ctrl+M, then Tab. The editor says this while it has the focus.
- **If a variable's value opens as a JSON object or list, it shows as code.** Other values stay plain text.
- **Single sign-on shows the SAML metadata as XML, with colors.** The signing certificates use a monospaced font.
- **An app's forms do not load the code editor.** In an app, **As JSON** and a JSON field are a text box with a monospaced font. The app's script grows by about 1 KB.

- **The script editor keeps the code at the full height of the screen.** A thin bar over the code says the language and has buttons to wrap long lines and to search the code. The panel beside the code has four tabs: **Test**, **Settings**, **Problems** and **Runs**. Below 1024 px, the panel is under the code. Connectors and trigger sources use the same layout, with **Settings** and **Problems**.
- **The header says where the draft is.** It shows **Deployed**, the number of changes in the draft, and when the draft was last saved. While you type, the draft saves itself. So a saved script has no **Save draft** button. A new script still has **Save draft** for its first save.
- **Run draft and Deploy are in the header.** The **⋯** menu holds the other actions: rename or move the script, offer it to an agent, delete the draft and delete the script. Each item says what it does. To delete the script, you confirm first, and the question says what uses the script.
- **The Test tab keeps the input, Run draft and the result in one place.** **Fields** and **JSON** change only the input box. A menu beside **Run draft** sets which drafts the run is built with. **Save as a test input** keeps an input in this browser for the next time. The result shows the state, the time, the duration and the memory of the run, then the returned value or the log.

- **A script's settings read as sentences.** The **Settings** tab has six sections: **What it does**, **Input**, **What it can reach**, **How it runs**, **If it fails** and **In flows**. Each section shows what is set in one or two lines. Its pencil opens it in place, with **Done**. Each change goes to the draft at once.
- **The input says what it takes.** For example: "From the code: `reset_state` true/false, optional". If the input comes from the code, **Show schema** shows the schema. If you write the schema, the pencil opens it.
- **What a script can reach is one list.** The code calls some tables, connections, secrets and variables by name. These are first, under **Found in the code**, with what the code does with each. If the code uses one that is not selected, the section says so, and **Select what the code uses** adds it. The pencil opens one picker with a search and a filter by kind. It shows the rows of each table and the type of each connection.
- **A setting shows only when it applies.** If the script tries again, the wait between tries shows. Before that, it does not. A line says when the tries start, for example "It tries again about 0:30, 1:30 and 3:30 after the first try fails". The lane of **Run 1 at a time** is selected from the fields of the input, not typed.
- **In flows has a switch.** If the script is not a step, the section says so and has **Offer**. A new step gets a name from the path of the script.
- Connectors have **What it does** and **A connection's settings**. Trigger sources have **What it does**, **What it is handed**, **What it can reach** and **How it runs**.
- **The Settings tab of a script's own page has the same six sections.** A change there also goes to the draft at once. In production, or for a script that a repository holds, the sections are read only.

- **The Runs tab shows the version and who started each run.** Each row shows the result, the version, who started it, when, and how long it took. The version is **Draft** for a test run of the draft. For other runs, it is the version that was deployed at the start of the run, for example **v4**. **Started by** says **You**, the name of a person or a service account, the flow, a trigger, or **The API**.
- **Filter the runs.** Select **All**, **Drafts** or **Deployed**. The count beside the filter says how many runs there are and how many failed, for example "12 runs · 1 failed".
- **Select a run to see it in the tab.** The tab shows the run's input, what it returned and its log. **Run again with this input** puts the input in the **Test** tab. **Open the run** opens its full page.
- The list shows 20 runs. **Load more** shows the next 20. When a queued or running run ends, its row shows the result.
- On a script's own page, the runs list has the same columns.

## 0.12.2, released 2026-12-10

### For tenant developers

- **A pipeline can say what it is for.** Put a `pipeline.yaml` in the pipeline's folder, with a
  `description`: `platform/vetbase/pipeline.yaml` describes the pipeline `vetbase`. The console
  shows the description with the pipeline and edits it, and `volvel pull` writes it back to the
  same file. The file is optional: a folder of models without one is a pipeline, as before. A
  `pipeline.yaml` in a folder with no models, or with any key but `description`, is refused by
  `volvel build` and by the deploy. Its fields are on the pipeline kind's reference page.

- **A model's tests can be run on its preview before it is deployed, and an SQL test can be tried
  before it is added.** `POST …/models/preview` takes `tests`, in the shape a model's `tests`
  holds. Each test runs over the whole result of the SELECT, with `this` bound to it, and nothing
  is written. The answer says, for each test, whether it passed, how many rows break it, up to 20
  of them, and why a test could not be answered: the deploy's words for a test it would refuse,
  Postgres's words for SQL that fails, or that the preview reached the SQL time limit first. The
  preview reads the rows you can see, and a run of an incremental or partitioned model tests only
  its window, so the answer says `readAs: "caller"` and `scope: "whole_result"`. The assistant
  tries a model's tests the same way before it proposes the model.

- **A model's row rules can be checked as a person before they are deployed.** `POST
  …/models/check-as` takes a model, the rules you are about to deploy (or none, for the ones it
  has), and an end user (`as`) or a group (`asGroup`). It answers how many of the rows its last run
  built that person would see, of how many, and with `column` how many of that column's values:
  "1 of 3 clinics, 2 of 6 rows". The rules are compiled as a deploy compiles them, and rules the
  deploy would refuse are refused in its words, naming the rule. It needs `data_all:read`, as
  reading a table as someone does. A model that has never run answers `not_built`: run it once,
  then check.

- **A model's status lists its next runs, merged across its schedules.** `GET …/models/status`
  gives each model `nextRuns`, its next five runs in UTC: sorted, with a time two schedules share
  given once, and empty while it is paused. `nextRunAt` is unchanged, and is the first of them.
  `waitsForInputs` says the model also runs on the next change to what it reads.
- **The next runs of triggers you are still editing.** `POST …/models/next-runs` with a model's
  `triggers` (and `count`, at most 10) answers the times they would start it, worked out as the
  scheduler works them out. A cron the scheduler would refuse is a problem on that trigger, in the
  words a deploy uses, and the other schedules still give their times. Nothing is stored.

- **A data source's tables say about how many rows they hold, and how best to copy them.** The
  list of a source's tables, on its page and in the extract editor, says "About 3,207 rows", the
  table's key and its `updated_at` column. The count is the database's own estimate, never a
  count of the rows: a table the database has not counted yet says so. When a table has a key and
  an `updated_at` column (or `modified_at`, `last_modified`, `changed_at`, `updatedAt`, or one
  MySQL sets on update), copying it suits "only changed rows", and Volvel says why; otherwise
  "the whole table", saying what is missing. `volvel sources <path>` prints both, and `--json` and
  the API carry `rows`, `changes` and `suggestion`. For a source only workers reach, the counts are
  as of the worker's last read, and a worker from before 0.12.2 gives none.

- **A model can be run after what it reads, and a whole pipeline can be run at once.**
  `volvel run <model> --upstream` runs every model it reads, directly or not, extracts included,
  and then it, in one pipeline run. `volvel run --pipeline <folder>` runs every model of a
  pipeline in the order they read each other; a model it reads outside the folder is read as it
  is, and `--downstream` adds what reads the pipeline's models. `POST …/models/run` takes
  `upstream`, and `pipeline` in place of `model`. The assistant's `run` takes both, and Auto runs
  them without asking when each model is listed, or its folder is.
- **A run's check says which days each model will rewrite.** `volvel run … --check`, and `check`
  on `POST …/models/run`, give each incremental model's window, from its table's highest value
  less the lookback to now, worked out as the run works it out; a model that replaces its table
  says it rewrites it whole. A model with a run going says so, with that run.

- **Queries and the model editor share one table browser.** It lists the workspace's tables with
  their row counts, the tables pipelines build, the data sources and, on Queries, the saved
  queries. Type to find a table or a column; drag one into the SQL, or press Enter on it to put
  it at the cursor. The tables you open, the browser's width and the rows tab you chose are kept
  through a reload.
- **Queries is a workbench.** The tables are on the left, the SQL in the middle and the rows below
  it, in tabs: Rows, Columns, and Details for what a saved query is for and its parameters. The
  query's name has a pencil to rename it, and Remove is under the ⋯ menu.
- **The row limit is a chip.** `Limit 1,000 ▾` offers 100, 1,000 or the most a run may give, in
  place of the "Rows to return" and "Rows to preview" fields.
- `GET …/queries/schema` gives each table's `rows`, about how many it holds, to whoever may read
  the workspace's tables, and `mostRows`, the most rows one run may ask for.

- **Build › Pipelines opens a pipeline's models right under its row.** The chevron shows each
  model in the order they run, with what it does, what starts it ("Every day at 02:00", "After
  vetbase/visits"), its last run and its tests, and Edit. Only the rows below move. The open
  pipelines are kept in the address (`?open=vetbase,revenue`), so a reload or a shared link keeps
  them open. Each row says what starts the pipeline, its last run, its next run and where it lives
  (Repository, Console or Both, counting its `pipeline.yaml`). A search finds a pipeline by its
  name or description, and a model or table inside a pipeline, which it opens with the match
  marked. **Needs attention** keeps the pipelines with a model failing or behind.
- **New pipeline** asks for a name and what it is for, and saves a draft of its `pipeline.yaml`.
  The new pipeline opens in the list, with the way to add its first model.
- The console says "In the repository" and "In the console" with an icon, and never breaks the
  word inside the tag on a narrow screen.

- **Each pipeline has its own page**, at `pipelines/p/<pipeline>`. Open a pipeline from Build ›
  Pipelines or from Lineage to see what feeds it, its models in the order they run, and what uses
  the last of them, with its runs and its settings in tabs of their own. Choosing a model opens a panel with how it works, what it reads
  and what reads it, and its columns. Rename and remove a pipeline from its page, and pause it
  there: its settings say who paused it and when, or that the workspace's pause holds it.
- **Run says what each choice will do before you press it.** Under "Run this model" it says, for
  example, "Rewrites Dec 6 to now, about 40 rows"; under "Run the pipeline", "2 models,
  vetbase/visits first". A choice that would be refused says why, and a run already going is
  said and opened instead. Run is offered on a phone too.
- "Run from here to…" is no longer offered in the console: run a model with what reads it, or
  run the whole pipeline. `volvel run <model> --to <model>` and the API still take it.

- **Lineage shows each pipeline as a lane, with the tables it reads.** On **Pipelines**, choose
  **Lineage** beside the title: every pipeline is a lane in a fixed place, its models listed as
  chips with their status, and the tables and data sources it reads beside it. Opening a lane
  shows its models in place, as cards that say what each does and what starts it; the lanes
  below make room, and nothing else moves. The view you chose last is kept for you in each
  tenant, and it is in the address as `?view=lineage`. On a phone the list opens, with lineage
  a press away.
- **The workspace graph and its folder boxes are gone, and old links to it still open.** A link
  to `pipelines/graph?model=…` opens the model on its pipeline's page, one with `folder=` opens
  that pipeline, and any other opens lineage.

- **A new model starts from SQL, Code or Copy a table, and a name.** New model is a dialog over
  the page you are on. Opened from a pipeline, it starts in that pipeline, and its foot still
  offers the others, Not in a pipeline, and a new one. SQL starts in the editor on
  `select * from`, Code on TypeScript that yields one row, and how a model writes is set in the
  editor afterwards.
- **Copy a table lists the source's tables with their rows and picks the copy mode for you.** A
  table with a key and a column that says when a row changed copies only the changed rows, merged
  on its key; any other copies the whole table, and the dialog says why.
- **A query can be saved as a model.** On Queries, Save is a menu: Save query, or Save as a
  model…, which makes a model of the query's SQL in the pipeline that builds what it reads. The
  query stays as it is.

- **The model editor is a workbench, and its settings read as sentences.** The SQL sits in the
  same workbench as Queries, with Preview, Columns, Tests and Access as tabs under it. Beside it, a
  rail says how the model updates, when it runs, what it reads and what reads it, and who sees its
  rows, each in a sentence; its pencil opens that part's settings, whose foot names the keys of the
  file it writes. A model's description is edited where it is read, under its name. **Run** offers
  to run it alone, what it reads then it, or it and what reads it, and says what each run will
  rewrite before it starts. **Deploy draft** deploys this model's draft alone.
- **Changes are saved on their own.** The model editor has no Save button: each change is saved to
  the draft a moment later, the header says **Saving…**, and a save that fails says **Not saved**
  with **Retry**. ⌘S still saves at once.
- **Source is now File.** It shows the model's file with its path; a code model shows both of its
  files. An old `?view=source` link opens it.
- **One thin bar for what the repository owns.** The model, flow, query, dashboard, script,
  resource, table and app editors say it in one line, "Read-only. The repository owns this …",
  with **Take over…**, which asks first in three lines. A flow, a query, a dashboard or a resource
  the repository defines is now read only until it is taken over, instead of being taken over by
  the first save.

- **How a model updates its table is one choice of five.** In the model editor, the rail's
  **How it updates** sentence opens a popover beside it: **Rebuild the whole table**, **Add new
  rows**, **Rewrite recent days**, **Update rows by key** or **Keep every version**, with the
  details of the one you pick. A live line and a strip of this month's days say what the next
  run rewrites, from what the last run kept ("The next run rewrites Dec 6 to now: 2 days before
  the newest day it has, Dec 8."). **Store by** offers Nothing, Day, Week and Month, in UTC. The
  footer names the keys it writes; nothing is renamed in the file. A combination of keys the five
  options cannot say is shown as the file has it, "Set in the file".
- **Every page says a model's updates in the same words.** The rail, the pipelines list, a
  pipeline's page, a derived table's page, a run's page and the assistant's card now say "Rebuilds
  the whole table.", "Adds rows.", "Rewrites the last 2 days, by day, stored by month.", "Updates
  rows by day + clinic." or "Keeps every version by code.", in place of "Replaces all rows." and
  "Merges on day.".

- **When it runs is one popover.** The model editor's When it runs opens one popover in place of
  three settings. Its top line says what starts the model ("Runs every hour at :00 and weekdays at
  06:30, Pacific. Anyone can also press Run.") and lists the next runs, merged across its
  schedules, as you edit them. Each schedule reads as a sentence until you open it; ⋯ duplicates or
  removes it. One switch says whether a change to what it reads starts it, with how long it waits
  in minutes. "Call it stale after 2 hours without a good run" names where the workspace's alerts
  go, with a link to change it, or says that nobody is alerted yet. The keys are unchanged:
  `triggers` and `freshness`, as its footer says.
- **Schedules offer Every Month, and say Cron.** Wherever a schedule is set (a flow's schedule
  start, a schedule, a model), it is Every Hour, Day, Week, Month or Cron, with the days as
  buttons and a Weekdays shortcut. Time zones are listed with their names ("Pacific ·
  America/Los_Angeles"). A cron line on one day of the month, such as `0 6 1 * *`, now reads in
  words.

- **Everything about a model's column is on its row.** The model editor's Columns tab is a table
  with a row for each column: its type (from the SQL), what it holds (edited in the cell), how a
  row is shown (one choice across the rows, text columns only), whether rows are looked up fast
  by it, its tests and whether a rule of Access uses it. "4 of 5 described" says how many are
  described.
- **Look up fast is a checkbox per column.** It writes a one-column index in `indexes`. The key's
  columns are always indexed, and an index of several columns in the file is shown read only
  ("set in the file").
- **A column's tests are on its row too.** Its Not empty, Unique, One of and Points to tests show
  as chips with their last result, and **+ Test** on the row offers only the kinds that fit the
  column. They are the same tests as the Tests tab's.
- **A `uuid` column's type sets the table it points to** (`references`), from a menu that offers
  only tables a column may point to. A column the file still describes that the SQL no longer
  gives is struck through, with **Remove**.

- **A model's tests read as sentences, with their last result.** On the model editor's Tests tab,
  each test says what it holds ("`day` is never empty", "Each `day` + `clinic` appears once",
  "`clinic` is northside, riverside or hilltop") and how its last run went: passed, failed with
  how many rows broke it (and the rows), or not run yet. A run's page and a derived table's Tests
  say a test in the same words. A new test is picked from **+ Test** (Not empty, Unique, One of,
  Points to, SQL) and made in place, offered only the columns it fits; One of offers the values
  of the preview with their counts.
- **A test in SQL can be tried before you add it.** **Try it** runs it on the preview and says
  how many rows break it, or Postgres's error on its line. **Run tests on the preview** tries
  every test at once. Both read the rows you can see, over the whole result.
- **Tests the key already guarantees are pointed out.** A `unique` on exactly a merge's or a
  history's key says "the key already makes this true". It is still allowed.

- **A model's Access tab writes each row rule as a sentence, and you can check what a person
  would see before you deploy.** Who sees the rows is three cards: Anyone who can read data,
  Rules decide, or Only the all-rows permission. Each rule reads "A reader sees a row when its
  clinic is one of their groups", with the column, the comparison and what it compares with as
  blanks to pick; a column no rule can test is grayed with why. New rules can start from examples
  built from the table's columns. **Check as** a person or a group says what they would see by
  the rules on screen: "sees 1 of 3 clinics, 1,204 of 3,566 rows". A warning shows only when an
  input has rules this table would otherwise expose, with a button to start from them. A table's
  policy on Data uses the same cards and sentences.
- **A model's file can say that only the all-rows permission reads its table:** `rules: { type:
  rules, rules: [] }`. A table's policy still needs at least one rule.

- **Backfill picks straight from a grid of the table's partitions.** **Backfill…** opens a sheet
  with a row of months for each year (or a month of weeks, or a calendar of days, as the model is
  stored), each cell showing whether it has rows and which the last backfill wrote. Click, drag,
  Shift-click, or use the arrows and Space. Months, weeks and days are in UTC, and nothing you pick
  is widened. Before it starts, the sheet lists what each run will rewrite, one numbered line per
  month, week or day, oldest first, with about how many rows, then each model that reads it when
  you tick **Rebuild what reads it, after**. A cell chosen in a table's **Partitions** tab opens the
  same sheet with it picked, and the sheet works on a phone.
- `GET …/pipeline-runs` takes `backfill=true` to list only backfills.

- **Fernhill shows the redesigned pipelines.** Its `vetbase`, `revenue`, `practice` and `supplies`
  pipelines each have a `pipeline.yaml` that says what they are for. `revenue/daily_by_clinic`
  has every setting the model editor writes: a description, two schedules, stale after two hours,
  described columns, how a row is shown, an SQL test and a row rule. The seed takes `supplies`
  over in the console, so the list shows pipelines kept in both places.
- **The assistant says pipeline.** It no longer calls a pipeline a folder, and the Auto list in
  the assistant's settings says "Pipeline reports (2 models)". A link it gives to a model's
  columns, tests or row rules opens the model editor on that tab: the editor takes `?tab=columns`,
  `tests` or `access` in its address.
- **The documentation follows the redesign.** The model editor, a pipeline's page, Lineage and
  Backfill have new reference pages and pictures, and the how-to guides walk the console's
  popovers and tabs.

- **Picking two key columns quickly keeps both.** In a model's How it updates, picking a key
  column's chip no longer widens it and pushes the chips after it along (or onto the next line),
  so a second quick click lands on the chip it was aimed at: every chip shows the key icon, faint
  until it is picked. And each pick adds to the key as it is at that moment, so two picks made
  before the screen draws again both count.

- **Rules decide with no rule stays chosen on a model's Access tab.** Choosing Rules decide and
  keeping no rule writes the same `rules: []` as Only the all-rows permission, so the tab used to
  switch to Only the all-rows permission by itself when it opened again. Now the card stays chosen
  while you work, through other tabs, Undo and saves, and says that with no rule it is the same as
  Only the all-rows permission. After a reload the model opens on Only the all-rows permission,
  as the card told you.

- **A "Points to" test names the table's key, not always `id`.** On a model's Tests and Columns
  tabs, choosing the table a column points to fills in **By its column** with that table's key: a
  derived table's merge or history key, or a table's unique column of the same type as the column
  (a text `clinic` points to a unique `code`), and `id` for a uuid. **By its column** is picked
  from the table's columns, each key and unique column marked. A column that is not a key or
  unique is said before the test is added: a value may match more than one row. A model not
  deployed yet has no columns to pick from; its column is typed, as before. The Columns tab's
  `+ Test` now offers Points to on the same columns the Tests tab does: text and number columns
  too, not only uuid ones.
- `GET …/queries/schema` says which columns are unique (`unique: true`), and a derived table's
  `key` when its model merges or keeps a history.

- A column holds one test of each kind: one Not empty, one Unique of its own, one One of and one Points to. On a model's Columns tab, `+ Test` no longer offers a kind the column already has, and on the Tests tab a column that has one is not offered for another ("Not offered: clinic (it has a Points to test)"); a second one is refused in words that name the column. Change the test it has instead. A Unique on several columns is a test of its own and still may be added.
- A test's form lays its title out as one line of words at a phone's width, with the column it is on after it and Try it underneath, instead of squeezing the title into a narrow strip beside them.

- **The documentation of a query's parameters follows the Queries screen.** "Write and run a
  query" and the Queries reference say a parameter's name, type, label, default and "needed" are
  in the query's **Details** tab, under its `$1`, `$2`, as the screen shows them; the panel "What
  each parameter is" they named is gone. The picture of the extract editor shows the columns it
  copies again.

## 0.12.1, released 2026-12-08

### For operators

- **0.12.1 is the first 0.12 you can install, and it holds everything 0.12.0 lists.** Publishing
  0.12.0 stopped part way, before its packages were on npm and its worker image was on Docker Hub,
  so 0.12.0 was not released. Upgrade from 0.11 straight to 0.12.1, and read 0.12.0's notes in
  the changelog for what 0.12 changes: they all apply to 0.12.1.

### For tenant developers

- **A warning that a source change breaks an extract shows its links alike.** On a data source's
  page, "Open" for the source's table sat on a line of its own, underlined, while "Open" for the
  extract and the models it breaks sat on another line, not underlined. Every link of the warning
  is now an underlined link in one row that wraps on a narrow screen, in the extract and model
  editors and the pipeline graph too. On a phone, "What it breaks, and what to do" now takes the
  keyboard to the warning's first link.

## 0.12.0, released 2026-12-08

### For operators

- **Workers say which databases they read.** A worker now names, when it asks for work, the
  databases it can read data sources of, and a read of a source (an extract, or reading its tables)
  is given only to a worker that reads that database. A worker older than 0.12 says nothing and is
  given Postgres sources only, as before. The Workers page lists what each worker reads beside its
  version, and so does the new `volvel workers --tenant <slug>`. When workers of a pool are online
  and none of them reads a source's database, its reads wait, and the model run, the extract
  editor, the source's page and the Workers page say so: "No worker of the pool "clinic" reads SQL
  Server sources. Upgrade the worker to 0.12 or later."

- **The worker reads MySQL.** Workers of this version say they read `mysql`, and are given MySQL
  sources' extracts and table reads. A worker reaches the MySQL server's port (3306 unless the
  binding names another); a managed worker on a private address does so only inside
  `WORKER_SOURCE_ALLOW` on the worker host, or `EGRESS_ALLOW` for one beside the control plane.
  The instance itself reaches a MySQL source it lists rows of, through its egress guard. MySQL is
  always reached over TLS. A MySQL source may also be reached only by workers (`reach: workers`):
  its Test, health and tables then go through a worker of its pool that reads MySQL.

- **Workers read SQL Server.** A 0.12 worker names SQL Server among the databases it reads, and is
  given SQL Server reads; it loads SQL Server's driver only for them. A worker older than 0.12 is
  not given them, and the run says to upgrade it.
- **A SQL Server only your workers can reach is read through them.** Set up with **Reached by**:
  **Workers only** (and a pool, if not the default), its Test, health check and tables go through a
  worker of that pool, and Volvel itself never connects to it, as with PostgreSQL and MySQL.
- **Give the login read access only.** A login in `db_datareader` of the source's database is all
  an extract and the source's page need. Allowing snapshot isolation on the database
  (`ALLOW_SNAPSHOT_ISOLATION ON`) lets each extract read one moment of it.

- **The client secret and the certificate stay on the instance.** The control plane asks Entra for
  a token and gives a worker the token only. Each serve is audited as `data_source.served`, now
  with how the source signs in, never the token. A failed task's message is cleaned of the token.
- **The control plane reaches `login.microsoftonline.com` on port 443** for a source signed in to
  as a service principal, through its egress guard. Nothing needs opening, unless the instance's
  outbound traffic is filtered: then allow it. Only the public Azure cloud is reached.
- **Workers need nothing new on their network.** A worker signing in as its own Azure identity
  reaches its host's identity endpoint, as Azure gives it. The task's process is given only the
  token, never the host's identity settings.

- **A worker host opens a source only to the workers of its pool.** A managed worker is given
  only the addresses of the sources its pool reads, inside `WORKER_SOURCE_ALLOW`: a source read by
  another pool is no longer opened to it.
- **A worker keeps one slot for short reads.** A worker of more than one slot keeps one for
  reading a source's tables, testing a source and testing a connection, so a person's read never
  waits behind a long extract or script. Run workers of this release with this control plane: an
  older worker does not take the new reads, and a read waits for one that does.

- A worker of this release reads a source for a script; a worker of an earlier release asked to do
  so fails the read, saying to run a worker of the same release as the control plane.

- **A worker has its own image.** Each release publishes `volvel/worker` beside `volvel/volvel`, at
  the same version: the worker alone, running as `node`, with no control plane, console or
  documentation in it. `deploy/worker/compose.yaml` runs it, with your instance's address in
  `VOLVEL_URL` and the credential in a `worker-token` file readable by uid 1000; set
  `VOLVEL_VERSION` when your instance is at another version. `VOLVEL_IMAGE` is no longer read
  there: an `.env` that sets it can drop it. The command the Workers page shows when a credential
  is made now starts this image with `docker run`, so it runs on any machine with Docker. See
  "Run a standalone worker in another network".

- **`SOURCE_SCHEMA_READ_HOURS`** (default 6) sets how often the tables extracts copy are read
  again. Each read is one task per data source, on its workers, and two catalog statements on the
  source. Versions are kept for 400 days, and at least the last 20 of each table.

- **The Workers page lists each pool's data sources.** Each pool lists the data sources it reads,
  by workspace, each linking to its page, with "only through it" for a source only that pool's
  workers reach. A pool that reads data sources and has no worker online is marked, as a pool that
  runs scripts is. A pool a data source names that nobody made is shown, as one a script names is.
- **The queue says what its tasks are.** "Tasks for Volvel waiting too" counts them by kind:
  reads of data sources, reads of their tables, extracts, connection tests, schema reads and alerts.
- **The API says how many workers of a pool are online.** A data source binding's `workers` gains
  `count` and `managed`; a worker pool gains `sources`.

- **Fernhill reads a MySQL and a SQL Server.** The example's seed now makes VetSupply's catalog in
  MySQL, bound as `vetsupply`, and Riverside's lab in SQL Server, bound as `lab` and reached only by
  the clinic's worker, which the seed runs in Docker from the image `volvel/worker`. Their pipelines,
  written in the repository under `vetsupply/` and `lab/`, run with the others, and `lab` is
  backfilled through the worker. Start the dev stack's engines first:
  `docker compose -f deploy/compose/compose.dev.yaml --profile sources up -d mysql mssql`. Without
  MySQL, SQL Server or Docker, the seed says which it skipped and leaves those pipelines out of the
  deploy. `VETSUPPLY_ADMIN_URL`, `VETSUPPLY_FOR_INSTANCE`, `LAB_ADMIN_URL` and
  `FERNHILL_WORKER_IMAGE` point it elsewhere. See "Set up the Fernhill example".

- **Bind a client's database to a worker pool from a script.** With
  `volvel sources bind <path> --reach workers --pool <name>`, the source is read only by workers
  of that pool, read-only, and `volvel sources test` tells a CI job whether one of them reached it.

### For tenant developers

- **A data source says which database it is.** A data source's `connector` takes `postgres`,
  `mysql` or `sqlserver` (`connector: mysql` in its YAML file, or
  `defineDataSource({ connector: "mysql", … })`, which still means `postgres` when it is left
  out). Any other value is refused by `volvel build` and the deploy, naming the three. The
  console's editor of a data source has **What kind of database it is**.
- **Each kind is connected with its own settings.** Under **Data sources**, a MySQL source has no
  schema (its database is the schema) and is always encrypted, with a choice to check the server's
  certificate; a SQL Server source signs in with a SQL login, takes a schema (`dbo` when empty) and
  the instance's port, never an instance name. The port left empty is the kind's own: 5432, 3306
  or 1433. The API (`PUT …/data-source-bindings/<path>`) checks the settings against the kind and
  says which one in `connector`.
- **A source whose kind changes is set up again.** When a source's definition is deployed as
  another kind of database than it was connected for, its connection is not used until it is set
  up again, and the list says so. A dev workspace deploys it with a warning; a promotion, or a
  deploy to production, to a workspace that connected it as another kind is refused in words.
  A stored password is dropped when the kind changes, as when the host does.
- **Refusals name the choices.** A setting that must be one of a few values now says which, such
  as `must be one of "postgres", "mysql", "sqlserver"`.

- **MySQL data sources are read, read-only.** A `connector: mysql` source (MySQL 8.4 and later)
  is used as a Postgres source is, except that Volvel does not write to it: **Test**
  answers, its page lists its tables and views and pages, filters, sorts and searches their rows,
  a widget or a query input lists them, and the assistant lists, describes, reads and counts them.
  Add, Edit and Delete are not offered, and its page says why: "Volvel reads MySQL sources and does
  not write to them." The API refuses a write in the same words (`source_read_only`).
- **An extract copies a MySQL table** on the workspace's worker, in full, by watermark
  (`incremental: { by, lookback }`) or as a backfill of a range, each read at one moment (a
  consistent snapshot). Each MySQL type becomes a column by one map: `tinyint(1)` and `bit(1)` are
  booleans, `decimal` a number, `datetime` a time read as UTC unless `zones:` names its zone (by
  the same rule as Postgres on the days the clocks change), `timestamp` the moment MySQL keeps,
  `set`, `time` and spatial types their text. A zero date (`0000-00-00`) is read as empty, and
  binary and blob columns are left out; the deploy review says each. A `bigint unsigned` past
  9223372036854775807 fails the run, naming the row's key. A MyISAM table is copied with a warning,
  since it keeps no snapshot, and its run says `isolation: none`.
- **MySQL's refusals are said in plain words**: a wrong password, no password, an unknown
  database, a server that does not offer TLS, a certificate that cannot be checked (choose
  "encrypt" to not check it), a table or column gone since the deploy.
- **One code for a kind of database this version does not read.** `source_not_read` is gone:
  Test, the table list and rows of a SQL Server source answer `source_unsupported`, as the row
  layer does, and its setup is kept until the instance reads it.

- **SQL Server sources are read.** A data source declared with `connector: sqlserver` and set up
  with a SQL login is tested, browsed and copied by extracts, as a PostgreSQL source is. SQL Server
  2017 and later. Its tables and rows show under **Data** › **Data sources**, with searches, sorts
  and totals by day, week, month and year giving the answers Postgres gives on the same rows. It is
  read-only: its page says "Volvel reads SQL Server sources and does not write to them.", and a
  write through the API is refused with `source_read_only`.
- **An extract reads SQL Server in one snapshot when the database allows it.** When the database
  does not allow snapshot isolation, the extract reads row by row (read committed), and the run's
  page, `volvel run` and the source's page say so, with the statement to ask its administrator
  for: `ALTER DATABASE [<database>] SET ALLOW_SNAPSHOT_ISOLATION ON`. `snapshot.isolation` in a
  pipeline run's answer says which way a run read.
- **SQL Server's values arrive exactly.** `decimal` and `money` keep every digit, `bigint` every
  digit, `bit` is a boolean, a `uniqueidentifier` is a UUID, and a `datetime2` or
  `datetimeoffset` keeps the microsecond (its seventh digit is cut, never rounded). A time without
  a zone is read in the extract's `zones` the way Postgres reads one: an hour that happens twice
  is the later, an hour that is skipped is moved forward. Types with no equal in Volvel (`xml`,
  `time`, `sql_variant`, `hierarchyid`, spatial types) arrive as their text; binary columns are
  left out of extracts.
- **A refused sign-in says why**: a wrong login or password, a database that does not exist or the
  login may not open, a certificate that could not be checked, a server not reached at its port.

- **SQL Server signs in with Microsoft Entra ID.** An Azure SQL Database, an Azure SQL Managed
  Instance or a SQL Server joined to Azure Arc can be set up with an Entra service principal, by
  a client secret or by a certificate, as well as with a SQL login. Set it through the API:
  `signIn: { kind: "entra-secret", tenantId, clientId }` or `{ kind: "entra-certificate",
  tenantId, clientId }`, with the client secret, or the certificate and its unencrypted private
  key as PEM, as the binding's `password`. A certificate's thumbprint and end date are read from
  it and listed with the binding. **Change** on the source keeps its Entra sign-in as it is.
- **Or as the worker's own Azure identity.** On a source reached by workers only, `signIn: { kind:
  "azure-identity" }` (with the `clientId` of a user-assigned identity) signs in as the managed
  identity of the Azure VM, AKS pod or Container App the worker runs on. Nothing is stored. A
  managed worker says it has none.
- **Test says what went wrong**: a tenant that does not exist, an app the tenant does not have, a
  wrong or expired client secret, a certificate Entra does not take or that ran out, a principal
  the database has no user for (with the `CREATE USER … FROM EXTERNAL PROVIDER` to run), and a
  worker host with no Azure identity.
- **A server that takes only Windows accounts** is now told to allow a SQL login or, if it is in
  Azure or joined to Azure Arc, to give Volvel an Entra sign-in. Windows sign-in (NTLM or
  Kerberos) is not offered.

- **A data source can be reached by workers only.** A database on a client's own network, which
  only a worker inside that network reaches, is connected with **Reached by: Workers only** under
  **Data sources** (or `reach: "workers"` on `PUT …/data-source-bindings/<path>`, or the
  assistant's set-up card). Volvel then never connects to it itself: its **Test**, its health
  check and its tables are asked of a worker of its pool, and it is read-only. Its page shows its
  tables as a worker last read them, with when, and **Read the tables again**. Adding, changing or
  deleting its rows is refused (`409 source_read_only`), from the console, the API and scripts
  alike.
- **No worker online is said at once.** With no worker of the source's pool seen in the last
  minute, **Test** answers at once, naming the pool and when one was last seen
  (`503 no_worker`), instead of "could not be reached". Otherwise it waits up to 30 seconds for a
  worker. Its health is **Not checked**, not failing, while none is online, and scheduled checks
  do not pile up meanwhile.
- **A workspace can name its own pool for a source.** **Worker pool** on a source's connection
  (`pool` in the API) is the pool of workers that reads it in that workspace, for its extracts
  too, over the `worker:` its definition names: dev's source on the office network, production's
  at the clinic. A deploy says when a workspace's connection names another pool than the
  definition, and warns when no worker of that pool has ever connected.

- **A source only workers reach shows its rows.** The page of a data source reached by workers
  only now browses its rows, sorted, filtered and paged as any source's, each read by a worker of
  its pool on the database's own network. A dashboard widget, a query input and the assistant read
  it the same way. It stays read-only: no row is added, changed or deleted (`409
  source_read_only`).
- **No worker online is said at once.** With no worker of the pool seen in the last minute, the
  page, a widget and the assistant say so at once, naming the pool (`503 no_worker`). Otherwise a
  read waits up to 30 seconds for a worker, and past a second the page says it is asking one.
- **Reads are shared and kept short.** Identical reads in the same 30 seconds share one worker's
  answer, after each person's access is checked. A worker gives at most 200 rows and 256 KB at a
  time, and cuts a value past 16 KB, saying so. The rows it read are erased 30 seconds after the
  read ends. Each read is in the audit log as `data_source.served`.
- **A column gone since the tables were read is named.** A read that names a column or table
  that is no longer in the database says so (`409 source_changed`), and the page offers **Read the
  tables again**.

- **A script reads a data source reached by workers only.** `ctx.source("lab").table("results")`
  with `find` and `get` now works for a source whose connection says only workers reach it, such
  as a database on a clinic's own network. Each read is asked of a worker of the source's pool,
  whatever pool the script runs on, and the script gets the same rows it would from a source
  Volvel reaches itself. The script's own process is never given the source's password. `find`
  gives at most 200 rows at a time; page with `offset`. Before, such a read was refused.
- **Only read.** `insert`, `insertMany`, `update` and `delete` on such a source are refused before
  anything reaches it (`409 source_read_only`), and `aggregate` is refused with words that say to
  read the rows with `find`.
- **Said when no worker is there.** With no worker of the source's pool seen in the last minute,
  the read fails at once, naming the pool and when one was last seen. Otherwise it waits up to 30
  seconds, and a read still waiting after a second says so in the run's log: "Waiting for a worker
  of the "clinic" pool to read "lab"."
- **A run that failed reading a data source says so.** Its page's suggestion names the data source
  and what to do (start a worker of its pool, only read its rows, or check it under Data sources),
  instead of "The service failed on its side".
- **Audited.** Each time a worker is given the source for a script's read, the audit log's
  `data_source.served` names the run and the script, never the password.

- **A data source's tables keep a history.** Each time a worker reads a source's table (at a
  deploy, at each extract run, every 6 hours for the tables extracts copy, and when someone asks
  to read it again) Volvel keeps a new version when the table changed: a column added, dropped or
  retyped, a column that may now be empty, a new key, the table gone or back. A read that finds
  nothing new keeps nothing. `GET …/data-source-schemas/<source>` and `volvel sources <source>`
  show each table's columns as last read and its changes, newest first.
- **A change that would break an extract is found before its run fails.** When a column an
  extract copies is gone or now holds another kind of value, Volvel checks the SQL models
  downstream against the changed table and names the ones that break, in Postgres's own words.
  The finding is sent once through the workspace's failure alert, and shows in the editor of the
  extract and of each model it breaks, and in the deploy review. A widening the table already holds,
  such as `integer` to `bigint` or `varchar(40)` to `varchar(80)`, is shown in the history as a
  note and breaks nothing. Deploying the extract again takes the change and closes the finding.
- **`volvel sources`** lists the workspace's data sources and the changes found in them, and
  `volvel sources read <source> [--table <name>]` asks a worker to read again and waits for it.

- **SQL Server's sign-in is chosen in the console.** Connecting or changing a SQL Server source
  now asks **Sign in with**: a SQL login, a Microsoft Entra service principal with a client secret
  or with a certificate, or, on a source only workers reach, the worker's own Azure identity. Each
  shows its own fields: the directory (tenant) ID and application (client) ID, checked as you
  save; the client secret; the certificate, chosen as a PEM file and then listed by its
  thumbprint and end date. Nothing is set through the API alone any more.
- **One form binds a source everywhere.** Data sources' **Connect database**, a row's **Connect**,
  **Change** and **Set up again**, and the extract editor's source that is not set up yet use the
  same fields for each kind of database. The extract editor connects the source in place, and the
  pipeline graph's "not set up" link opens the Connect form with the source in.
- **MySQL and SQL Server say they are read.** Their form starts with "Volvel reads MySQL sources
  and does not write to them", the definition editor says the same, and a script's choice of
  sources marks them read-only.
- **A change that drops the stored password says so first.** Changing the host, port, user, way
  of signing in, Entra tenant or app, or turning the certificate check off shows, before saving,
  what changed and what to type again.
- **A stored secret says who set it, and when.** In **Change**, a source's stored password or
  client secret shows "Stored · set … by …" with **Replace**, as every other stored secret does,
  and a stored certificate adds who set it to its thumbprint and end date. The list's
  **Password** column is now **Secret**, and names what is stored: a password, a client secret,
  a certificate, or none needed for the worker's Azure identity.

- **A data source's page says what the source is, what reads it, and how its last copy went.**
  Beside its name, Data › Data sources › a source now shows its state and its last copy (when, how
  it ended, and which extract, a link to the run). **More about it** opens the rest: its kind of
  database and whether it is kept in the repository or the console, where it points with whether
  the connection is encrypted, and whether this instance or the workers of a pool reach it. Its
  rows keep their place at the top; a read-only table says why under them, by the count, and the
  link back to the list is the breadcrumb's **Data sources**.
- **Each table has Rows, Schema and history, and Extracts.** Schema and history shows the table's
  columns as a worker last read them, with the type each becomes, when it was read and what asked,
  a button to read that table again, and each change found in it, newest first. Extracts lists the
  extracts that copy it and the source's other tables: what starts each, its last copy (rows read
  and written, the window it read, whether the read was one moment), why it failed, and how many
  models are downstream, which opens the pipeline graph there. The view and the table are in the
  address, so a reload, Back or a shared link opens the same place.
- **A change in a source that breaks an extract is said on the source's page**, at the top and on
  the table, in the same words as the extract's and the model's editors and the pipeline graph,
  with the extract and the models it breaks to open. The Data sources list marks such a source, and
  names every source's kind of database, PostgreSQL included.
- `GET …/models/status` gives, for an extract's last run, the source rows it read and how
  (`snapshot`), and for an incremental model's last run the window it read (`window`).
- **Used by, on the Data sources list, counts the extracts that copy a source.** It used to say
  "Nothing deployed uses it" for a source only extracts read. `GET …/references?kind=data_source`
  now lists each extract as a model that copies one of the source's tables.
- **An empty cell in a table's rows is readable.** The word "empty" in a cell with no value was
  too faint to read against the page; it is now as strong as the other quiet text.

- **A data source says which pool reads it.** The list of data sources and a source's page say
  "Read by workers of the "clinic" pool · 1 online", or since when no worker of it is online. The
  pool links to its row on the Workers page. A source Volvel reaches itself, whose extracts run on
  a pool other than the default, says so too.
- **Waiting for a worker is said the same everywhere.** Test, a source's table list, a page of its
  rows, a dashboard widget and the extract editor say "Asking a worker of the "clinic" pool…" once
  a read has waited a second. When no worker answers, they say so with what to do: start one, with
  a link to the pool, or try again. The tables still shown are given with their age.
- **"No worker" is said once on a source's page.** Right after a source is set to be read by a
  pool with no worker online, its table list and its rows both waited on one: the page now says it
  once, and **Try again** asks both again.
- **A worker that could not reach the database says so.** The database's own words (cannot
  connect, refused) are shown with "A worker of the "clinic" pool tried to read …", so it is clear
  the worker, on its own network, tried.

- **The assistant sets up MySQL and SQL Server sources.** Ask it to connect a MySQL or SQL Server
  database and its card shows that database's own fields and default port. You type the password,
  client secret or certificate on the card, never in the chat. The card then says what the
  connection check found.
- **Its extract drafts say what the deploy review will say.** When the assistant drafts an
  extract, its card and its answer list the deploy review's notes on the copied columns, in the
  extract editor's words. For example, a time without a time zone is read as UTC unless
  `zones:` names its zone.
- **It says when it is waiting for a worker.** When the assistant reads a source that only a
  worker can reach, its line in the chat says which pool it is asking. If no worker of that pool
  is online, it says so once and doesn't ask again until you tell it a worker is running.
- **It won't try to change rows Volvel only reads.** For a MySQL or SQL Server source, or one that
  only a worker can reach, the assistant says why the rows can't be changed, in the words the
  source's page uses. It doesn't draft a script that would be refused.
- **It explains a change in a source that breaks an extract.** Ask why an extract failed, or what
  changed in a database. The assistant says what changed and when, which extract and models it
  breaks, and the fix, as the source's page says it. Its answer links to the extract, the models
  and the source's table.

- **A time without a zone can be given its zone, whatever the database.** The extract editor
  offered **Time zone of <column>** only for a PostgreSQL `timestamp`. It now offers it for every
  time a source keeps without a zone: a MySQL `datetime`, and a SQL Server `datetime2`, `datetime`
  or `smalldatetime`. A MySQL `timestamp` or a SQL Server `datetimeoffset` is a moment already, and
  is not offered one. `GET …/data-source-reads/<source>` says which columns these are, as `zone`.
- **New pages for the new sources.** "Connect a MySQL or SQL Server database as a data source",
  "Read a source only your own workers reach", "Data source kinds and types" (each kind's settings
  and what each of its column types becomes), "Data source schema history" and "How a data source
  is read" are in the documentation.

- **Set up a data source from a terminal or CI.** `volvel sources bind <path>` sets where a data
  source points in a workspace, as Connect and Change do in the console: PostgreSQL, MySQL or SQL
  Server, each with its own settings, and `--reach workers --pool <name>` for a database only
  your workers reach. Run it again to change only the settings you give. `volvel sources test`
  tests it and exits 1 when it is not reached, or 5 when no worker of its pool is online.
  `volvel sources unbind` removes it, after saying which extracts copy it. Each takes `--json`.
- **A secret never goes on the command line.** A password, a client secret or a certificate is
  read from standard input (`--password-stdin`), a file (`--password-file`, `--certificate-file`),
  an environment variable `--password-env` names, or asked for at the terminal without being
  shown. It is never printed.

- **A model's test can be a rule written in SQL.** A test of `type: sql` is a SELECT of the rows
  that break a rule, reading the run's rows as `this`: `select … from this where completed > visits`.
  When it gives a row, the run ends "Tests failed" and keeps nothing, so readers keep the last good
  rows. The run's page and `volvel run` say the test's name, what it means, how many rows broke it
  and the first 20 of them. `volvel build`, every deploy and the console's editor check its SQL as
  a model's, and the deploy has Postgres describe it. In the console, choose **A rule in SQL** under
  a model's **Tests**. See "Hold a model's rows to a rule".

- **An extract's run reads its source as its deploy read it.** A run used to take its columns and conversions from the newest read of the source table, so a column retyped at the source and read again by the extract editor could land values of the wrong kind into the table the deploy made. A run now reads, converts and checks the columns as the deploy that built the table read them, and fails with "gone or changed since the last deploy" until a deploy takes the change.
- **A column retyped to one its table holds the same way still runs.** The run's check compares what each column becomes in the table, not the source's name for its type: an `int4` that becomes `int8`, or a `varchar` that becomes `text`, no longer fails the run.
- **"Deploy again to read its columns" reads them.** After a run fails on a changed source table, the next deploy reads the table again, even when the extract itself did not change.

- **Reading a large source's tables no longer fails.** "Read the tables again" in the extract
  editor used to fail for a schema of more than about 250 tables, because the worker's answer was
  too large. A worker now lists the schema's tables by name first, then reads their columns in
  parts of at most 200 tables, and the editor waits for every part. Tables gone from the source
  are found from the full list, at any size.

- **An extract's preview answers about half a second sooner.** A worker's task that reads a data
  source (a preview, an extract's run, or finding a source's tables) no longer loads the whole
  definitions package before it connects: a 50-row preview took about 540 ms on the worker, and
  now takes about 135 ms.

- **A run's page says what that run read, not that it copied the whole table.** In 0.11, the
  **Writes** line of an incremental extract's run said "Copies the whole table each run", even
  when it copied only the rows in its watermark window. Now it says the column it read by, the
  lookback and the key it merged on, as in "Copies the rows whose `changed_at` is past the last
  copy, looking back 1 day, merged on `visit_no`." The window it read is on the **Rows read**
  line below. A full extract still says "Copies the whole table each run".
- **An incremental SQL model's run says it replaced its window.** It no longer says "Replaces
  all rows". A partitioned model's run names the whole periods it rewrote, as in "Rewrites whole
  months: November and December 2026", and a backfill's slice names its own. A first run and a
  full refresh still say they read every row.
- **A run is said as it ran.** Each run now keeps the merge key, the column it read by, the
  lookback and the partition grain it ran with. Its page and `volvel run` say these, even after
  the model is changed. The API's model run has them in `reads`. A run made before this release
  kept none of them, so its page says "its key" and gives no lookback.
- **`volvel run` says the lookback and the key.** An incremental model's line reads, for example,
  "Read changed_at from … to …, looking back 1 day. Merged on visit_no."

- **Enter in the SQL editor starts a new line, and keeps the word you typed.** The list of
  completions used to take its first entry on Enter, so a finished `visits` became
  `visit_requests`. Now the list opens with nothing chosen: Enter ends the line, Tab takes the
  first entry, and the arrow keys choose one that Enter then takes. Ctrl+Space still opens the
  list with its first entry chosen. This is the same in a model's SQL, a model's SQL tests, a
  query, and a widget's query.

- **The assistant's line for a source with no worker says only what you need.** When the
  assistant reads a source only workers reach and no worker of its pool is online, what came back
  on its tool line says that no worker of the pool is online, and to start one. It no longer
  carries the note to the assistant not to read the source again, which the assistant still
  follows: it tells you once, and waits until you say a worker is running.

- **A question sent from higher up in a chat shows its answer.** When you had scrolled up in the
  assistant's chat and then sent a message, the chat moved to your message but stopped following
  there, so the reply arrived out of sight below "Jump to latest". The chat now keeps to its end
  until the reply has ended, as it does when you send from the end. Scrolling up still lets go.

- **A run that ends just as you open it shows that it ended.** A run's page, the run drawer and
  a flow step's run could show a run as running until a reload when it ended between the page
  reading the run and reading its log: the page took the log's "done" as the run's and stopped
  asking, while still showing the state read before. This was most often seen on "Run the failed
  run again", whose new run is opened as it starts. The page now reads the run once more and
  shows how it ended.

## 0.11.0, released 2026-12-07

### For operators

- **Workers can land many rows for one model run, and the table changes once.** The work of a
  model run on a worker (a code model's, an extract's, in this release) hands its rows to the
  control plane in gzipped chunks, which wait in a staging table in the database the table is in.
  When the rows end, the model's write puts them in the table in one transaction, with its write
  mode and tests, as a SQL model's run does. A failure anywhere, a cancel, or a worker that stops
  answering leaves the table as it was, and the run says why. Rows waiting take about their own
  size on the database's disk, and write no WAL until the write.
- **Two new settings.** `LANDING_SESSION_MB_MOST` (2048) bounds how much one run may land, in
  megabytes of CSV; `MODEL_ROWS_MOST` bounds the same rows by count. `LANDING_POOL_SIZE` (2) is
  the connections each replica uses, for each database, to copy landed rows; when they are all
  busy, a worker is told to wait a second. A background step drops what a run that is over had
  landed, within a minute.

- **A worker runs a tenant's model code.** Workers that are older than this release take a code
  model's run and fail it. Update the worker image along with the control plane.

- A worker can now read a data source itself, for extract models. On the worker host, a source on a private address is reached only when it is inside the new setting `WORKER_SOURCE_ALLOW` (networks and host names, comma separated, empty unless you set it). The host opens such a source to the worker of the tenant that bound it alone, on the source's port, and closes it before that worker's user is given to another tenant. Loopback and the host's own addresses are never opened. It is not `WORKER_EGRESS_ALLOW`, which opens what it lists to every tenant's scripts. The Compose file passes it to the worker host.
- A worker started beside the control plane (`MANAGED_WORKERS=process`) reads a source through the instance's own `EGRESS_ALLOW`, as the control plane does.
- Each time a worker is given a source's password for a read, the audit log says `data_source.served`, with the source, the task and the worker, never the password, host or user.
- A data source that cuts a statement off for taking too long now says "took too long to answer", not "could not be reached".

- An extract's read is a worker task with the time a model's run has
  (`MODEL_STATEMENT_TIMEOUT_MS`) and 512 MB, not the 30 seconds and 256 MB of other tasks. Workers
  of this release take extract tasks; older workers leave them for one that does.

- **`BACKFILL_SLICES_MOST`** sets how many slices one backfill may have: 366 unless set, a year by
  day. A backfill asked for with more is refused, with the number. `MODEL_ROWS_MOST` holds for each
  slice.

- The audit log has two new actions: `data_source.described` when someone asks a worker to read
  a source's tables, and `data_source.sampled` when someone previews an extract. Neither holds
  the rows read. A task's own answer (`GET …/tasks/:id`) no longer includes a preview's rows.

### For tenant developers

- **The pipeline graph works on a phone.** A phone now has the graph as well as the list, and
  opens on the graph, as a flow's page does. Drag to move around it, pinch to zoom, and the fit
  button brings the first models into view at a size you can read. Tap a model and its details
  open in a sheet over the bottom of the graph, so the graph stays in view. Folders, the legend,
  search and "Only failing or stale" work there too. On a phone the graph shows status only: you
  start runs from a wider screen, and the sheet says so. A pipeline run's page also has its
  Graph tab on a phone.

- **Fernhill has an outside database to read.** The example declares a data source, `old-records`: the records of VetBase, the practice system Fernhill used before, with its clients, pets, about 3,200 visits and 2,800 payments from 2019 to 2023, in that system's own names, money in `numeric` dollars and times without a time zone. Its seed makes the database beside the dev stack's own, with a role that may only read it, and binds it in both workspaces. `OLD_RECORDS_ADMIN_URL` names another Postgres for it, for an instance that cannot reach one on your machine. The VetSupply stand-in also lists its orders as JSON pages, at `GET /vetsupply/orders`. The example's README says what is in both.

- **A model can be written in TypeScript.** A code model is a `model` whose rows come from code
  rather than a SELECT: `defineModel({ path, output: z.object({ … }), reads: [orders], async *run(ctx) { … } })`,
  or `<path>.model.yaml` with `language: typescript` beside `<path>.model.ts`, whose default
  export yields the rows and which exports `output`. Its derived table's columns are the fields
  of `output`, in their order: an integer, a number, a boolean, a string (`z.iso.datetime()`,
  `z.iso.date()` and `z.uuid()` become a timestamp, a date and a uuid), or json for an object or
  an array. `volvel build` reads them from the code, so a deploy waits on no worker. `reads`
  names the tables it reads, which put it on the pipeline graph and in order with the other
  models; `connections`, `secrets`, `variables`, `sources`, `worker`, `timeoutSeconds` (900 by
  default, at most 3,600), `memoryMb` (512) and `retries` (none by default, up to 10) are a
  script's.
- **One check for both kinds of model.** A model has `sql` or code, never both: a code model's
  field on a SQL model, or `sql` beside `language: typescript`, is refused on its line, as are a
  field of `output` no column can hold (`z.unknown()`), a merge key or a test naming a field
  `output` does not declare, and a table in `reads` the workspace does not have.
- **A date and a bigint in a schema.** `z.date()` is now written as a date-time string and
  `z.bigint()` as an integer wherever the SDK writes JSON Schema, so a script whose `output` has
  a `z.date()` builds instead of failing.
- **`volvel types`** types a code model's derived table by its output, read only, as a SQL
  model's is.

- **A code model runs on your worker, and Volvel writes its rows.** When a code model's turn
  comes in a run, its code goes to a worker of the model's pool (its `worker`, or the default
  pool). The worker checks each row against the model's `output` and hands the rows to Volvel,
  which writes them into the model's table the way it writes a SQL model's rows. A row that does
  not match is named, with its field: `Row 2 does not match the model's output: amount …`.
  Nothing of a failed run is written.
- **The run page follows the code.** It says **Waiting for a worker** until a worker takes the
  code. When no worker of the pool takes it in 10 minutes, the model fails, says so, and the
  models that read it are Blocked. The page shows what the code logged and which tables it read,
  how many rows it gave, and, when it fails, where in the code that happened. A model's code is
  not listed among the runs under **Runs**.
- **A model's code reads, and only what it declares.** `ctx.table(…)` reads the tables in the
  model's `reads` and nothing else. It does not insert, update or delete, publish events or keep
  files. Its connections, secrets, variables and data sources are the ones in its `uses`.
- **Retries start from nothing.** With `retries` set, an attempt that fails throws away what it
  had handed over, and the next attempt starts again. Canceling the run stops the code on its
  worker.
- **A production deploy checks a code model's `uses`.** A deploy to a production workspace is
  refused while a connection, secret, variable or data source the code uses is not set there, as
  it already is for a script.
- **The deploy review says what changes in a code model.** Before you deploy, it says when a
  model turns from SQL into code or back, when its code may read a new table or no longer reads
  one, when it uses a new connection, secret, variable or data source (and that a production
  deploy waits until it is set there), and when its pool, time limit, memory or retries change.
- **Preview a code model's draft through the API.** `POST …/model-previews` with `{ model }`
  runs the draft on a worker and returns at most 100 rows (1 MB), checked against its `output`,
  in at most 60 seconds. Nothing is written. Read the result and the log at
  `GET …/model-previews/:id`. A new preview of the same model cancels yours that is still going,
  and a preview no worker takes in 30 seconds is canceled. Each one is audited as
  `model.previewed`. The model editor's **Preview** button uses it.

- **A log reads on a phone.** Where a log is narrow, as on a run's page on a phone, each line's
  message is on its own line under its number, time and level, rather than squeezed beside them.

- **A model or a query can turn JSON into rows and typed columns.** `jsonb_to_recordset` and
  `jsonb_to_record` (and their `json_` kin) are allowed, with a column list that types what comes
  out: `from "raw/orders" o cross join lateral jsonb_to_recordset(o.payload -> 'lines') as
  l(sku text, quantity int)`. The column list takes the types a value may be cast to, and nothing
  that reads the database's own catalog. `jsonb_path_match`, `jsonb_set_lax` and
  `json_strip_nulls` are allowed too.
- **A function in `FROM` is any function on the list**, with `LATERAL`, `WITH ORDINALITY` and
  `ROWS FROM`, as it already was in practice; the SQL reference now says so. So a table that keeps
  an API's answers as they came, one document in a `json` column, is flattened by a SQL model
  downstream, and a change in the API's shape is an edit to that model. A value that will not cast
  fails the run with Postgres's words and the value, and the table keeps the rows it had.
- **A code model lands an API's JSON as it comes, with no schema to write.** Declare its output as
  `raw()`, and each item its code gives becomes one row: the whole item in a `json` column,
  `payload`, and when it came, `received_at`. `raw({ key: "order_id", from: "id" })` also keeps the
  item's `id` as the text column `order_id`, so the model merges on it (`writeMode: merge`,
  `mergeKey: [order_id]`): a second run updates the orders it has and adds the new ones. An item
  that is not an object, or has no key, fails the run with its number and the field. A SQL model
  downstream flattens `payload`, as above.
- **Fernhill lands VetSupply's orders and flattens their lines.** `supplies/vetsupply_orders`
  (`platform/supplies/vetsupply_orders.model.ts` beside its `.model.yaml`) pages the stand-in's
  `GET /vetsupply/orders` on a worker; `supplies/order_lines` flattens each order's lines with
  `jsonb_to_recordset`. The setup runs both once in each workspace.

- A data source can name the worker pool that reads it with `worker:`, for a database only a worker in a particular place can reach. Without it, the default pool reads it. Apps, its pages and scripts' `uses.sources` still reach it from the instance.
- The data source's **User** field now advises a user that may only read (`select`) for a source that extract models copy from: a worker is given its password for each copy.

- **An extract model copies a data source's table into a derived table**, so that SQL models can
  join it with the workspace's own tables. Write `extract: { source: old-records, table: visit }`
  in `<path>.model.yaml`, or `defineModel({ extract: { source, table } })`, with a write mode,
  rules, tests and a schedule as any model has. `columns` picks the source columns to copy,
  `rename` gives one another name (a source's own `id`, `created_at` or `updated_at` must be
  renamed), and `zones` names the zone of a time without a time zone. A model has one of `sql`,
  code or `extract`.
- **At deploy, the tenant's worker reads the source table's columns**, never the control plane,
  and the derived table is made from them. The deploy waits up to 30 seconds for a worker. When
  none answers, it keeps the columns a worker last read, and the review says so and when they were
  read; with none read yet, it says to start a worker. `volvel build`, the deploy and the console's
  check say the same of an extract: its source declared and set up, its table there, its key and
  incremental column among what it copies.
- **One type map for data sources and derived tables.** A source's column has one answer wherever
  it is read: an enum, `citext` and a domain over a type the platform holds are written as that
  type; an array and `json` are read as JSON; `money` as a number; `bytea` is left out of an
  extract with a line in the review. The review says where a type is kept with a difference: a
  numeric's digits, `citext` no longer blind to case, a type kept as text.
- **A time without a time zone in a data source is read as UTC**, on its pages as in an extract,
  so a source's `10:45` is 10:45 UTC wherever the page is opened, and a time written back is kept
  as its UTC wall time. Before, it showed in the zone of the control plane.

- **Extract models run.** A run of an extract model asks the tenant's worker to read the source
  table: a worker of the pool the data source's `worker:` names reads it in one snapshot and hands
  the rows to Volvel, which writes and tests them as it writes any model's rows. Readers of the
  table see the rows it had until the write commits, and SQL models that read it run after it.
- **An incremental extract reads only what changed.** With `incremental: { by, lookback }`, a run
  reads the rows from the table's highest `by` less the lookback to the highest value in the
  source's snapshot, and merges them (or replaces that window, or keeps them as history). Its first
  run, and a full refresh (`volvel run <model> --full-refresh`), read every row. Rows deleted at the
  source are not seen by an incremental read: a full refresh now and then takes them out.
- **An extract is backfilled in slices**, as an incremental SQL model is: each slice reads only
  its own days from the source. A table too big to copy in one run is loaded a slice at a time.
- **What went wrong at the source is said on the run**, and the table keeps the rows it had: a
  source that cannot be reached (with its host and port), a refused password, a table or column
  gone since the last deploy, a source too slow to answer, a read longer than a model's run may
  take, and a value that does not fit its column, with the column and the row's key.
- **A run waits for a worker.** Until one takes the read, the run is Queued and its page says it
  waits for a worker; after 10 minutes with none, it fails and says to start one.
- **The run's page, `volvel run` and `GET …/pipeline-runs/{id}` show the snapshot**: the source
  table, the moment of the source it read, and the rows it gave, beside the window an incremental
  read covered.

- **A model can read only new rows.** Add `incremental: { by: changed_at, lookback: 1 day }` to a
  model, in YAML or `defineModel`, and each run reads the rows whose `by` is from the highest value
  its table holds, less the lookback, up to when the run starts. A merge merges those rows, so a
  row that arrives late is added or updated, never repeated; a replace replaces the rows of that
  window. `by` is a timestamp, a date or an integer the SELECT gives; the lookback is 1 day unless
  it says otherwise, and an integer must say one. An incremental append is refused. The first run
  reads every row. Index the input's column that `by` passes through, so a run reads only the
  window.
- **A full refresh.** `volvel run <model> --full-refresh` (or `full: true` on
  `POST …/models/run`) reads every row and replaces the whole table, whatever its write mode. A
  retry of it is one too.
- **A run says which rows it read.** The run's page, `volvel run` and `volvel run --json` show an
  incremental model's window and the highest value it kept.

- **A model can keep each version of a row.** `writeMode: history`, with a `mergeKey`, keeps what
  was true on any day: when a key's values change, its current row is closed and a new one opened.
  Volvel adds three columns to the table: `valid_from`, `valid_to` (empty while the row is
  current) and `is_current`. A reader that wants only what is true now adds `where is_current`;
  "what was true on a day" is `valid_from <= day and (valid_to > day or valid_to is null)`.
- **What opens a version.** By default, a change to any column but the key. `history: { track:
  [region, segment] }` narrows it, and a change to another column is made in place on the current
  row. `history: { at: changed_at }` dates each change by a timestamp or date column of the SELECT
  instead of the run's time; a change dated before its key's current version fails the run, naming
  the key.
- **A key the SELECT no longer gives** is closed by the next run that reads every row.
  `history: { gone: keep }` keeps it current instead.
- **A history can be incremental.** With `incremental: { by }`, a run reads only its window, and
  never closes a key for being outside it. `by` is changed in place, never opening a version, and
  cannot be in `track`. A full refresh reads every row and writes it as history: it keeps every
  closed version, and closes the keys no longer given.
- **A history's key may not be empty**, and a run that gives a key twice fails and names it, as a
  merge does. Its tests look at the current rows the run wrote, and `unique` at current rows.
- **A merge model can become a history**: its rows become current versions, valid from the deploy,
  with no row rewritten. A history that has closed versions cannot become a merge: give the model
  a new path instead.
- **A run says what it closed.** A history run records the versions it opened, closed for a
  change and closed for a key no longer given, and the `platform/table-changed` event gains
  `closed` and `gone`.

- **Backfill a range of days.** `volvel run <model> --from 2026-03-01 --until 2026-03-31` (or
  `range: { from, to }` on `POST …/models/run`, with `slice` beside it) fills an incremental model's table over those days, both
  included, without reading the rest. The range is cut into slices, a day each unless
  `--slice week` (Monday to Sunday) or `--slice month` says otherwise. Each slice is a run of its
  own, with its own rows and tests, that reads and writes only its days: oldest first, one after
  another. Use it to fill history for a new model, or to rebuild a month after a fix. Only a model
  that reads by a timestamp or a date can be backfilled.
- **A slice that fails stops the ones after it.** Its days keep the rows they had. Retry what
  failed, from the run's page or `POST …/pipeline-runs/<id>/retry` with `only: "failed"`, and only
  the slices that did not succeed run again, over the same range. `model` with `slice` retries one
  slice.
- **Downstream in the same slices.** With `--downstream`, an incremental model that reads the one
  backfilled runs the same slices on its own column; any other model runs once, after the last.
- **One run in the log.** A backfill is one row in Runs, with its range: "Backfill, 1 to 31 March
  2026, by day". Its page names each model's run by its slice's days.

- **Partitions of a derived table.** A model that reads new rows by a date or a timestamp can say
  `partition: day`, `week` (Monday to Sunday) or `month`, in its YAML or in `defineModel`. Its
  table stays one table, but each run rewrites whole partitions: its window starts at the start of
  the partition that holds its lower bound, so a day, a week or a month is never left half
  written. With `lookback: 2 days` and `partition: month`, a run on the 1st or 2nd of a month
  rewrites the month before too. It needs `writeMode` `replace` or `merge`; a history is never
  partitioned.
- **Backfills go a partition at a time.** `volvel run <model> --from … --until …` on a partitioned
  model runs one partition after another, the range widened to whole partitions. `--slice` may be
  left out; another grain than the model's is refused, naming it.
- **Each partition's last run is recorded.** `GET …/models/<path>/partitions` lists them, newest
  first: succeeded, failed, tests failed, cancelled, waiting, running, "Built, no record" (rows no
  run recorded, such as after a clone) or never run, with its rows and the run that wrote it, and
  the inputs that changed since the model's last run. A partition is never marked stale: an older
  one changes by a backfill of its range.
- **`keep: 24 months`** (or weeks, or days) keeps only recent partitions: each run deletes the rows
  before the oldest one kept, counted in its deleted rows. The deploy review says how many rows the
  next run deletes when `keep` is added or shortened, and a backfill before what is kept is
  refused. Turning `partition` on, off or to another grain changes no row.
- A partition with more rows than `MODEL_ROWS_MOST` fails its run, suggesting a smaller grain.

- **Write a code model in the console.** New model asks what it is written in: SQL, or Code.
  Code opens the model editor with TypeScript that declares its `output` and yields a row, in
  the same code editor as a script. Saving reads the output's columns from the code, with the
  script editor's "Reading the schema from your code…", and the model's columns follow. Its
  settings are a SQL model's (how it writes, its key, what starts it, tests, who sees its rows),
  with the tables its code reads, and what it runs with on a worker: connections, secrets,
  variables, data sources, its pool, time limit, memory and retries, the fields a script has.
- **Preview a code model before you deploy it.** Preview, or Ctrl+Enter (⌘↵) in the code, runs
  the saved draft on a worker of the model's pool and shows its rows in the table's columns and
  its log. It says beside the button, and asks the first time you preview a model: "Preview runs
  your code on a worker. Its calls to outside services are really made, as in a run. Nothing is
  written to any table." It stops at 100 rows or 60 seconds (the model's limit if lower) and says
  so. When it fails it says how: no worker of the pool came in 30 seconds, a row that does not
  match the output (its number and field), the code threw (with its stack and a way to its line),
  the time or memory limit, or a newer preview took its place.
- **A code model on the pipeline graph** is a model card with a code mark, its declared reads drawn
  as its inputs. Its drawer and the list view say "Code model". A code model kept in the
  repository opens read-only, with its code as it was deployed.
- **The preview API says why a preview ended.** `GET …/model-previews/:id` has `failure`: its
  `code` (`no_worker`, `replaced`, `timed_out`, `out_of_memory`, `output`, `code_failed`, …), its
  words, and for code that threw, its stack and where in the code. `GET …/models/graph` says
  `language: typescript` of a code model.

- **Make an extract in the console.** **New model** offers **Extract from a data source**. Choose
  one of the workspace's data sources and one of its tables, and the model is made with the
  table's columns. In the model editor an extract shows its source, its table and its columns in
  place of SQL. Tick the columns to copy, rename them, and give a time zone to a timestamp that
  has none. `id`, `created_at` and `updated_at` start under other names, since Volvel adds columns
  of those names.
- **A worker reads the source for the editor.** The instance never connects to a data source.
  **Read the tables** asks a worker of the source's pool for its tables and columns, and the
  editor says when they were read. **Preview** has a worker read the first 20 rows, as the
  extract will, and writes nothing. When no worker answers in 30 seconds, or the source refuses
  the password, or a table is gone, the editor says so and links to where it can be fixed.
- **An extract says what it copies.** Its sentence reads "Copies the whole table each run…", and
  for a copy of only new rows the editor says that a row deleted at the source stays until a full
  refresh. An extract offers no **When a table it reads changes**: a data source does not say
  when its tables change.
- **The pipeline graph draws the source's table** as a card before the extract, with **Open the
  data source**. A data source's page lists **Models that copy it**, or links to **Make an
  extract**.
- The data source's page and the extract editor share one list of tables, with a search field
  from 8 tables.

- **Incremental and history settings in the model editor.** A model's settings now have
  "Each run reads" (all rows, or only new rows by a column, looking back a while), and "How it
  writes" offers "Keep each version", with the columns that open a version, what dates it, and
  what happens when a key is no longer given. A choice that does not fit is shown disabled, with
  why. The one sentence under the write mode says it all: "Merges on order_id. Reads only new rows
  by changed_at, looking back 1 day."
- **The deploy review says how a model reads and keeps its rows.** It says when a model starts or
  stops reading only new rows, when its `by` or lookback changes, whether an index serves the
  window or every row is read, and what a change to or from keeping each version does to the rows
  already there. When a change leaves the rows kept so far out of step, it says to run a full
  refresh after the deploy, in the console and in `volvel deploy`'s review.
- **Run a full refresh from the pipeline graph.** An incremental model's Run menu has "Run a full
  refresh…", which says first what it will do. The run sheet says which rows the next run will
  read.
- **A derived table's page shows what was read and kept.** Its history shows the window the last
  run read and the highest value kept; a model that keeps each version shows how many versions are
  current and closed, and its rows open on "Current versions only", which can be taken off.

- **The partition grid.** A partitioned derived table's page has a Partitions tab: its model's
  partitions across, newest first, each cell in the words the rest of the console uses
  (Succeeded, Failed, Tests failing, Running, Queued, Canceled, "Built, no record", Never run), with
  a legend. A model partitioned by day shows a month at a time; one by week or month, two years.
  "Only failed" narrows it to what went wrong, and the address keeps what you chose, so a reload or
  a link shows the same. The model's row says "Inputs changed since its last run" when they have:
  a single partition is never marked stale.
- **A backfill's run page shows its slices** in the same grid, a row for each model it ran by
  slices, and updates as each slice ends.
- **From a cell**, open the run that last wrote it, or run it again, alone or with every model
  that reads it, after a preview of what the run changes. Shift with an arrow key, or Shift and a
  click, chooses several of a model's partitions to run as one backfill. Running is offered from a
  tablet's width up; on a phone, each model's partitions are a list of their states.
- The grid is a real grid for the keyboard and screen readers: the arrow keys move, Enter opens a
  cell, Escape lets it go, and each cell is read as its model, its days and its state.
- **The model editor sets `partition` and `keep`.** Under Reads, choose partitions by day, week or
  month, and keep only recent ones. Each is offered only when it applies (a model that reads new
  rows by a date or a timestamp, and replaces or merges), and says why when it does not.

- **Backfill from the console.** A model that reads only new rows has **Backfill…** in the
  pipeline graph's Run section, in the model editor and on its derived table's page. Choose the first and last days (or **Last 7 days**, **Last
  month**), the slice (a day, a week or a month; a partitioned model is cut into its partitions),
  and whether what reads it runs too.
- **See what it will do before it starts.** The dialog says how many slices and model runs the
  backfill makes, which models run in slices and which run once after the last, what each slice
  does to the rows of its days, and, as a guide, what its last slice of the same grain wrote. A range
  the instance would refuse (more slices than it allows, a model that reads by an integer, days
  before what a partitioned model keeps) is refused there, in the same words, before anything
  starts.
- **Follow it.** Started, it opens the run's page, which counts the slices (done, failed, running,
  waiting, not run) as they end, and **Show the slices** opens them as a grid. A range of
  partitions chosen in a grid opens the same backfill dialog on those days. **Re-run** then offers
  **Retry the slices that did not succeed**. A phone shows a backfill's progress and history;
  starting one is from a tablet's width up.
- **Check a run without starting it.** `volvel run <model> --from <day> --until <day> --check`
  prints what the backfill would run and starts nothing. `check: true` on `POST …/models/run`
  answers the same, for any run.

- **The assistant drafts every kind of model.** Ask it to copy a table of a data source, nightly,
  by a column that changes, and it drafts an extract: the source's table, its key, the column it
  reads new rows by, and a schedule. Ask it to land an API's JSON and flatten it, and it drafts a
  code model that keeps each answer whole and a SQL model that flattens it. Ask it to keep the
  history of something, and it drafts a history model. Making a model incremental, or cutting its
  table into partitions by day, week or month with how much to keep, changes only those settings,
  not the rest. As before, it saves drafts and never deploys: its card says
  where the rows come from, how they are written, the column it reads new rows by, and the
  schedule it starts once deployed.
- **A code model's draft asks what a script's does.** The person needs `code:write`, and the
  tenant must allow code written in the console. Its card shows the YAML and the code, as the
  repository keeps them.
- **The assistant backfills a range.** "Rerun March for the revenue model" asks on a card that
  says first how many slices and which models will run, and how many model runs that makes, then
  starts one backfill from the assistant. In Auto it starts by itself only when a tenant admin
  listed every model it runs, as any other run of models. A model that cannot be backfilled, or a
  range with too many slices, is refused before the card, in the same words as the CLI.
- **Where a table's numbers start.** Asked where a number comes from, the assistant follows the
  models back to an extract's data source, or to the connections a code model uses, names it,
  and stops there: it reads no rows of a source unless the person asks.

- **Fernhill shows the whole pipeline.** The example now copies the visits of VetBase, its old
  practice system, with an extract read on a worker (`vetbase/visits`, its local times named with
  `zones`), counts them by day and clinic in a model partitioned by month and read incrementally
  (`vetbase/daily_visits`), and keeps each version of the clinics' opening hours
  (`practice/clinic_hours`, a history). The setup script runs them in both workspaces and
  backfills May 2023. It needs the old records: where they cannot be made, the sandbox deploys with
  a warning, the promotion to Clinics is refused, and the script says to set
  `OLD_RECORDS_ADMIN_URL` and run it again.
- **The SQL editor offers the functions that give rows** after `from`, `join` and `lateral`:
  `jsonb_to_recordset`, `jsonb_array_elements`, `generate_series`, `unnest` and the others, beside
  the tables, so flattening landed JSON is suggested where it is written. In the model editor and
  in Queries.
- **New pages in the docs:** copy a data source's table, land JSON and flatten it, keep the history
  of a table, make a model read only new rows, backfill a range, and partition a model's table;
  the reference's History and Code models sections; and why a pipeline's rows are kept in
  Postgres.

- **An extract whose data source is not set up deploys to a dev workspace, with a warning.** As a
  code model's connection that is not set up, it is said in the deploy review and by `volvel
  deploy`: `the data source "old-records" is not set up in this workspace: a worker has nothing to
  read. Set up its connection under Data, Data sources`. Before, the deploy was refused, so a
  repository with an extract could not be deployed to a workspace without its source.
- **Until the source is set up, nothing runs on rows the extract never read.** Where no worker has
  read its table yet, the extract and the models that read it are deployed without their tables,
  and the review says so on each. A run of the extract fails, saying to set up the source; a model
  that reads it, directly or through other models, is Blocked, naming the extract and the source.
  The pipeline graph marks the source's card "Not set up here", and the extract's drawer and its
  editor say what that means. Set the source up, then deploy again to make the tables.
- **Production still refuses it.** A deploy to a production workspace, and every promotion, is
  refused while the source is not set up there, in the same words.

- **On a phone, a table's cells stay in their columns.** On the Audit log, an entry's time ran
  under the email beside it. A date and time in a narrow column now takes two lines, the day over
  the hour. The same fix applies to the Approve and Reject buttons on Approvals, a flow's steps on
  Flows, the "Not a member" and "Deleted tenant" tags, and the buttons beside a list's rows, such
  as "Make a password reset link" on All members. Each now wraps inside its column instead of
  running past it.

- **The deploy review warns about a model's row rules only when they may show too much.** It
  warns when the model's table shows every row and an input's does not, or when the table has
  rules and an input keeps each person to their own rows. An input that lets everyone read is no
  longer warned of, and neither is a model whose rules are each one of its input's.
- **Rules the review cannot compare are a note, not a warning.** When a model's rules and an
  input's differ, the console lists them under **Rules to check** rather than **Check before
  deploying**, and `volvel deploy --preview` prints them as `Note:` rather than `Warning:`. Read
  both and make sure the model's show no one what the input's would hide.
- Fernhill's revenue pipeline deploys with no rules warning. `revenue/daily_by_clinic` says in
  its file why its rules differ from those of `invoices`.

- **A data source bound with a user that may only read works as it should.** Its tables' keys are found now, where the page used to say "This table has no primary key". Without a primary key, a unique column that is never empty is the key. A data source's page now offers only what its database user may do: Add row, changing a cell and Delete row each show only when that user may do them, and the page says why when it may not, as for a user whose sessions are read-only. `GET …/data-source-tables/<path>` gives each table's `writes` and, when it may write none, `readOnly`.
- **On a phone, a data source's buttons wrap** under its name instead of running off the screen.

- **Fit View in the flow editor brings the flow back to a size you can read.** After zooming or
  pinching, the fit button now shows the whole flow at a readable size, or, when the flow is too
  long for the screen, opens on its first step, as the editor does when it opens. Before, the fit
  could shrink a long flow until its steps could not be read. On a phone or a tablet, the zoom
  buttons now sit above a step's settings when they are half open, so they can still be pressed.

- **What a change does to a table is said once.** Before a save, a run or a deploy, the console
  no longer says "Nothing reads it." or "rebuilt from scratch" under a table when the first
  sentence has already said it of every table. A table that differs from the others still says
  so on its own line.
- **A diff's long lines wrap.** In an assistant's card, the drift between two workspaces, a run's
  comparison with its last success and a document's changes since its deploy, a long line now wraps inside the
  diff, indented past its − or +, so it can be read without pressing **Show all** or scrolling
  sideways.

- **"at least 2,300 rows", not "at least about 2,300 rows".** What a run, a deploy or a backfill
  changes now says this when some of its tables have no known size.

## 0.10.0, released 2026-12-05

### For operators

- **Model runs have a pool of their own**, so a run that takes minutes never holds a connection a page or a query needs. Three settings bound them: `MODEL_POOL_SIZE` (connections for each database that holds tenants' tables and each replica, default 2), `MODEL_STATEMENT_TIMEOUT_MS` (one statement of a run, default 300000, at most 3600000) and `MODEL_ROWS_MOST` (rows one run may write, default 1000000). A run past either limit fails, says which, and leaves the table as it was. Count `MODEL_POOL_SIZE` in each replica's connections.

- **Model runs run in the control plane, on a `models` queue.** Three settings bound them: `MODEL_RUNS_AT_ONCE` (model runs a workspace runs at once across every replica, default 2), `MODEL_RUNS_PER_REPLICA` (model runs one replica runs at once, default 2; keep it at most `MODEL_POOL_SIZE`) and `MODEL_TEMP_FILE_LIMIT_MB` (the most disk one statement of a model may spill to temporary files, default 1024, 0 for none). The limit on temporary files is set on the model connections where Postgres allows it (Postgres 15 and later, when the owner role may grant it); otherwise the log says so once, and the server's own `temp_file_limit` is what holds.
- **A model run whose replica stops is closed by what its write left.** Each write names its run beside the table, in the same transaction, so a run whose replica stopped before recording its end is said to have kept its rows, or to have written nothing.
- **A workspace or a tenant is not deleted while a model run is under way**, as for runs and flow runs.

- **Every workspace table now records when it last changed.** Each custom table gets a small
  trigger that notes every statement that writes it, whichever way it was written: the row API,
  a script, a page action, an app, an import, a clone. The control plane gathers those notes into
  one mark per table every few seconds. A model whose trigger is `inputs` runs from these marks.
  The upgrade adds the trigger to every table already there, in Volvel's own database and in each
  dedicated one when it is next opened. A write costs the same as before within measuring noise
  (about 0.7 ms a single-row statement either way; one note for a bulk write, not one a row).

- **Models can run without asking in Auto.** On the **AI assistant** screen, the list of runs the assistant may start without asking now takes models and model folders too, as well as flows and scripts. **Add a flow, script or model** offers each model deployed in the workspace and each folder a model is in. A listed folder covers every model in it, including models deployed there later. A model is listed by its ID, so it stays on the list when it is renamed and leaves the list when it is removed. The settings route takes a folder as `{workspaceId, folder}` in `runWithoutAsking`.

### For tenant developers

- **A model: a table kept from a SELECT.** A new kind of resource, `model`, is one SELECT over the workspace's tables and how its rows are written into the table it builds, its derived table, at the model's own path. Write one as `<path>.model.yaml`, with the SQL as a block under `sql: |`, or with `defineModel` in code. It says how a run writes (`writeMode`: `replace`, `append`, or `merge` with a `mergeKey`), notes on its columns, who may read its rows (`rules`), its indexes, what starts it (`triggers`: a schedule, by hand, or when what it reads has changed), how old its table may be (`freshness`) and the tests its rows must pass. A folder of models is a pipeline.
- **A model is checked the same way everywhere.** `volvel build` and `volvel deploy`, every deploy and a model saved in the console refuse the same things with the same words: SQL that is not one SELECT a query could run, a table that is not there (with the nearest names), a model reading its own table, models reading each other in a circle, a merge without a key, and a column the SELECT does not name or names twice. From a file, each problem names the file and the line, and for the SQL the column. The CLI now carries Postgres's own parser to do this, so it is about 2 MB larger.
- **What models read is a graph.** `GET …/models/graph` returns each model with the folder it is in, the tables its SQL reads and the order the models run in; with `drafts=true`, as it will be once the drafts are deployed. `POST …/models/check` checks a model as its deploy will, without saving it.

- **Deploying a model makes its derived table.** The table is at the model's path, and its columns are the ones its SELECT gives, named as the SELECT names them. Postgres describes the SELECT, and its types map to the table's: whole numbers become `integer`; `float` and `numeric` (what `sum` and `avg` give) become `number`; text, `boolean`, `timestamptz`, `date`, JSON and `uuid` keep their type. A `uuid` column whose note says `references` refers to that table, and is emptied when that row is deleted. A time without a time zone, an array or an interval is refused, with the cast to write instead. A merge model's key is kept unique, with an empty key counting as one value.
- **A derived table keeps up with its model, and nothing is lost.** When the SELECT changes, a new column is added, a column it no longer gives is retired with its values, and a type that widens is widened. A type that does not widen keeps its old values in a retired column, and gets a new column under the same name for the model's next run to fill. The deploy says which. A model is described again on every deploy, so a change to a table it reads reaches its table too. A model that is renamed takes its table and rows with it. One that is removed retires its table with its rows.
- **A derived table is read like any table, and only its model writes it.** Apps, dashboards, queries and scripts read it as they read a custom table. Every row write from a person, the API, a script, a page action or an app is refused with `409 derived_table`: "Built by `<model>`. Change the model, not the rows." `volvel types` declares a model's table, and a script that inserts or updates its rows does not compile. The tables list, a table's page and the query editor's schema now say `builtBy` for a derived table.
- **Exports, imports, clones and dedicated databases carry derived tables**, with their rows, their model and their key. A clone copies a derived table's rows and does not build them again.

- **A model's run writes its derived table in each write mode, in one transaction.** `replace` puts the SELECT's rows in place of all the rows there were; `append` adds them; `merge` adds a row whose `mergeKey` is new and changes a row that has it, only where a value changed, keeping the row's ID. Every row added gets an ID and a time; a merge moves a row's `updated_at` only when the row changed. People and apps reading the table see the rows there were until the run is done, never an empty table.
- **A model's tests can hold its rows back.** `not_null`, `unique`, `accepted_values` and `references` run in the run's own transaction, on the rows it wrote (for `unique`, on the whole table). When one fails, nothing the run wrote is kept: the run ends as *Tests failing*, apart from *Failed*, and keeps a few of the rows that broke each test.
- **A merge whose key the SELECT repeats writes nothing**, and says which key, how many keys repeat and in how many rows, with a few of them.
- **A run that changed its table sends one `platform/table-changed` event**, with the table, the model, the run, the write mode and how many rows were added, changed and taken away. A flow or a script can start on it. A run sends no `platform/row-changed`, and a run that changed nothing sends nothing.
- **Only a model's own run can write its derived table, in the database too.** A script, a page action or a person that reached the table past the API's refusal is refused by the table's own write rules.

- **Models run by themselves, in order.** A model's `triggers` now start it: a `schedule` (cron and time zone, as any schedule) or `inputs`, which runs it once a table it reads has changed and then been quiet for `quietSeconds` (default 60), or has kept changing for `longestWaitSeconds` (default 600). A burst of writes starts one run, not one for each write. A schedule and inputs changed run what reads the model too.
- **Each start is a pipeline run, and each model in it waits for the models it reads.** A model whose input's model failed, or failed its tests, is *Blocked* and keeps the rows it had; the other models of the run go on. One run of a model runs at a time: a second waits behind the first and says so. A workspace runs at most two model runs at once.
- **Run a model by hand, from the console, the CLI or the API.** `volvel run <model> --tenant … --workspace …` runs it and follows the run until it ends; `--downstream` runs what reads it as well, and `--to <model>` runs only the models on the way to the ones named. The console's pipeline graph runs a model, with what reads it, or to chosen models, after showing what the run would change. `POST …/models/run` does the same. A run records where it was asked from: the console, the CLI or the API.
- **Pause a model, or a whole folder.** A pause holds its schedule and inputs changed, and the runs a model it reads would start after it; a person's Run still runs it. On the graph's drawer, or `PUT …/models/pauses/<path>`.
- **Model runs are in the run log.** Operate › Runs lists each pipeline run as a *Model* run beside scripts and flows, with filters for a pipeline (folder) and a derived table, cancel and run again. Its failures send the workspace's failure alert, as a flow's do, and the search finds a run by its ID.
- **A model's `freshness` is watched.** When its last successful run is older than `withinSeconds`, the model shows as stale and the failure alert is sent once, until a run succeeds again.
- **Live updates for model runs.** The workspace's event stream sends `pipeline_run` and `model_run` events, so the graph, the model editor and Runs change as runs go.
- **Reading and running model runs needs `model_run:read` and `model_run:write`.** The built-in roles that start and cancel flow runs (Workspace admin, Developer) can run models; every role that reads everything reads them.

- **Where a thing is kept is said one way.** Roles, members, environments, alerts, apps and the scripts list said "From repository", "From the repository", "Repository" or "Console". Each now says **In the repository** or **In the console**, and an editor's state says "In the repository" too.
- **A draft is marked one way.** Every list and editor marks a thing a draft makes as "Draft, never deployed", one it changes as "Draft" and one it removes as "Removing", in the same pill. Before, some lists drew a pill and others a dashed tag, sometimes in the same row.
- **A derived table says so.** A table a model builds is marked **Derived** in Data › Tables and on its page, its rows are read only ("Built by `sales/daily`. Change the model, not the rows."), and the pickers that write rows (a form, an action that makes a record, a page's record, a new page, a reference column) leave it out and say so.

- **Write a model in the console.** A model opens in its own editor (`…/pipelines/edit/<path>`): the SQL on the left, every other setting of the model in the drawer on the right, and a preview below. The drawer has what the model reads and what reads its table, how it writes and its merge key, what starts it, how fresh it must be, its tests, notes on its columns, its index and who sees its rows. Every setting is in the file, and the Source view shows the whole file as it is committed to the repository.
- **Checked as you type.** The editor runs the checks every deploy runs, in the words `volvel build` uses. A problem in the SQL is marked on its line; a table that is not there is marked as well, with the nearest names to use in its place. The tables it reads appear as you type, and the editor completes tables, columns and the functions a query may call.
- **A preview before it runs.** Preview runs the SELECT on a sample, read-only and as you (your access to rows applies), with a row limit, and says how long it may take. It lists the columns the model's table will have and, for a merge, whether the key picks out one row each. `POST …/models/preview` does the same from the API, and needs `sql:read`. `POST …/models/check` now also returns the tables the SQL reads and the columns it gives.
- **Saving keeps a draft,** as every editor does; it is checked again when it is deployed. A model kept in the repository's code is shown read-only. New model asks for the pipeline (a folder), the name, how it writes and the table it reads first, and starts as a model that passes the checks. A table's page has **New model reading this**. Renaming a model lists the models, apps and dashboards that read its table first.
- **What reads a table now includes models.** `GET …/references` lists a model as a reader of each table its SQL names.

- **See how your models feed each other.** A workspace's pipeline graph (`…/pipelines/graph`) draws each model and the table it builds as one card: what starts it and how it writes above, the table's status, rows, tests and where it is kept below. The tables a model reads are plain cards before it, and a model runs after the models it reads, left to right.
- **Drafts on the graph.** In a dev workspace, **With drafts** shows the graph as it will be once your drafts are deployed: a model a draft makes has a dashed card, a connection only a draft makes is dashed, and a legend under the graph says so.
- **Large graphs stay readable.** Find a model or a table, show only the models that are failing or stale, focus on a model's neighbourhood a number of levels up and down, and collapse a folder into one card that says how many models it holds and the worst status among them. The map of the graph is there as in the flow editor.
- **A list of the same graph,** in run order, for the keyboard, screen readers and phones: each model with its folder, status, what it reads and what reads it. On a phone the graph is this list.
- **Choosing a card opens its drawer,** with its status in words, how it writes, its tests and starts, what it reads and what reads it, and **Open editor**. From a tablet up, **Run**, **Run with what reads it** and **Run from here to…** (which highlights what the model reaches) show first which tables the run would change, then start it.

- **Build › Pipelines lists your pipelines.** A pipeline is a folder of models, and the new Pipelines screen shows one row for each: how many models it holds, its health (the status of its worst model), its last cascade, what starts its models (a schedule with its time, inputs changing, or by hand) and whether they are kept in the console or in the repository. A dev workspace shows what its drafts add, change or remove. Choosing a row lists its models and opens the folder's graph. With no models yet, the screen says what pipelines are for and how to add a model here or from the repository.

- **A pipeline run has a page of its own.** Open a model's run from Operate › Runs, a derived table's History or a notice after Run, and its page lists the models of the run in the order they run, and draws them as a graph, each with how it ended, what it wrote and how its tests went. It says which model failed and why, and opens on that model.
- **Each model's run, on the same page.** What started it and from where (by hand from the console, the CLI or the API, a schedule, its inputs changing, a retry), when it waited, ran and ended, the rows it read from each input, the rows its SELECT gave and how many were added, changed and removed, each test with a few of the rows that failed it, and the statement that ran. A model that was blocked or is still waiting says what it waits for. Its address, `…/pipeline-runs/<id>/models/<model run id>`, can be shared, and survives a reload.
- **Cancel, and three kinds of retry.** A run that goes on can be canceled. One that ended can be run again as it was asked, or only what failed (the models that failed, failed their tests, were blocked or canceled), or from one model: that model alone, or with every model of the run that reads it. Each retry is a new run that says which run it retries; every model reads its inputs again. The API's `POST …/pipeline-runs/<id>/retry` takes the same choices: `{"only": "failed"}`, or `{"model": "<path>", "downstream": true}`.

- **The deploy review says what a model change does to its table.** Before you deploy drafts in the console, promote a version, or run `volvel deploy --preview`, each model that changes is listed with what changed in it (its SQL, write mode, merge key, rules), whether its table is rebuilt from scratch at its next run or carries on with the rows it holds, the columns added, changed or retired and what that means for those rows, and the models, apps, dashboards and saved queries that read it. A model whose table changes because a table it reads changed is listed too. The deploy's summary keeps the same list, as `models`.
- **It warns when a derived table's row rules are looser than an input's.** A model reads every row of the tables it reads, and its table has row rules of its own. When those are open while an input's are not, or rules while an input keeps each person to their own rows, or simply different, the review says to check them before deploying.
- **It says when a model's change costs rows.** Switching a model to replace says how many rows its next run drops. In an append or merge model, a new column and a column whose type changes are empty on the rows already there, and the review says how many. A column the SQL gives as `numeric` (what `avg` gives) is kept as a number, about 15 significant digits, and the review says so.
- **A merge key the rows repeat is refused with the values.** Changing a merge model's key to columns its rows already repeat is refused before anything is deployed, and the refusal names the first repeated values and how many rows hold each.
- **Saved queries now count as readers of the tables they read**, on a table's page and wherever the console says what uses a table.
- In the console, a refused deploy that names a model links to the model's editor.

- **A derived table's page says what built it and what reads it.** In Data › Tables, a table a model builds opens on a page that gives its status in the pipelines' words (Never built, Fresh, Stale, Failed, Tests failing…) with what readers see now, when its rows last changed, the model that builds it and whether that is kept in the console or in the repository, and the models, apps, dashboards and queries that read it. Its tabs are Rows (read only), Schema (its columns, the columns its model's SELECT dropped with when they left, and everything that reads it), History (each run that wrote it, with the rows it added, changed and removed) and Tests (each test with its last result and a few of the rows that failed it). Until the model has run, History and Tests say so.
- **A retired column says when it left**, on every table's definition.
- **A long name is never cut.** A page's heading, and the sentence that says which model builds a table, wrap a long path instead of running off the edge of a tablet's or a phone's window.
- The API's `GET …/tables/<path>` also answers `changedAt` (when a statement last wrote the table), `retiredAt` on each retired column, and, for a derived table, `model`: its write mode, merge key, tests and newest runs.

- **The assistant runs models.** Ask it to run a model, alone, with every model that reads it, or only the models on the way to the ones you name. Its card names each model in the order they run, and nothing runs until you press **Do it**, in Auto too, unless a tenant admin listed each model it runs. Once done, the card shows how the run is going and links to the pipeline run, which records that it was started from the assistant, by you. It needs `model_run:write` in the workspace.
- **The assistant says how a derived table stands.** When it tells you which model builds a table, it also says the model's status and its last run: how it ended, when, the rows it wrote and a link to its pipeline run. Only for someone who may read the model's runs (`model_run:read`).

- **The assistant drafts models.** Ask it for a model and it saves a draft, the same one the model editor saves, with the check every deploy runs. Its card shows the model's file with the SQL, how it writes its derived table ("Merges on sku.", "Replaces all rows.") and what reads that table. A model a deploy would refuse is still saved as a draft, and the card says the first problem, on its line and column of the SQL. With the model open in its editor, the change lands there by **Apply**, and you keep it with **Save**. The assistant can also propose deleting a model: its derived table and rows stay.
- **The assistant says where a number comes from.** Ask where a table's figures come from, and it reads which model builds the table, the model's SQL and the tables it reads, and follows them back. It also says what reads a table: models, apps, dashboards, queries and scripts. A model's SQL is shown only to someone who may read the workspace's resources.
- **An editor says your assistant once.** When the assistant worked on the same draft from two of your chats, an editor's header said "The assistant is preparing a change to this model." twice. It says it once.

- **Pipelines are documented.** The documentation explains what models, derived tables and pipelines are for, how each write mode treats the rows, what a test that fails keeps, how fresh a table must be, and what starts a model and the models that read it. It shows how to write a model in the console and in a repository, schedule one and run it with what reads it, find out why a run failed, and take over a model kept in the repository. The reference covers the model file and `defineModel`, `volvel run`, the routes, the settings and the `platform/table-changed` event, and the screens: Build › Pipelines, the pipeline graph, the model editor, a derived table's page and a pipeline run's page, with its retry choices and the workspace's **Model runs at once**.
- **Fernhill has a pipeline.** The example's `revenue` folder holds two models: `revenue/daily_by_clinic` merges each clinic's invoices for each day, on the hour, with tests that its clinics are the three; `revenue/clinic_summary` reads it and gives each clinic's totals. The seed deploys them with the rest and runs them once, so a fresh Fernhill shows a pipeline with rows.

- **A model is kept where it was last deployed from.** A model deployed from your repository (`volvel deploy`, CI, or a git sync pull that changes it) now shows **In the repository** in Build › Pipelines, on the pipeline graph, in its editor and in search, and its editor is read-only until you choose **Take it over**. Once a taken-over model's draft is deployed it shows **In the console**, and a deploy of the repository is refused until `volvel pull` brings the change back, or `--force` takes it back. A model made in the console shows **In the console**. Other resources kept as files show what they did before.

- **Model runs at once is a workspace setting.** A tenant admin sets it under the workspace's settings, beside the run limit: from 1 to 10, 2 until it is set. More at once means more load on the database. The runner uses a new value from the next model it queues, without a restart, and the change is in the audit log with the other settings. `PATCH …/workspaces/<id>` takes `modelRunsAtOnce`.
- **A run is found by the ID Runs shows.** The search palette and Runs' search find a script, flow or model run by the last 8 characters of its ID, as the list shows them, as well as by its whole ID or its first 8 or more; cancelling what Runs' search shows cancels the same runs.
- **The pipeline graph is read in run order.** Tab goes through its cards left to right, then top to bottom, as the models run, and a flow's graph in the way it runs. A drawer that opens over a graph or a list, on a tablet or a phone, puts the focus on its title, as it does beside the list, not on the first control inside it.
- **Counts and permissions in words.** A model's card says "1 row", not "1 rows", and so do a pivot's description and an import's summary. A control held back for lack of a permission says what the permission lets a person do, then its name: "Starting a run of a model takes the permission to run models (`model_run:write`)".

- **In Auto, the assistant runs listed models without a card.** A model a tenant admin listed, or a model in a listed folder, runs by itself in Auto, and the chat and the audit log say Auto ran it, as for a script. A run of several models, such as a model with what reads it, goes without a card only when every model it runs is listed. Otherwise it waits on its card, which says which models are not listed.

- **A query no longer waits behind a long one after a table changes.** When a deploy, an import
  or a restore changes a table, only that table is made ready for queries again, so a dashboard
  still reading another table holds nothing up. A query of the changed table waits at most
  5 seconds for a query still reading it, then answers 503 "busy" with `retry-after`: try it
  again in a moment.
- **A table that was queried can have a column's type changed, or a retired column or table
  purged.** These failed with a server error once the table had been read by a query.

- **New model is offered only to someone who may make one.** Build › Pipelines (its header, its empty state and a folder's **New model here**), a table's **New model reading this**, and the model editor's page for a model that is not there no longer offer a new model without `resource:write`, the permission the editor's Save takes. The empty state says who adds models instead.
- **The pipeline graph's "Only failing or stale" filter** is not offered when the runs of the models cannot be read, as nothing is known to be failing or stale. The notice above the graph says why.

- **A derived table's History says what its last run wrote.** It no longer says "Not run yet." above runs that ended. A model whose runs the screen does not know says nothing about them.
- **A model's Read by says what each run writes** when there is no draft, instead of "Once deployed, this draft changes 1 table."
- **Build › Pipelines without the permission to read model runs** says so, and shows no status, rather than calling every model Never built.
- **A run whose tests failed keeps its counts.** The run's page shows the rows read from each input and the rows the SELECT gave, and says nothing was kept. In the API, `rows.inserted`, `rows.updated` and `rows.deleted` of such a run are `null`.
- **A run past `MODEL_TEMP_FILE_LIMIT_MB`** says that setting stopped it, not "an error of Volvel's own".
- **Runs:** **Cancel N queued** counts only the script runs it cancels, and **Cancel by age…** is offered only to someone it can cancel runs for. A model run's target is no longer cut short at 1440 px. `GET …/activity` also answers `kindStateCounts`.
- **The model editor:** Ctrl+Enter in the SQL previews as many rows as **Rows to preview** says, and a new test or a merge key is not offered a column the SQL no longer gives.
- **The search palette** names a run's kind once: "Model run · sandbox · succeeded". The search API's `hint` for a run is its status alone.
- **The CLI:** `volvel run <model> --to <model>` names the `--to` model that is not deployed, and `volvel runs <id>` shows a pipeline run, with how each model ended, as Ctrl+C during `volvel run` suggests.
- **`volvel deploy`** no longer says a console take-over is undone for a model moved from its file to code, and a removed model's file brought back says its table comes back with its rows.

- **Retry what failed names the models from Runs too.** In Operate › Runs, a model run's
  **Retry what failed…** now lists the models it runs again before you confirm, as the run's own
  page does. It says so while it looks them up, and if it cannot, it says why and offers
  **Look again**.

## 0.9.1, released 2026-12-04

### For operators

- **Moving to another page no longer makes the assistant send the whole chat again at full price.**
  The assistant's instructions stay the same for the whole conversation. The day, the screen and
  whether the chat is in Auto now go with each message. So a message sent from another page, on
  another day or after turning Auto on still reads the conversation so far from the provider's
  prompt cache.

- **Long chats cost less.** Once the tool results a chat sends back to the provider pass about
  40,000 tokens, the oldest are sent as a one-line note ("Left out to save room: what read_page
  answered at step 3 of this chat. Call read_page again to see it now."), all but those of the
  last few steps. The note moves in large steps, so the provider's prompt cache holds between
  them. The chat as it is kept and shown is not changed, and the assistant reads a page again
  when it needs it. `ASSISTANT_TRIM_AT` sets the threshold, from 1000 to 1000000 tokens.

- **A tenant admin sets how hard the assistant thinks.** **AI assistant** has a new setting,
  **Thinking**: Light, Standard or Thorough, each with what it costs. Providers bill thinking as
  tokens written, so Light spends the least and Thorough the most. Each provider is sent its own
  setting: Claude's effort, OpenAI's reasoning effort, Gemini's thinking level (a thinking budget on
  Gemini 2.5). A model that doesn't think is sent nothing. Every tenant starts on Standard, which
  sends Claude, OpenAI and Gemini 3 the `medium` setting: before, nothing was sent, and some models
  thought harder by default.
- **Usage says what was used at each setting.** **Usage this month** adds a line, "By thinking:",
  and the usage API a `thinking` field. Each assistant message keeps the setting it was written
  with.

- A migration adds the cached count to each conversation, filled from its kept messages, and to the month's counter, which counts it from this release on.

- **The console's code editor uses a DOMPurify with the latest security fixes.** The editor cleans
  the HTML it shows (hovers, suggestions, messages) with DOMPurify 3.5.0, the version the console
  already uses for diagrams, which fixes advisories GHSA-qm7q-q8h9-jg8q and GHSA-hrxw-jjj6-2g2j.
  The editor's own release still carried 3.4.17. Nothing to do beyond upgrading.

### For tenant developers

- **The assistant sends a smaller tool list each step.** Its tool schemas leave out the form
  keywords only the console uses (`x-order`, `x-pick`, `x-row-of`) and field titles, and the
  reading tools no longer repeat `workspace`: they read the workspace you are in, and you can
  still ask about another one by name. The assistant is not offered the built-in step scripts
  (`core/…`) or seed scripts (`setup/…`) to run, and reads runs with `read_run` and
  `read_flow_run` only. MCP lists every tool as before.

- **The assistant runs any script or flow with one tool.** It has `run` for scripts and `start`
  for flows, each given the path and the input, and `describe`, which says what a script or flow
  takes and whether you may run it. `list_resources` marks what you may run or start. An input
  that does not fit what the script or flow takes is refused before any card, with every problem
  said, so the assistant can correct it. Everything is still decided by path: the card names the
  script or flow and its inputs, a tenant admin's list of what Auto runs by itself still applies,
  the audit log and the run still say "via AI assistant", and a recently renamed path still
  reaches what it names now. The tool list no longer grows with the workspace. MCP still offers a
  tool for each script and flow.

- **What the assistant reads costs fewer tokens.** On Fernhill:
  - Reading a flow, script or table gives its draft when one waits, otherwise what is deployed, and
    says whether the two differ. Before, it gave both. A flow with a draft is about half the size.
    The assistant can ask for what is deployed, or read one step of a flow or one column of a
    table. JSON Schema boilerplate (`$schema`, patterns that only restate a format, and the
    largest-integer bounds) is left out, so the assistant no longer copies it into drafts.
  - Rows come 10 at a time unless the assistant asks for more. `created_at` and `updated_at` are
    left out unless it names them. A reference gives the display of the row it points to, with
    its ID, when you may read that row.
  - A flow run is summed up: each step's state, a for-each's items counted, and the failed and
    waiting steps in full. The assistant reads one step, or one item, when it needs more. A run
    of 100 items went from about 23 KB to under 1 KB.
  - Run and flow run lists give 20 runs unless the assistant asks for up to 50, and each run is
    shorter. A flow run gives its state only, not a status as well.

- **The assistant changes part of a flow or a table, not the whole of it.** To retitle a step, remove one or add a connection or a column, it now sends only that change, so a small edit to a large flow costs a fraction of the tokens it did and leaves the rest untouched. The card shows the same diff as before, and **Do it** saves the change over the draft you saw: if someone saved the draft since, it is refused as before, and nothing is saved. A new flow or table, or a large rewrite, is still sent whole.

- **The assistant drafts dashboards, apps, pages of documentation, saved queries, schedules and
  triggers, as well as flows, scripts and tables.** Ask it for a stock dashboard, a page for the
  front desk, a handbook page on returns or a nightly check, and it saves a draft by its path,
  the same draft the editor saves, with the same checks. It still never deploys, and drafts
  nothing in a production workspace. Someone who may write only apps, or only documentation, can
  have it draft those alone.
- **The card says what a draft will do once it is deployed, when that reaches outside:** a
  schedule that starts runs on its own, a webhook or form at a public address, page actions that
  run scripts or change rows, an app or documentation site anyone can open without signing in.
  The assistant never reads or says a webhook's address or secret.
- **Apply works in more editors.** With the dashboard, the app's pages, the page of
  documentation, the saved query, the schedule or the trigger open, **Apply** puts the change in
  the editor as one step to undo. A page of documentation and a saved query keep it unsaved until
  you press **Save**.
- The assistant's three draft tools are now one, `draft_resource`, which makes each request it
  sends smaller.

- **The assistant cancels runs, and pauses or resumes triggers.** Ask it to cancel a run or a flow run, or to pause or resume a schedule, webhook, event trigger or form, in the workspace you have open. Each waits on a card for **Do it**. A cancel's card says what the run has done so far, and that canceling cannot be undone; it waits for you in **Auto** too. Once done, the card links to the run or to the trigger. It needs the same permission as doing it yourself: `run:write`, `flow_run:write` or `trigger:write`, and the audit log says it was done via the AI assistant.

- **The assistant reads your data sources.** Ask it about an external database bound to the
  workspace and it lists its tables, describes a table's columns, reads rows (ten unless you ask
  for more, up to 50) and counts or totals them. It reads them as the data-source browser does,
  with your `data_source:read` permission, and only reads: it never writes rows to an external
  database. It never sees the data source's address, user name or password, and it treats what is
  in the rows as data, not as instructions. In a tenant with no bound data source, nothing changes.

- **The assistant sets up a data source or a connection.** Tell it where the database or service is, in the workspace you have open. It shows a card with a field for the password, token or key, and you type it there: it goes from your browser to the instance, sealed, and never to the assistant. The card waits for **Do it** in **Auto** too. In a dev workspace it also saves a draft of the data source or connection; in production it only binds. Afterwards a data source is checked and a connection is tested, and the card says what was found. It needs `data_source:write` or `connection:write`, and the audit log says it was done via the AI assistant, without the password.
- **The message box warns before it sends a password or key.** If what you wrote looks like one, it is not sent: a warning offers **Remove it** or **Send anyway**.

- **The assistant makes, changes, shares and deletes your own dashboards.** Ask it to make a dashboard, or to change, share or delete one of yours, in the workspace you have open. A new or changed dashboard waits on a card that shows what changes, and is checked as the dashboard editor saves it. In **Auto** it is saved by itself, and **Undo** puts it back while nobody saved it since: a dashboard of yours keeps no earlier versions. Sharing or stopping sharing always waits on a card, in Auto too, and the card names who sees it now and who will. Deleting always waits too, and its card says it cannot be undone. It works only on your own dashboards, needs `dashboard:write` and your own sign-in, and the audit log says it was done via the AI assistant.

- **Setting a draft aside from the assistant no longer fails while a deploy runs.** When a
  deploy of the same workspace was settling its drafts, pressing **Do it** on the assistant's
  card to set a draft aside could fail with a database error. It now waits for the deploy and
  then sets the draft aside.

- **The assistant can propose deleting a resource, or setting a draft aside.** Ask it to delete a
  script, flow, table, app or other resource in a development workspace, and it saves a draft
  that deletes it: nothing is removed until someone deploys the drafts from the **Deploy**
  screen. It can also set a draft aside, as the Deploy screen's **Set aside** does. Both always wait
  on a card for you, in **Auto** too. The card names what in the workspace uses the resource,
  such as the flows that call a script or the dashboards that read a query, and says how to bring
  it back. It needs `resource:write`, never works in a production workspace, and does not delete
  a table's rows, connections, data sources, roles or bindings. The audit log says it was done
  via the AI assistant.

- **The line under a reply says when the assistant read a data source**, such as "Read 10 rows of
  `invoices` in the data source `erp`", so a read of an outside database is never taken for one of
  the workspace's tables.
- **The Auto switch, and Auto allowed on the AI assistant screen, name everything Auto still asks
  about:** running, pausing, canceling, approving, sharing, binding and removing.
- **What the assistant sends each step is smaller, while it can do more.** On the Fernhill
  example, the tools alone were about 7,200 tokens a step in 0.9.0, and grew with each script and
  flow. In 0.9.1 the tools and the instructions together are about 6,000 tokens, and stay the same
  however many scripts and flows a workspace holds.
- The assistant's documentation says what each action needs and reaches, what it sends when it
  reads a data source or sets one up, and what the token changes mean for cost.

- **One scroll bar in the Help and Assistant panel.** A long chat no longer scrolls the whole
  console beside the chat's own scroll bar. The panel stays put: its tabs and the chat's title
  stay at the top and the message box at the bottom, and only the conversation, or the page of
  help, scrolls.
- **Each tab keeps its place.** Going to Help and back, opening another chat from **Chats** and
  coming back, or closing the panel and opening it again leaves the chat and the help where you
  were, until the page is reloaded.
- **Back to chat.** A link to the help in a reply opens it with "Opened from your chat" and a
  **Back to chat** button, which returns to the same chat at the same place.
- **New messages while you read up.** A "1 new message" pill above the message box takes you to
  them, and the **Assistant** tab shows a dot while the assistant did something you have not seen.
- The tabs and the close button are now at the top of the panel. Home and End move
  between the tabs as the arrow keys do, and Esc closes the panel from its tabs too.

- **Resize the Help and Assistant panel.** Docked beside the work, the panel's left edge can be
  dragged, from 340 px up to half the window, with its width shown beside the edge while you
  drag. A double-click puts it back to 420 px, its new starting width. With the keyboard, Tab to
  the edge ("Resize the panel"), then the arrow keys change it by 16 px and Home puts it back.
  Over the page on a tablet, and on a phone, the panel keeps its own width.
- **The panel is kept for the browser tab.** For each tenant, the tab remembers whether the panel
  is open, its width, its tab, the page of the help and the chat. A reload opens it as you left
  it, without taking focus from the page, and the Help and Assistant buttons, F1 and ⌘J open it as
  you last had it. Nothing of it is saved on the server, and signing out forgets it.
- The panel now slides in and out a little quicker, and when your system asks for reduced motion
  it fades instead.

- **Pop the Help and Assistant panel out.** From 768 px wide, **Pop out** in the panel's header
  makes it a window over the page, and the page gets its full width back. Drag the window by its
  header (it snaps to the edges and corners of the browser window), resize it from any edge or
  corner down to 320 × 360 px, and **Dock** puts it back beside the work at its last width. With
  the keyboard, its grip moves it with the arrow keys and resizes it with Shift and the arrow keys.
- **Minimize it to a pill** that says what the assistant is doing, such as "Assistant · working,
  step 3". A click brings the window back as it was.
- The window stays open as you move between screens of the same tenant, with its place, size,
  tab, chat and scroll, and a reload puts it back. Leaving the tenant closes it and forgets its
  place; your chats stay. On a phone the panel still takes the whole screen.

- **The assistant knows what you may do before it tries.** Its instructions carry a short summary
  of what your roles allow in the workspace you have open: per area (reading, drafting flows,
  scripts, tables, pages and docs, queries in SQL, running, starting, canceling, pausing
  triggers, deciding approvals, reading data sources, setting up data sources and connections,
  your own dashboards, deleting), yes, no, or only some paths, with the reason when it is no: the
  permission you lack, a production workspace, which takes no drafts, or the tenant's switch for
  code written in the console. It is
  not offered a tool you can never use there, such as a script's draft without `code:write`, or
  any draft in a production workspace. A new `can_i` tool, and `describe`, say whether you may
  read, run, start, draft or delete one path, and why not, without trying it. When you may not do
  something, it says so and that a tenant admin grants permissions, rather than proposing a card
  that would be refused. It is never more than you have: every tool still checks your permissions
  when it runs, and a refusal still gives the instance's words.

- **Several changes in one reply are decided in order, and the cards say so.** When the assistant proposes more than one change at once, only the first card has **Do it** and **Don't** (or **Apply**, or a question's answers). Each card after it says "After the one above." until the one before it is decided, and then the focus moves to its buttons. A screen reader hears the reason on the inactive buttons.
- **A refused press no longer locks the chat.** Before, pressing a later card first was refused and left that card saying "Refused" with no buttons, so the changes could only be set aside by writing again. Now a refusal of any kind is said on its card, and the other cards and the message box stay as they were. A card refused while it still waits, for example because you no longer have the permission, keeps **Don't**: declining it lets the next card be decided. Under the message box, "Writing again sets the waiting changes aside." says what sending does while changes wait.
- **API:** deciding a change before an earlier one of the same reply answers 409 with the code `not_in_order`, where it answered `conflict`.

- **The assistant knows up front that a resource defined in your repository is changed there.**
  Asked to change a script, flow or other resource your repository's code defines, it no longer
  tries a draft and fails with "The manifest is not valid: /body/source is required". `describe`
  and `can_i` say that it is kept in the repository and changed there, naming the file that
  defines it when the bundle carries it, and the assistant tells you to make the change there and
  deploy. It does not draft or delete such a resource. Once a person takes one over in its
  editor, the assistant drafts it like anything else.

- **Each chat says what it used.** In the assistant's **Chats** view, each chat that has had a reply shows its tokens in the same words as **Usage this month**, as in "12,400 sent · 9,800 cached · 300 written". The cached part shows only when the provider reported one. Only you see your chats, and so only you see these figures.
- **The Chats view no longer cuts off the focus ring.** A chat's **Delete** button, at the right edge of the view, showed only part of its focus ring, docked and in the floating window. The view now scrolls in the panel's body, inside its padding, as the conversation and the help do.

- **Usage shows cached input.** Under Governance › AI assistant, **Usage this month** now says how many of the tokens sent the provider read from its prompt cache, as in "62,000 sent, 46,000 of them from the provider's cache, and 4,000 written.", with a line saying what that means: each provider bills cached tokens at a fraction of the price of other tokens sent, and they still count toward the cap. Each of the people who used the most shows theirs too, "50,000 sent · 46,000 cached · 3,000 written". A provider that reports no cached figure shows none, not 0. The docs page *What the AI assistant costs* explains cached input.
- **API:** the usage (`GET /tenants/{t}/assistant/usage`), a conversation and each of its messages give `cached` beside `input` and `output` in their tokens: a number, or `null` when the provider reported none.

## 0.9.0, released 2026-12-02

### For operators

- **Volvel has a built-in AI assistant, and each tenant brings its own key.** A tenant admin
  chooses Anthropic (Claude), OpenAI (ChatGPT) or Google Gemini, pastes the tenant's own key and
  pays that provider; the instance holds no key of its own and pays for nothing. The assistant acts
  as the person who asks, with their permissions. Every change waits for them to
  press **Do it**, unless they turn on Auto, where only what can be undone runs by itself. Nothing is sent anywhere until a tenant admin sets it up and turns it on. The
  rules are decision 0010 (`docs/adr/0010-the-assistant-acts-as-the-person.md`), and the
  documentation explains what the assistant sends to a provider, what never leaves the instance,
  and what it costs.
- **You decide whether it is allowed.** `ASSISTANT_OFF=true` turns the assistant off for every
  tenant, whatever their settings say: nothing is sent to a provider. **Tenant powers** has a
  section "The assistant", to turn it off for one tenant. A tenant admin cannot turn it on again;
  only an operator can. With `ASSISTANT_OFF` set, the section says so and its button is disabled.
  `PATCH /tenants/{t}` takes `assistantBlocked`, from an operator only.
- **The control plane calls three fixed provider hosts**, a named exception to Rule 2 of decision
  0001 (the control plane reaches out only for what an operator configured): `api.anthropic.com`,
  `api.openai.com` and `generativelanguage.googleapis.com`, each only for a tenant that chose
  that provider, with that tenant's key only, and through the same egress guard as webhooks and
  connectors. A tenant chooses which provider, not where it is. A long reply is not cut at the
  guard's 10 seconds. Nothing reads `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `OPENAI_API_KEY`,
  `OPENAI_BASE_URL` or `GOOGLE_GENERATIVE_AI_API_KEY` from the instance's environment.
- **New tables:** `tenant_assistant` (each tenant's provider, model, sealed key, switch and cap),
  `assistant_conversation` and `assistant_message` (people's conversations), `assistant_action`
  (a change waiting for **Do it**) and `assistant_usage` (tokens per person and month, kept 13
  months). The migrations run on start, as always.
- **Two settings bound one reply of the assistant:** `ASSISTANT_MAX_STEPS` (20 calls to the
  provider, from 1 to 200) and `ASSISTANT_TURN_SECONDS` (300 seconds, from 10 to 3600, not counting
  a confirmed change's own wait). Past either, the reply stops and says which setting decides it.
- **`RETENTION_ASSISTANT_DAYS` sets how long conversations with the assistant are kept** after
  their last message, unless a tenant says otherwise: 90 days by default, from 1 to 3650. Instance
  health and Tenant powers show it with the other periods.
- **Proxies in front must not buffer** the assistant's replies, as for the run event stream.
- **For tests and walks, `ASSISTANT_SCRIPTS_DIR`** names a folder of scripts that a scripted
  provider plays in place of a real one, so no key is needed. Never set it in production. The
  browser suite's instance and Fernhill's walks use `examples/fernhill/setup/assistant-scripts/`.
- **Presence needs no table and no setting.** Each replica holds who is in which draft in memory
  for a few seconds, and the replicas share it on the Postgres channel the run event stream
  already listens on. `GET`, `PUT` and `DELETE /tenants/:t/workspaces/:w/presence/*` are new, and
  the tenant stream sends a `presence` event (`{k, w, p}`, never who) to callers who may read the
  workspace's drafts.

- **Tenant admins have two new settings** under Governance › AI assistant: whether Auto may be used (allowed by default; turning it off turns Auto off in every chat), and the flows and scripts the assistant may run without asking in Auto (empty by default). Both are audited, and travel with a tenant export.
- **`ASSISTANT_AUTO_STEPS`** (default 25, from 1 to 200) sets the most provider calls Auto makes by itself on one task.
- **The instance's log says why a provider refused a request.** When a person reads "The provider could not take this request." or another provider error, the log has "The provider answered with an error" at warn, with the provider, the tenant and the conversation, the status, the provider's error type and its message. Never the key, the request or what the person wrote. A tool whose schema a provider cannot take whole is logged once a reply, with the keywords it lost.

### For tenant developers

- **An AI assistant beside your work, with your tenant's own key.** Ask it about Volvel or the
  screen you are on, have it read your data, run a script, start a flow or decide an approval, or
  draft a flow, a script or a table. It acts as you, with your permissions, and nothing changes
  until you press **Do it**, or, in Auto, only what can be undone runs by itself. It never deploys. The documentation has "Set up the AI assistant" for a
  tenant admin and "Ask the assistant" for everyone given it.

- **Set up the AI assistant on one screen.** A tenant admin opens **AI assistant**, under
  Governance, chooses Anthropic, OpenAI or Google Gemini, pastes the provider's key and presses
  **Test key**, then chooses a model from the ones that key can chat with (the suggested one
  first, and marked), turns it on and saves. Speech, image, music, realtime and embedding models
  are left out, except one already chosen, which stays listed. The key is stored encrypted and never shown again. A monthly cap in tokens
  is optional: past it, the assistant says so and stops until the 1st. The same screen shows what
  the assistant used this month and who used the most, and how many members can use it.
- **The screen says what will happen first.** Turning the assistant off, removing the key and
  changing the provider each say who is affected before saving. A refused key, a provider that does
  not answer, and an assistant turned off by the instance's operator are each said in plain words.
- **Using the assistant is a permission of its own, and nobody has it yet.** A new built-in role,
  `assistant_user`, gives `assistant:write` (chat with the assistant, which acts as you and asks
  before every change) and `assistant:read` (see your own past chats). No wildcard gives either: a
  tenant admin's `*:*` does not, and no existing role changed. A tenant admin hands it out by
  binding `assistant_user`, or a custom role that names `assistant:write`, at the tenant, to a
  member or a group; **Give it to someone** on the screen opens Give access with that role already
  chosen. A tenant admin who wants the assistant gives it to themselves the same way.
- **The assistant's settings are their own permission too.** `assistant_settings:write` chooses
  the provider, the model and the key, turns the assistant on or off and sets a monthly cap of
  tokens; `assistant_settings:read` sees them, never the key. A tenant admin holds both, and
  `viewer` and `developer` read them. The API is `GET` and `PUT /tenants/{t}/assistant/settings`,
  `POST /tenants/{t}/assistant/settings/check` to check a key and list the models it can use, and
  `GET /tenants/{t}/assistant`, which tells anyone in the tenant whether they may use the assistant
  now. A key is checked with the provider before it is saved and is never shown again; changing the
  provider asks for a new key. Every change and every check is in the audit log under
  **Assistant**, without the key.
- **A tenant export carries the assistant's settings,** with the key sealed under the tenant's key
  as the repository's token is. An imported tenant arrives with the assistant turned off.

- **Anthropic.** A tenant admin gives a Claude API key; it is checked with Anthropic, and the
  models it can use are read from Anthropic each time, so a new Claude model appears without a new
  Volvel. Claude Opus 5.5 (`claude-opus-5-5`) is suggested when the key can use it; the admin
  chooses, and the tenant pays Anthropic for what it uses. Claude thinks before it answers when the
  model can (adaptive thinking), and its thinking is kept with the conversation so later turns
  work, but it is never shown. A refused key, a busy or failing Anthropic, and an answer Claude
  declined each end the reply in plain words. Each request uses Anthropic's prompt cache: the
  tools, the instructions and the conversation so far are read back from it at each step of a
  reply, at a fraction of the price, rather than sent again in full. The usage counts what was
  read from the cache as cached, as it does for OpenAI and Gemini, which cache by themselves.
- **OpenAI.** A tenant admin chooses `openai` with the tenant's own OpenAI key. Checking the key
  lists the ChatGPT models it can use, read live from OpenAI, so a new model appears without a
  Volvel release. `gpt-6.2-sol` (GPT-6.2 Sol) is suggested, or the newest Sol the key can use; any
  listed model may be chosen. Models that cannot chat, such as embeddings, speech and images, are
  left out. OpenAI keeps nothing of a conversation: each request asks OpenAI not to store it
  (`store: false`) and carries the whole conversation from Volvel's own copy, with OpenAI's
  encrypted reasoning sent back as it came. An OpenAI account out of credit says so: the assistant
  says the provider account has run out of credit and that a tenant admin can add credit or change
  the key, rather than asking to try again.
- **Google Gemini.** A tenant admin sets the provider `gemini` with a Gemini API key from Google AI
  Studio (not Vertex AI). The key is checked by listing the models it can use, read live from
  Google, so a new model appears without a Volvel release; Gemini 4 Neon (`gemini-4-neon`) is the
  one suggested. Speech (TTS), image ("Nano Banana") and music models are left out, and a name
  Google gives more than one model is shown with the model's id. The assistant's tools go to Gemini with their input schemas whole, as JSON Schema.

- **The assistant opens beside the work, in the help's slot.** A member given the assistant (the
  `assistant_user` role, or a role that names `assistant:write`) has an **Ask the assistant**
  button beside Help in the header, ⌘J or Ctrl+J, an entry in the palette and one in the account
  menu. It opens as a second tab of the panel where Help opens: docked beside the work on a wide
  screen, over the edge on a tablet, and the whole screen on a phone. F1 and ⌘J move between the two
  tabs, and each keeps its place; F1 pressed inside the assistant opens the help about the
  assistant itself. Nobody else sees any of it, a tenant admin who was not given the role
  included.
- **The reply is written as it arrives, and Stop ends it.** What arrived stays, marked as stopped.
  A reply cut short by a reload, a closed tab or a lost connection is not marked as stopped: it
  says it was cut off when the page closed, keeps what was written, and offers Continue.
  Links that leave the instance are marked, pictures in a reply are never loaded, and HTML is shown
  as words.
- **A failure says what happened, and keeps what was typed.** The provider's refusals, a busy
  provider, the tenant's monthly allowance, an assistant that is off or not set up, a lost
  connection and being offline each have a line of their own, and a message that was not taken goes
  back into the composer.
- **A reload or a shared link opens the same conversation.** The address says `?assistant=<id>`
  while the panel is open, and what is typed but not sent is kept for the tab.
- **Past chats are under Chats in the panel's header.** They are listed newest first, can be searched by title, opened, renamed in place and deleted, one at a time or all together, each with a confirm that says it can't be undone. The list says how long chats are kept. Someone who keeps `assistant:read` without `assistant:write` can still open the panel to read, rename and delete their own chats, but not send.
- **The assistant answers questions about Volvel from Volvel's own documentation, and links to the
  page.** It searches the documentation this instance carries and reads the pages, then links to
  each one so it opens in the help panel beside your screen. A page that moved is found where it is
  now. On an instance without the documentation it says so.
- **The assistant knows which screen you are on.** With each message the console sends where you
  are: the workspace, the screen, its help topic, the flow, script, table or run you have open, and
  the step selected in the flow editor. So "this step" means the one you are looking at. It never
  sends what the page holds (no field values, no rows, nothing you typed), and it gives the
  assistant no access you do not have. A message whose screen names another tenant's workspace, or
  a string over 300 characters, is refused.

- **The assistant reads your workspace, as you may.** Ask "which orders from yesterday are still
  open?", "why did last night's import fail?" or "what is waiting for my approval?" and it reads the
  answer with new tools: `list_resources` and `read_resource` (a definition as `volvel pull` writes
  it, and its draft's beside it), `list_tables` and `describe_table`, `read_rows` and `count_rows`,
  `list_runs`, `read_run`, `list_flow_runs` and `read_flow_run`. They only read, so they run
  without a card. Each reads through the same code as the API: your permissions, the table's row
  policy and the same filter as `GET …/rows/<table>`. It may name another workspace of the tenant
  by its slug, and reads it only as you may.
- **What it reads is bounded and masked.** `read_rows` reads at most 50 rows, 20 unless asked for
  more, and says when more were left out; "how many…" is answered with `count_rows`, without
  reading rows. A file column gives the file's name, never its contents. A value under a
  secret-named key, and anything a run was given as a secret, shows as `[redacted]` in rows, run
  inputs, outputs and logs, your own runs included. No answer is larger than 100 KB.
- **A refusal says what you lack.** "You may not read rows of `orders`: that needs `data:read`."
  Someone who may not read every run is shown the runs they started. SQL, external data sources'
  tables, secrets' values and the audit log are not read by the assistant.

- **The assistant runs scripts, starts flows and decides approvals, each confirmed in the chat.**
  It is offered the same tools as an agent over MCP, worked out from one list with the same checks:
  a script you may run, a flow you may start, and approvals you may decide. Each waits on a card
  that says what will happen ("Start `inventory/reorder` with sku SKU-118, quantity 40.", "Reject
  "Order 40 × SKU-118" in `inventory/reorder`, step `approve` with the comment "Price too high"."),
  and nothing starts or is decided until you press **Do it**. A value under a secret-named key shows
  as `[redacted]` on the card, and a long one is shortened.
- **Every change the assistant wants waits on a card in the chat.** The card says what will happen first ("Start `inventory/reorder` with sku A-102, quantity 40."), then where (a production workspace is marked as production), what it is given (a row named by its ID is shown as its table shows it, such as the stock line's item, when you may read it), and for a draft the change as a diff. Nothing is written until you press **Do it**; **Don't** leaves it undone. Neither button is focused for you, Enter in the composer never presses one, and Do it pressed twice writes once. A change to a draft that is open in an editor in your tab is **Apply**, which lands in the editor as one step to undo.
- **The card stays as the record.** It reads "Done by you", "You declined", "Refused:" with the instance's words (for example when your access was removed after the card was drawn), "Expired: ask again" after 30 minutes, or "Declined: you wrote again" when you sent a new message instead of deciding. A card that waits is drawn again after a reload, and a "Waiting for you" marker beside the composer leads to it.
- **What was made is a link.** A started run shows its state while it goes and links to its page; a decided approval links to its run; a draft has **Open the draft**, to its editor, where deploying stays your own act.
- **What the assistant read is shown quietly.** Each read is one muted line in plain words ("Searched the docs for 'approval'", "Read 20 rows of `orders`"), and reads in a row fold into "Read 3 things". Opening one shows the tool, its arguments and what came back, masked as the instance returned it.
- **Runs and approvals say they came from the assistant.** A run or flow run it started has
  `via: "assistant"`, the conversation's id and the action's id in its `trigger`. An approval it
  decided has `via: "assistant"` in `GET …/approvals/decided`, and the console's approvals history
  says "Maya Brooks decided via AI assistant". The audit entry names you, as for anything else you
  do, and the Audit log says **via AI assistant** on the entry's line and "Maya Brooks via AI
  assistant" in its details, as the tenant's overview does under Recent changes. The audit API
  gives the same words as each entry's `viaLabel`.
- **Every decision says who made it and how, in one line, wherever it is shown.** A person is
  named with how they decided: "Jane decided via AI assistant", "Jane decided via MCP", "Jane
  decided from the mail", "Jane decided in a test run", "Jane decided from an app", or just "Jane
  decided" in the console or the API. A service account, such as an outside agent, is named alone
  whatever the route: "Nightly agent decided". The approvals history, a flow run's approval step,
  a retry's "Approvals kept", an app's approvals widget and a promotion request all say it the same
  way. A person is named by their name first, then their email. The history's **By** column is gone:
  the line sits under the decision, and wraps on a phone. The API gives the line as `text`
  (`decidedBy.text` in `GET …/approvals/decided` and on a promotion request, `decided` on a flow
  run's step and in a retry plan's `approvalsKept`, `decision.text` in the approvals widget's
  data), and `decidedBy.label` is now the name before the email. A flow's `decided_by` output is
  unchanged.
- **The assistant never reads a secret, your own runs included.** A run's output and error are
  masked before they reach the provider, whoever started the run. Over MCP, an agent is still shown
  its own runs as they are.

- **The assistant drafts flows, scripts and tables, and never deploys them.** Ask "make a flow
  that asks a manager to approve any order over $5,000" or "add a `notes` column to `suppliers`"
  and the assistant proposes a draft: a card says what it will save ("Save a draft of the flow
  `inventory/large-orders` (new). Nothing changes in the running workspace until someone deploys
  it.") with the change as a diff of the file `volvel pull` writes. Nothing is saved until you
  press **Do it**. It saves the same draft the editor would, with the editor's checks:
  `resource:write`, `code:write` for a script, a dev workspace only, and the draft you saw. If
  someone saved the draft after the card was made, **Do it** is refused in the editor's words
  ("Someone else saved this draft after you opened it…") and the assistant offers to propose it
  again from their version. Afterwards it lists the editor's problems and what a deploy would
  refuse, and links to the draft in its editor, at the first problem's step. A table's draft
  reaches the database only when someone deploys it from the Deploy screen.
- **The flow editor's problems and the assistant's are the same list.** The checks the flow
  editor draws moved into one shared checker, so a draft the assistant saves is described in
  exactly the words the editor uses. The editor shows the same problems as before.
- **Every editor shows who else is in the draft, the assistant included.** Beside the save state
  of the flow, script, table, query, app, dashboard, page and settings editors, a quiet line says
  "Maya Brooks is editing", "Amara Okafor is viewing", "You have this flow open in another tab",
  or "Devi Shah's assistant is reading this flow", then "…is preparing a change to this flow"
  while its change waits for Devi, then nothing once he decides it. It updates live, says nothing
  when you are alone, and is announced to screen readers only when someone comes, goes or starts
  doing something else. Only people who may read the draft see it, and only by name. Someone who
  closes the tab is gone at once; a tab that stops answering is gone within 30 seconds.
- **The assistant's change to a flow someone has open waits for Apply.** When the flow is open in
  its editor, by someone else or in another tab of yours, **Do it** is refused with who has it open
  (`draft_open`), and nothing is saved behind them. With the flow open in the tab you chat in, the
  card offers **Apply**, which lays the change on the editor as one step to undo, and the editor
  saves it.
- **The assistant never changes a draft someone has open.** The script and table editors now take the assistant's change by Apply, as the flow editor does, and Do it on a script or table that is open elsewhere waits for Apply there.
- **What an editor has open can be pinned to the palette.** In the editor of a script, a flow, a
  table, an app, a connection, a variable, an event, a schedule, a trigger or a data source, ⌘K now
  offers to pin it, as the script and flow pages already did.

- **Conversations with the assistant are kept for each person, and only they read them.**
  `GET /tenants/{t}/assistant/conversations` lists the caller's own, the latest first, a page at a
  time, each with its title, the workspace it was started in, when its last message was and the
  tokens it used. `POST` starts one, `GET …/{id}` reads it as a person does (its text, the tools the
  assistant used and what they answered, and why each reply ended, never a provider's own reasoning
  or signatures), `PATCH …/{id}` renames it, `DELETE …/{id}` deletes it, and `DELETE` on the list
  deletes all of the caller's in the tenant. Another person's conversation answers 404, a tenant
  admin's request included. Starting one needs `assistant:write`; reading, renaming and deleting
  your own need `assistant:read`. Both come with `assistant_user`. A service account's key is
  refused. A conversation with no title takes the first line of its first message. Keeping,
  renaming and deleting them is not in the audit log, as saved views are not.
- **A person's conversations go when they leave the tenant.**
- **Retention has a new period, Assistant conversations,** 90 days after a conversation's last
  message unless the tenant sets its own (`assistantDays` in `/tenants/{t}/retention`). A
  conversation goes whole, with all its messages.
- **A tenant export with history carries people's conversations;** one without history does not.
- **`GET /tenants/{t}/assistant/usage?month=YYYY-MM`** gives the tokens the assistant used in a
  month, in total and per person, to whoever may read the assistant's settings. Never what anyone
  said. It and the monthly cap read a counter kept per person and month, for 13 months, which
  deleting a conversation does not lower. A person no longer on the instance is listed with a null
  name and email.

- **The assistant answers as a stream, and every change waits for you.**
  `POST /tenants/{t}/assistant/conversations/{id}/messages` with `{ text, context }` answers as
  server-sent events, each with JSON `data`:
  - `text` `{delta}` as the reply is written;
  - `tool` `{id, name, phase, summary}` while a tool runs (`running`, `done` or `failed`), in words
    and never with its input;
  - `action` `{id, tool, summary, diff?}` for a change the assistant proposes;
  - `usage` `{input, output}` after each call to the provider;
  - `saved` `{messageId}` once the reply is kept;
  - and last `stop` `{reason, message}`. `reason` is `end`, `waiting`, `length`, `refusal`,
    `error`, `rate_limited`, `cap_reached`, `limit`, `stopped` or `cut_off`, and `message` says what happened
    and what to do.
- **Reads run at once; nothing is written until you press Do it.** A change waits as an action, and
  `POST /tenants/{t}/assistant/conversations/{id}/actions/{actionId}` with `{ decision: "do" }` or
  `{ decision: "decline" }` decides it, answering with the rest of the reply as a stream. Do it
  checks your permission again at that moment, makes the change as you, and the audit log records
  it as yours with `via: "assistant"`, the conversation and the action. Declining writes nothing. A
  change is decided once: a second press, from any tab, answers 409 `action_closed`, as does one
  that waited 30 minutes or was left when you sent a new message.
- **Refusals come before any stream opens,** as ordinary errors: `assistant_off`,
  `assistant_not_set_up`, `cap_reached`, `forbidden`, `conversation_busy` (one reply at a time per
  conversation) and `too_many_streams` (two replies at once per person).
- **Closing the connection ends the reply** and keeps what was written so far. To stop it, call
  `POST /tenants/{t}/assistant/conversations/{id}/stop` first, then close: the reply ends with
  `stop: stopped`. A connection closed without it, as when a page is reloaded or the network goes,
  ends it with `stop: cut_off`. A conversation read back has each message's `stopMessage` and the changes
  proposed in it, as `actions`.
- **API:** `GET /tenants/:t/assistant/conversations/:id` gives each action its `callId`, its `inputs` in words, its `workspace`, `wroteAgain` and `expiresAt`. The list of conversations gives `keptDays`. `GET /tenants/:t/assistant` adds `readChats: true` to `no_permission` for someone who keeps `assistant:read`. A change still waiting when a new message is sent is now `declined` with `wroteAgain: true`, not `expired`.

- **The Fernhill example turns the assistant on for walks.** On an instance with
  `ASSISTANT_SCRIPTS_DIR` set to `examples/fernhill/setup/assistant-scripts/`, `setup/setup.mjs`
  turns it on with the scripted provider, which needs no key. Maya, Rowan and Devi are given
  `assistant_user` on any instance; Amara is not, so a walk has someone who sees none of it.
  `.platform/demo.json` says whether it was turned on and who holds it.

- **Auto: the assistant works through a task by itself, and still asks before what it can't undo.** Turn on **Auto** beside the chat's composer, for that chat; every new chat starts in **Ask first**, where every change waits on a card. In Auto, reads and saving drafts run at once, and so does running a flow or script a tenant admin listed. Running anything else, deciding an approval, and removing or discarding anything still wait on a card. It never deploys, changes access or settings, or reaches a secret, in either mode. A draft open in someone's editor still waits for **Apply** there.
- **What Auto did is listed quietly in the chat**, each with its result and a link, and **Undo** on a draft it saved: the draft goes back as it was, unless someone saved it since. When the task ends, the chat sums up what changed.
- **The assistant asks when it isn't sure.** It asks a question, often with answers to choose, and waits for yours, in both modes and after a reload. You can choose, write your own, or not answer.
- **Auto stops after 25 steps on one task** and says so; say how to go on and it takes up to 25 more.
- **The audit marks what Auto did by itself** with `mode: "auto"` beside `via: "assistant"`, and a run it started carries the same in its trigger.
- **API:** a conversation has `mode` (`ask_first` or `auto`), set on create or with `PATCH`, refused with `auto_off` when a tenant admin turned Auto off. Its actions have `auto` and `undoneAt`, and `POST …/actions/:id/undo` undoes a draft Auto saved. A question is answered with `POST …/actions/:id` and `{decision: "answer", answer}`. `GET /tenants/:t/assistant` adds `auto` to `ready`.

- **A table is changed through a draft and a deploy, as a script or a flow is.** Making a table,
  adding, changing, renaming or retiring a column, its description, what stands for a row, its
  indexes and who sees its rows are saved on the table's page as a draft. The table, its rows and
  everything that reads it stay as they are until the draft is deployed. The page says a draft is
  waiting, what it changes against the live table and what deploying it would do, with **Deploy**,
  **Discard draft** and the draft's earlier versions; the **Deploy** screen lists it beside the
  other drafts. A new table is listed as **Draft, never deployed** until its first deploy.
- **A deploy says what data it hides before you make it.** Retiring a column that holds values,
  or a table that holds rows, is named in the preview with how many rows, in plain words. Nothing
  is dropped: the data is kept, and comes back with the column or the table.
- Rows are not drafted: adding and changing rows works as before. Bring back, take over from code
  and retire are drafts too. A production workspace takes no drafts; its tables change by
  promotion. `PUT …/resources/<table>` still writes a table at once, as it does every other kind
  of resource, for scripts and setup that call the API.
- **Tables made in the console are now promoted to production.** A deploy of drafts takes the
  workspace's console tables as they stand, as it takes scripts and flows, so promoting the
  workspace brings them to production. Before, a table made in the console stayed in that
  workspace. Check what your development workspace holds before its next promotion.

- **The app builder no longer says someone else saved your app when nobody did.** Changes made
  while a save was still on its way, or opening the publish check during one, sent a second save
  beside the first. The server refused it as someone else's, the builder showed "Someone else saved
  this app", and Publish stayed off until the page was reloaded. The builder now saves one change
  after another, as the other editors do.

- **An admin removed while their own change waited is refused as one who has left.** When two tenant admins remove or suspend each other at the same moment, one change goes through, and the other now answers 404 (no place in the tenant) or 401 (signed out), not 409 "that would leave the tenant with nobody who can change its access". The same holds for taking away a binding or a group membership: the change is judged by the caller's standing once it is its turn, so someone whose own access went first changes nothing. The tenant still always keeps one admin.

- **A retry that starts at once is no longer lost.** When a script with retries and no delay
  failed, another worker could take its next attempt in the moment the failure was being
  recorded. The run was then shown as waiting while that attempt ran, its result was refused,
  and the run waited until its time limit ran out before it was tried again or failed. The
  attempt is now kept, and its result recorded.

- **Enter saves a settings page.** Pressing Enter in a field of Retention, Governance › AI assistant, Branding, Environments, the instance's branding, push settings and a provider's settings now saves, as Save and ⌘S do. Before, the page's form had no submit button and Enter did nothing. A text area, a menu, and a form with its own button keep what Enter means to them.

- **A change that matters is judged by the caller's access when it is made, not only when it was asked.** Giving or taking a role, changing members, groups, roles or service accounts, setting a secret, a connection or a data source, deciding an approval, deploying, promoting, and changing the settings of the tenant or a workspace each check the caller's permission again inside their own transaction. If someone takes that permission away while the request is under way, the request now answers as it would have if it came after: 403, or 404 when the caller is no longer in the tenant. Before, it went through. Writing rows, saving drafts and starting runs are checked as before, only when the request comes in. A deploy waits for a change to access in the same tenant to finish, and holds one back, only when it brings roles or bindings.

## 0.8.2, released 2026-12-01

### For operators

- **A person's Attributes offer the names other people carry.** The **Name** field of an end user's **Attributes** lists the attribute names already in use, with how many people carry each, so `client_id` is not given as `clientid` to one person. A new name is kept as typed. `GET /tenants/{t}/end-users/attribute-names` (`end_user:read`) gives the same list.

### For tenant developers

- **A row rule's Attribute lists the attribute names your people have.** Pressing **Attribute** under **People with a matching attribute** lists every name your end users carry, the most carried first, with how many people carry each, and the built-in `email`. Typing narrows the list. A name no one carries yet is still taken, and the rule says "No one has the attribute clientid yet. The rule lets no one in by it until someone does.", so a misspelt name is seen before it is saved. A known name says how many people have it. Reading the names needs what changing the rules needs (`resource:write` in the workspace): `GET /tenants/{t}/workspaces/{w}/attribute-names` answers names and counts, never a value.

- **A chart broken down by a reference comes in the order of its names.** Visits by clinic are drawn Hilltop, Northside, Riverside, by the name of the row each group points to, where they came in the order of the rows' IDs. A chart ordered **By name** sorts by those names too. A group whose row the reader may not read comes last.
- **Fernhill links clients and clinics with real references.** Every `clinic` (and a client's `home_clinic`) points to a row of `clinics`, and a pet, a visit and an invoice point to their `client`. The rules read through them: `clinic.code` in the person's groups, `client.code` against the `client_id` attribute, and `pet.client.code` on a visit request, so George sees only his rows and each clinic's front desk only its clinic's, as before. The clinics are named Northside, Riverside and Hilltop. The apps filter by the clinic's name, keep `f.clinic="riverside"` links, find visits and invoices by the client's name or code, and Clinic operations keeps its callbacks and its stock together by clinic. Scripts, events, the agent and the public form still name a clinic by its code. The Reorder button runs a new script, `inventory/reorder-line`, which says the line is low with its clinic's code. Run `setup.mjs --reset` to seed it again.

- **A row rule can read an enum column.** "A group named in a column" and "People with a matching attribute" now take an enum column as well as a text one: an enum is held as text, so a group's key or an attribute can be one of its values. The console's rule editor offers enum columns for both. A rule on "The person named in a column" still needs a text or ID column.
- **An enum column's filter offers its values.** In a table's rows, the filter box of an enum column lists its values as its cells read them, and finds rows by that label ("Checked in") as well as by the value it holds (`checked_in`). Before, only the value as spelled found anything.
- **An enum's condition choices say how many rows have each.** In the App Builder's "Only include rows where", the values of an enum column are ticked from its own list, each with its count of rows, as a text column's were.
- **A record's status chip is its `status`.** A detail or a sheet the builder makes shows a table's enum called `status` (or `state`) as the chip beside the heading, where it took the first enum of the table, such as a clinic.
- **Fernhill shows the table model as it is meant to be used.** Every table names a display column, so a reference reads as a name: pets as "Biscuit (George Lewis)", stock lines as "Canine DHPP vaccine, Northside". Statuses, species, visit reasons and stock categories are enums, picked from a list in Add row, filters and start forms. A visit points to its pet, an order to its stock line and a visit request to its pet by reference, and the copies of a pet's name and species on a visit are gone. Run `setup.mjs --reset` to seed it again.

- **A choice filter shows how many rows each value has.** A choice filter that reads its values from a table now shows a count after each name in the filter bar, such as "Riverside (25)". This works for a reference, an enum or a plain column. A screen reader hears "Riverside, 25 rows". The counts follow the page's other filters as they are set. Choosing a value does not change the other values' counts. The values listed stay the same, and one that no row holds under the other filters shows 0.
- **`filter-options` counts every kind of column and takes the page's filters.** Every answer now has `counts`, and an enum's values that no row holds count 0. `filters` (as `widget-data` takes them) and `zone` narrow the counts the way the page's filters narrow its inputs of that table.
- **The builder lists a column's values in "Only include rows where".** A text column or a **Row of another table** lists the values it holds under **Value**, before anything is typed. You see up to 50, the most common first, each with its count. Typing narrows the list. When there are more values than it shows, it says so, and typing finds the others on the server. A reference lists the rows it points to by their names and puts in the row's key. A value that is not in the list is kept as typed.
- **`column-values` lists a reference's rows and searches.** For a reference column, it gives the rows it points to by their key, with their display as `label`. It lists only the rows the person may read in that table. `search` keeps the values that contain the text.

- **Rows can be grouped by a reference.** In a List or a Table, **Group rows by** now offers a column that points to another table, such as a visit's `clinic`, and `config.groupRows.column` takes one. Each group is headed by the name of the row it points to ("Northside"), the groups come in the order of those names (**A to Z** or **Z to A**), and each says how many rows it has across every page. Rows that point to no row, or to one the reader's rules on the other table hide, are together at the end under "No clinic", never under an ID. Both tables' rules decide what each person sees.
- **A chart, a pivot and a table's groups name a reference's rows.** A breakdown by a reference column, such as visits by clinic, is drawn with the name of each row it points to, where it showed the row's ID. A summary's data now carries `names` (each row's display, by breakdown and ID) and `keys` (the value a link names the row by), and a tenant widget's view is given both.
- **A pressed bar or cell narrows by a link that lasts.** A group handed on by a chart or a pivot names a reference's row by its key, such as a clinic's `code`, with `groupOf` from `@volvel/widgets`. A page filter it narrows reads `f.clinic="hilltop"`, shows "Hilltop" in its box, and the link opens the same way after the rows are made again.

- **A page filter on a reference column offers rows by their names.** A choice filter whose `from` is a reference lists the rows it points to by their display, sorted by it, and only those the person's own rules on that table let them read. The `filter-options` answer gives each row's count of rows that point to it in `counts`, beside `labels`.
- **A filter link on a reference survives a reseed.** A reference filter's value, and the `f.<name>=` a link holds, is the other row's key: its display column when that is unique, or else its first unique column, such as a clinic's `code`. `f.clinic="riverside"` opens filtered the same way after the rows are made again, where a row's ID does not. An ID is still taken.
- **A search through a reference finds its row's name.** A search, or a text filter, that looks in a reference column matches the display of the row it points to ("north" finds the visits of Northside), not its ID. The other table is read once for the search, through its own rules.
- **A confirmation names a reference's row.** `{clinic}` in a confirmation's title or words is written as the name of the row it points to, and `{clinic.code}` as a column of that row. A field the table does not have, or a dot after a column that is not a reference, is named among the page's problems, and publishing or a deploy refuses it.

- **A reference field names its chosen row, wherever that row falls.** A form's reference field used to show a row's ID when the chosen row wasn't among the 50 it lists before you type. Editing an invoice whose client is past the first 50 is one example. The field now shows the row's name at once. The console's add-row and edit-row picker already did this. A chosen row that your row rules hide now shows as "A row you can't see" in both places, never as an ID.
- **Enter no longer sends a form by surprise.** When a reference field's list is open and no row is highlighted, Enter closes the list. Before, it sent the form.
- **`widget-choices` names chosen rows.** Pass `chosen` (row IDs, separated by commas, at most 50). The answer's `named` gives the ones the caller may read, by display name. In a widget, `choices(input, column, search, chosen)` returns them as `named`.

- **A row rule can follow a second reference.** A rule's `column` can be a path of up to three steps, two references and then the column it compares, such as `pet.client.code`: a visit request is read by the person whose client code is on the client of its pet. All three rule kinds take one. The tables on the way keep their own rules, which do not change the answer, and the chain is read once for each request, by its keys.
- **Each step of the path is checked, and named when it is wrong.** A deploy, and a save in the console, refuses a path with a step that is missing or is not a reference, a table that is not there, a last column that is missing or cannot be compared, or more than three steps. A column that any step reads, such as the pet's `client` as well as the client's `code`, cannot be removed or renamed while a rule reads it.
- **The rule editor offers the columns two references away.** In **Column**, under "Through pet, then its client, a row of clients", and the rule says it in words: "People whose client_id is in the code of the client of its pet may read the row."

- **A row rule can read a column of the row a reference points to.** Write the reference and the column in the rule's `column`, such as `client.code` or `clinic.code`: "The person named in a column", "A group named in a column" and "People with a matching attribute" all take one. A table can then link to another by a real reference and still decide who sees each row from what the other row holds. The other table's own rules do not change the answer, and the other table is read once for each request, by its keys.
- **A path that does not lead anywhere is refused, naming it.** A deploy, and a save in the console, refuses a rule whose path names a reference the table does not have, a column that is not a reference, or a column the other table does not have or a rule cannot compare. A column a rule reads this way cannot be removed or renamed from the other table while the rule reads it.
- **The console's rule editor offers the columns of the tables a table's references point to.** In **Column**, each reference has its own group, "Through client, a row of clients", and a rule that reads through one says so: "People whose client_id is in the code of its client may read the row."
- **See it as reads as the table does.** The rows it lists for a person or a group show a reference by the row it points to, such as "Willow (George Lewis)", and an enum by its label, where they showed an ID and the stored value.
- **Fernhill's visit requests keep no client code of their own.** Their rule reads the code of the client of their pet, `pet.client.code`, so the request a pet owner asks for in the portal is theirs by its pet, and Take a visit request asks for the pet alone. Run `setup.mjs --reset` to seed it again.

- **A table's filter boxes list the values their column holds.** In a table's **Rows** view, the box under a text column, a choice column or a **Row of another table** lists the column's values when you press it, type in it or press Down. It shows up to 50, the most common first, each with how many rows hold it, and says when there are more. Typing narrows the list, and the server finds the values past the first 50. Up and Down move through it, and Enter takes a value. A value taken goes after a `!` or the last `|` already typed. Anything else you type is kept as typed.
- **A filter box finds a row of another table by its name.** Typing `river` in a **Row of another table** column's box finds the rows that point to Riverside. Before, the box took only the row's ID and refused a name. `!riverside` leaves that row out, by its key or its name, and `!~side` leaves out the rows whose name contains "side". An ID and `empty` still work. Only the rows of the other table that you may read can be matched.
- **The rows API finds a reference by its row's key or name.** On a reference column, the `filter` of `rows`, `rows-export` and `aggregate` now takes the key or the display of the row it points to with `eq`, `ne` and `in`, beside its ID. `contains` and `not_contains` look in that row's display and key. Naming a row this way needs `data:read` on the other table, whose row policy applies.
- **The builder's value list has room.** In "Only include rows where", a column whose values are listed has its words ("is", "contains"…) in a select beside the field. The list under **Value** then shows about eight values before it scrolls, at any width. A form field's **Starts as** › **A value** lists a text column's values the same way.
- **A form's reference field says when there are more rows.** It lists the first 50 rows it may point to before anything is typed, as before. When there are more, it now says "Showing the first 50. Type to find others.", and it says when it is reading, when there is nothing to choose and when nothing matches. `widget-choices` answers `more` when there are more than 50, and a widget's `choices` gives it as `more` on the list it returns (the new `Choices` type).

## 0.8.1, released 2026-12-01

### For operators

- Setting the Fernhill example up again with `--reset` works. When the old tenant was deleted, its people's accounts lost their passwords, and the seed stopped when it tried to sign in as them. Now each person gets the demo password back through a one-time link. This works on an instance that doesn't send mail; where mail is set up, the seed says to start from a fresh instance.

- **Bundle format 6.** A flow whose step sets its own retries or time limit is built as bundle
  format 6. An instance before 0.8.1 refuses it, and the CLI says the instance does not read bundle
  format 6: upgrade the instance first. A bundle that sets none is built as before.

### For tenant developers

- **Beautify lays out an expression's maps and lists, and JSON.** In the flow builder's large
  expression editor, **Beautify** puts each entry of a long map or list on its own line, indented
  by two spaces; one that fits in 60 characters stays on one line, and everything else (strings,
  operators, comments) is kept as written. Shift+Alt+F does the same in any expression box, and
  Ctrl+Z (⌘Z) takes it back in one step. An expression that does not parse is left alone, and the
  button says what to fix. A laid-out expression saves as it is, and at rest shows its first entry
  and "+ N more". The JSON Schema boxes (a flow's "Edit as JSON Schema", a script's input schema, a
  connector's settings schema and an event's payload) have Beautify and Shift+Alt+F too.

- **A Branch reads as where it goes.** Its drawer says "Goes to `approve` when
  `quote · needs_approval` is true, otherwise to `place`." Its cases are listed in the order they
  are tried, each with its place ("1st") and its condition, and are put in order by dragging the
  handle or with Alt+↑ and Alt+↓. Under THEN, each way out (each case, otherwise, If it fails) is
  one row with the step it goes to and that step's icon. The card on the canvas says its case.
- **A case is edited beside its row.** The value's type decides what is offered: is true or is
  false for a yes/no value, is more than or is between for a number, is, contains or starts with
  for text. "+ And" and "+ Or" add a condition, "Write as an expression" takes you to the field,
  and the last test run says whether the run went this way. On a phone the editor is a sheet.
- **A Join says what it waits for, and why it is a problem.** It lists the paths that come in
  and what each gave. A join with only one path says so in red, in its sentence and under WAITS
  FOR. To go on as soon as one path arrives, connect the paths straight to the next step.

- **A flow canvas's zoom controls show their whole focus ring.** The controls stood flush with the
  canvas's corner, so the bottom button's ring was cut off along its edge. They now stand in from
  the corner by the ring's width, in the flow builder, on a flow's page and on a run's graph, so
  you can always see which control the keyboard is on. The "React Flow" link in the other corner
  draws its ring inside itself for the same reason.

- **Choosing Top to bottom or Left to right lays the flow out that way.** In the flow editor, a
  change of direction now tidies every step for the new way and fits the flow in view, where before
  the steps stayed put until you chose **Tidy up**. One Undo brings back both the old direction and
  every step where you had it. **Tidy up** is still there for tidying without changing direction.

- **An expression field shows what each value held, and offers what fits.** At rest, each value in
  a flow step's field reads with its sample from the last test run or the saved sample
  (`trigger · sku = "AMX-250"`), or its type when nothing has run. **Pick**, inside the field, lists
  what fits the kind the field takes first (For each's Items offers lists, with "3 items in the
  last test run") and grays out the rest with why; a text field also lets you type a value. Typing
  still works as before, and completion now puts what fits first and marks what doesn't with
  "is text, this needs a list". ↗ still opens the large editor.
- **An expression that can't be read says why in plain words.** `trigger.` reads
  `"trigger." needs a name after the dot` instead of "Expected IDENTIFIER, got EOF", in the
  editor, the flow's problems and a refused deploy.

- **A For each step reads as one sentence,** with what is missing in red: "Runs **no script
  yet** once for each item of `trigger · items`, one at a time. Gives a list of what each run
  gave. Then goes to `join`."
- **What it runs is A script or A flow.** A flow is either always the same one or the one each
  item names from a list, the same choice a Run a flow step has. Switching keeps Items, and one
  Undo brings back what the switch cleared.
- **Items is picked from the lists in reach.** Pick offers only lists, with the rest grayed and
  why. Where nothing in reach is a list yet, the picker says so and offers to write an
  expression.
- **Gives** says the list's entry type when the script's output is typed ("list of object").
- **The Options row reads "One at a time · stops at the first failure"**, or what you changed
  ("4 at once · keeps going past a failed item"). It opens the same Options editor a Script step
  has: how many at once, what a failed item does, retries and a time limit per item.
- With no script chosen, the Script box is marked and Input says "Choose a script to map each
  item onto what it takes." If the scripts cannot be read, Runs says so, with Try again.

- **The minimap shows each step in its kind's color.** In the flow builder, the minimap in the
  corner paints starts green, scripts blue, branch, join and for each violet, and approvals amber,
  so the shape of a large flow shows at a glance. A step with something to fix is outlined in red,
  and the chosen step has a thicker outline. The minimap follows light and dark as soon as you
  switch, and stays hidden on a phone as before.

- **The flow builder's minimap no longer covers steps on a tablet.** Below 1024 px wide the map is
  hidden, so no step sits under it after Fit or a change of direction. A map button on the zoom
  controls shows it again when you want it, and the browser remembers the choice. On a wide screen
  the map is always shown, as before; on a phone there is still none.

- **The command palette's Try again can be reached by keyboard.** When a search fails, the palette says so at the top of its list, with the request ID, and offers **Try again** as the first of its own lines: Enter asks again, the arrow keys move to it and away, and the focus stays in the search. A screen reader hears that the search failed once, and reads the list as before.

- The add-step picker lists the built-in steps in a group of their own. HTTP request, Send email, Read rows, Write a row and Publish an event are under **Built in**, between Your scripts and Flow, and are always listed in full. In 0.8.0 they came last in Your scripts, which shows only its first six scripts, so in a workspace with more scripts they appeared only when you searched for them. "N more. Type to find one." now counts only your workspace's scripts. If the built-in steps cannot be listed, their group says so, with **Try again**, and the rest of the picker is still offered.

- **The add-step picker's Try again can be reached by keyboard.** When the picker cannot list your scripts or the built-in steps, the group says so and offers **Try again** as one of the picker's own tiles: the arrow keys reach it from the search, Enter asks again, and the focus stays in the search. Tab still closes the picker. A screen reader hears "Try again: List your scripts" or "Try again: List the built-in steps". The message that your scripts could not be listed is now inside Your scripts, as the built-in steps' is, instead of above the list.

- **A schedule start gives `scheduled_for`, the time its run was due.** A flow started by a
  schedule reads `trigger.scheduled_for`, in ISO 8601, and keeps the slot's time even when the run
  started late, after a pause or an outage. A report for the day before the slot is
  `timestamp(trigger.scheduled_for) - duration('24h')`, where `now` would give the day before the
  late start. The editor completes and checks it, the start's Gives row shows it, and a misspelt
  field of it is refused at deploy. Fired now, or in a test run, it is the time the run was asked
  for, unless the test's input gives one.

- **A Script step with no script says so as a For each does.** Its sentence reads "Runs **no
  script yet**." with the gap in red, the Script box is marked, and the problem is said once,
  under Runs.
- **While the scripts are read, a Script step's Runs says "Reading the scripts…"**, and if they
  cannot be read it says so, with Try again. A For each says the same words in the same place.

- **A by-hand start's form is a list, one row per field.** Each row shows the label (with a dot
  when it is required), `trigger · name` and the kind of answer, and for a pick its choices.
  Clicking a row opens its editor beside it (a sheet on a phone): the label, the name in the flow,
  the kind of answer as tiles (Text, Number, Whole no., Yes/no, Date, Pick one, Row of, List,
  More…), and a follow-up question that changes with the kind. Renaming a field updates every step
  that reads it, as one change to undo. Drag a row by its handle, or press Alt+↑/↓ on it, to put the
  fields in order. **Preview** shows the form people will get. A form start uses the same list,
  without Row of and List.
- **A field can be a row of a table.** In YAML, give the field `x-row-of: <table>`; with the SDK,
  `rowOf("<table>")` inside `trigger.manual({ input: z.object({ … }) })`. Start and Test run offer
  that table's rows to pick from, later steps read the field as the table's row id, and a deploy
  refuses a table that is not there. A field can also be a **List** of text or numbers.
- **A schedule is chosen in plain terms.** Hourly, Daily, Weekly or Custom; the days; the time; the
  time zone. The cron line it makes is shown for reference and is edited under Custom, where a line
  that matches a plain choice reads as it. The next three runs are listed in the schedule's zone.
  The Schedules screen uses the same piece.

- **Every step's drawer in the flow builder reads like a sentence.** It starts with one line: the
  step's kind, its name with a pencil to rename it, how many problems it has, a ⋯ menu with
  Duplicate and Remove, and ×. Under it, a sentence says what the step does, written from its
  settings ("Runs `inventory/quote` with `trigger · sku` and `trigger · quantity`. Then goes to
  `route`."), and changes as you edit.
- **The same sections in the same order for every kind:** Runs, Input, Gives, Then, and the
  Options row. A section with nothing in it is left out.
- **Gives lists what the step gives,** field by field, with its type, the value from the last
  test run, and the steps that use it. **Reaches** is one row that opens to what the script may
  reach.
- **Then** has Next, If it fails ("Stop the run" or a step) and **+ Also go to**.
- **Problems sit under the setting they are about,** in plain words, and the count in the header
  takes you to the first.
- **Fields · Expression is on the Input heading.** Switching keeps the value: the fields become
  one map, and a map of fields is split back. An expression that is more than a map says so and
  stays one expression. Each switch is undone by itself.
- Help under a setting shows when it is empty, wrong or focused, not all the time.
- Remove is no longer a red button at the bottom of the drawer: it is in the ⋯ menu.

- **Each kind of step has its color, where you are looking.** Starts are green, scripts blue,
  branch, join, for each and set values violet, approvals and waits amber, running another flow
  or answering the request indigo, and a failure red. The flow canvas stays quiet at rest: a step
  takes its color under the pointer, when you Tab to it and while it is chosen, and so does its
  drawer. A data chip such as `trigger · sku` takes the color of where its value comes from. On a
  phone, choosing a step is how its color shows. Every color comes with the kind's icon and
  name, and the add-step picker uses the same colors.

- **A step says how hard it tries.** A script step, and a For each that runs a script, can set its
  own retries and time limit, in place of the script's: up to 10 retries and 3600 seconds. This is
  how a built-in step such as **HTTP request**, which never retries and cannot be edited, is given
  retries or more time. In a flow file, `retries: { limit: 3 }` and `timeoutSeconds: 120` on the
  step (`delaySeconds` and `backoff` too, where the script's will not do); in code,
  `step.script(path, { retries: { limit: 3 }, timeoutSeconds: 120 })`. For a For each they hold for
  each item's run. Left out, the script's own hold, as before.
- **A step's Options row.** A script or For each step's panel ends with one quiet **Options** row
  that names only what differs from the defaults ("Defaults · no retries, 5 min limit", or
  "4 at once · keeps going past a failed item"). It opens one editor for retries, the time limit
  and, for a For each, how many items run at once and what a failed item does, which moved there
  from the panel. On a phone it is a sheet from the bottom.
- **A step's run says what it was held to.** The run page shows "3 retries, 120 s (set on the
  step)", or that the limits are the script's own.

## 0.8.0, released 2026-11-30

### For operators

- **An approval leaves by what was decided.** It has three ways out, `approved`, `refused` and
  `timed_out`, each a connection you draw from it, as a branch has its cases. A refusal or a timeout
  is no longer a failure: the step succeeds, and the flow carries on down the connection for it.
  An outcome with no connection still ends the flow as failed, with the same words as before
  ("Rejected: …", "Nobody decided before the approval timed out."). The error connection is now only
  for a real failure, such as a detail that cannot be worked out, and a refusal or a timeout never takes it.
- **A flow that follows an approval can read who decided.** `steps.<name>.output.decided_by` is
  `{ type, id, name }`, and null when the approval timed out. The output also says `outcome`.
- **Upgrading rewrites the flows you have stored.** An approval's connection that said nothing becomes
  `approved`. Its error connection, which used to catch a refusal and a timeout alike, becomes two
  connections to the same step, `refused` and `timed_out`, so a flow behaves as it did. An approval
  with no error connection gets none. A flow that relied on that error connection to catch a detail
  that could not be worked out loses that path: connect its error path again. Decided approvals in
  the history are listed as approved, refused or timed out as before. A run that is waiting for a
  decision when you upgrade still continues. Bundles uploaded by an older CLI are accepted and upgraded
  the same way.

- **An approval step lists what the approver sees as fields.** Instead of typing a `{'clinic': trigger.clinic}` expression, you add rows of a label and a value, move them, and remove them. Fernhill's `approve` step opens as five rows. A detail you wrote by hand, or computed with a call, is left alone and shown as an expression, with a note that its fields are not listed.
- **The step shows the approval as the approver will see it.** After a test run, or with a saved sample, "The approver sees" shows the title, the line the queue shows and the detail the open approval shows, with the run's real values, drawn the way Operate draws them. With no run it shows each label and the kind of value, and says to run a test.
- **Who decides, how long to wait and where it is listed have their own place.** "Gives up after" says that the step then takes the gave up way, and "never" when it is empty. "Listed in" says "This workspace" or "This workspace and the tenant".
- **Each outcome says where it goes.** Approved, Refused and Gave up each have a list of steps to choose from, and the panel says what happens when none is chosen: approved ends the flow, refused and gave up fail the run. Gave up is shown only when the step gives up. "If it fails" is for real failures, such as the fields not working out.

- **A branch step's cases read as sentences.** Opening a branch in the flow editor shows each case as
  "When quote · needs_approval is true", with "And / or" for more conditions. Each condition is a
  value you pick from what the flow offers, an operator that fits its type (a number is over, under,
  at least, at most or between; a yes/no is true or false; a text starts with, ends with or is one
  of; a value that may be missing is set or not set), and a value that follows the type: a number
  box, or a select for a field that lists its values. A case is still one expression, so flows
  written in YAML or code open as before. One a sentence cannot say, such as `a && (b || c)`, stays
  an expression and is not rewritten. "Write as an expression" opens the expression editor for any
  case.
- **A test run says which way a branch went.** Under each case, the panel says what it gave in the
  test run ("With the test run: true, so it went this way") and marks the case the run took. With
  no run, nothing is said.
- **A new case starts empty** and is listed in the flow's problems until it has a condition, where
  it used to start as `true`.

- **Expressions in the flow editor are written in a code editor that knows the flow.** A field shows chips at rest (`trigger · quantity`). Click it, or press Enter on it, and it opens in place with colour for the language, a list of what the step can use as you type (each name with its type and, after a test run, a real value), and a wavy line under a name that is wrong. Hover the line for why, for example that a step has no `price` and what it does return. Nothing offers to fix it for you; you type. Esc goes back to the chips and keeps the text.
- **"Open editor" opens the expression at full size.** Beside it, "Data you can use here" lists the start and each earlier step with types and values; click one to write its path at the cursor. Under it, "With the test run's data, this gives" shows the result, and whether the field can use it.
- **A mistake in an expression is counted in the header and listed with the other problems.** Pressing it opens the step and the field. A value of unknown type is never marked.
- **A start's filter is written the same way.** An event start's "Only when" now completes `event.name` and `event.payload`, and offers neither `trigger` nor `steps`.

- **A deploy, an upload and a test run answer 400 for a flow with a certain type error**, one
  `{ path, message }` for each, with the same text `volvel build` prints. Nothing is deployed and
  no run starts. A flow that is deployed already is never stopped.

- Nothing to do for this change. The flow pages of the documentation served at `/docs` describe the
  0.8 builder, and the help a person opens from the flow editor is its page.

- **A flow looks the same wherever you meet it.** The flow's page and a run's Graph tab draw the
  flow as the editor does: in the flow's own direction, with the same step cards, named ways on and
  `on error` connections. On a run, each card shows how the step went, a step the run did not reach
  says "Not reached", and the connections the run went down are drawn strong while the others fade.
  On the flow's page, steps can still be arranged by dragging, or by focusing one, pressing Enter
  and using the arrow keys. Scrolling over the graph scrolls the page.

- **A step's settings in the flow builder are in sections.** Whatever the kind of step, its panel reads in the same order: Runs, Input, Uses, then Then (or Where each goes, for a branch) and If it fails. A kind shows only the sections it has. Where a step goes next, and where it goes when it fails, are chosen from lists of steps, with "End of flow" and "Stop and mark the run failed" as choices, and each choice draws the same connection as dragging between the dots.
- **With nothing chosen, the panel is "This flow".** It shows what the flow does, everything that needs fixing, and its last four runs with a link to all of them. The list of steps that sat above the settings is gone: choose a step on the canvas.
- **"3 problems to fix" is a button.** It chooses the step of the first problem and puts the cursor in the field it is about; pressing it again goes to the next one. The list of problems above the canvas is gone, and the same list is in "This flow".

- **A step's name is a short path in an expression.** `quote.amount` reads what `steps.quote.output.amount` reads, and both work in the same flow, so no flow changes. A step that failed has no short path, and is still read as `steps.<name>.error.message`.
- **Some step names are refused, with the reason.** A step cannot be called `trigger`, `now`, `item`, `index`, `event` or `steps`, nor a word CEL keeps (`list`, `in`, `map`, `type`, `string`, `null` and the like). Saving or deploying a flow with one names the step, and `volvel build` does the same. A flow that is already deployed with such a name keeps running as it is, and is refused the next time it is saved or deployed: rename the step, and the expressions that read it, first. The stress example's `list` step is now `make_items`.
- **Each place checks the names it may read.** An event start's filter reads `event` only, a start's tags read `trigger` only, and `item` and `index` are there only in a For each's `input` and `flowFrom`. A deploy or a build refuses one that reads another name, which would have failed when the flow ran.
- **`x.?y` works in an expression when the flow runs.** `trigger.?line.orValue('none')` gives `none` when `line` is absent, and a bare `trigger.?line` gives `null`.

- **Platform events have payload schemas.** The events Volvel publishes itself
  (`platform/run-failed`, `platform/row-changed` and the rest) each have a JSON Schema, which the
  console and the checks use to say what a flow can read. A payload that does not match is logged
  as a warning and still delivered.

- **Every step of a flow run keeps what it was given.** A set, branch, join, delay, approval,
  respond or fail step now stores the input its expressions came to, before it acts, so a step
  that fails still shows the part that was worked out. The run page shows it as the step's input.
  A large input goes to storage like an output does, and counts in the run's storage. Runs made
  before this show what they showed before. A migration adds the columns.
- **Samples of a flow's start are kept in the database** and travel with a tenant export and
  import. A start keeps at most 20, and they go with the flow when it is deleted.
- **A test run's approval can be decided by the person who started it**, and the approvals lists
  say it was decided in a test run, not in the console.

- **`…/flow-samples` asks `resource:read` and `resource:write` at the workspace** instead of
  `flow:read` and `flow:write`. A role that held `flow:write` alone, without `resource:write`, can
  no longer keep samples; the built-in roles that build flows hold `resource:write`.

### For tenant developers

- **One picker adds a step, wherever you start it.** Press `A` with a step chosen, press **Add
  step**, or press the `+` on a connection. The picker says where the step will go ("Goes between
  `quote` and `route`; it gets `quote`'s output."), lists your own scripts first (a script that
  is only a draft too, marked as one), then the kinds of step: Flow, Logic and Starts. Type to
  find one, move with the arrow keys, press Enter to add it, and Esc to close it and come back
  to where you were. On a phone it is a sheet from the bottom.
- **Start a script from the picker.** **New script…** asks for a path, makes a draft whose input
  is what the step receives from the step before it, adds the step with each field already read
  from that step, and says how to open the script, with a link back to the flow.
- **Put a script on a flow from where scripts are listed.** **Add to a flow…**, on the Scripts
  list and on a script's own page, opens the flow you choose with a step for the script after its
  last step. You can also drag a tile from the picker onto the canvas to put a step where you let
  go.

- **Say which outcome each connection out of an approval is.** In a flow file, `output: approved`,
  `output: refused` or `output: timed_out`. In code, `["ask", "next", { when: "approved" }]`. `volvel build`
  and a deploy refuse a connection that says nothing, naming it and the three words.
- **`volvel upgrade [--dry-run]` rewrites your flow files** the way an upgrade rewrites stored flows,
  keeping their comments and the order of the file. A flow written in code with `defineFlow` is not rewritten:
  the command lists each connection to write by hand, by file and line. `--dry-run` lists and changes nothing.
- A flow that read `steps.<name>.error.message` for a refused approval now reads `steps.<name>.output.comment`.

- A flow's `detail` is still one CEL map. A field without a value yet is written as empty text (`'Reason': ''`) so that the map still holds it, and the editor lists it as a problem until it has a value.

- **A flow whose expressions are certainly wrong is refused before it runs.** `volvel build`, a
  deploy and a test run from the builder check every expression of a flow against what its steps
  and starts give, and refuse it, naming the flow, the step, the field, what is wrong and where in
  the expression (`at 14-19`). What may now be refused:
  - a key a step does not return (`steps.quote.output.total` when `inventory/quote` gives
    `amount`): the message says what it does return;
  - text added to a number, or a number to a whole number: write `1.0` for a number, or wrap one
    side in `int()` or `string()`;
  - a branch's `when` or an event start's `filter` that does not give true or false, a foreach
    `items` that is not a list, a wait's `until` that is not text or a moment, a response header
    that is not text.
- A read that works when the value is there is only a warning in the editor, and never refuses
  anything: an optional field read without a guard (write `.?name`, or check `has(...)` first), and
  a step that may not have run (after a branch rejoins).
- **A value whose type is not known is never refused.** A script with no declared `output`, a step
  that gives `any`, and an object whose keys are not declared are read as you like. A script whose
  output schema lists no properties declares nothing, and is read as untyped too. A flow with one
  start, no branch, approval or error path gives every one of its last steps to a flow that calls
  it as a sub-flow, so `steps.child.output.c.result` needs no guard there.
- A flow already deployed keeps running; only a new deploy that contains it is refused. A test run
  is refused for the flow that is run and the drafts in it, not for another flow's latent error.
  The examples (Fernhill, Acme, stress, higher-ed devices) build without changes.

- **The expression editor offers a field's allowed values.** When a field's schema lists the
  values it takes (an `enum` in a start's input, an event's payload or a script's output), typing
  `trigger.clinic == ` offers `'northside'`, `'riverside'` and `'hilltop'`, and so do `!=` and the
  items of `in [`. A text that is not one of them, such as `trigger.clinic == 'eastside'`, is
  underlined as a warning ("clinic is one of northside, riverside or hilltop, so it is never
  "eastside""). It is not an error: the flow still saves and deploys. Where several starts send a
  field, its values are offered only when every start lists them.
- **A start's tags are one expression to a row.** Each tag of a webhook, schedule or event start
  (and of the trigger and schedule kinds) has its own expression editor, with completion and its
  underline. **Add a tag** adds one, and each row has buttons to move it up or down and to remove
  it. A row left empty is not saved.
- Fernhill's `inventory/low` event now lists the three clinics for `clinic`.

- **The flow pages say how 0.8 builds a flow.** The flow editor's page (the one F1 opens in
  the editor) covers the direction, the add-step picker, the inspector's sections, the expression
  editor, problems and test runs. The pages on steps, starts and expressions say what each step
  gives, the short paths and reserved names, and what a deploy may refuse and what it never does.
  Two pages are new: the how-to **Fix a flow the editor marks** and the explanation **How the
  editor checks a flow**. The tutorial **Your first approval flow** is rewritten for the new editor.
- **Typing a field's value an approval shows no longer turns the fields into one expression.** A
  value half typed, such as `trigger.`, used to make the whole detail an expression and close the
  box being typed in. The fields now stay fields until the value is finished.
- **Fernhill's `inventory/reorder` is written as 0.8 writes a flow**: drawn top to bottom, read by
  short paths (`quote.total`), with one input for each field of a script, and its approval's three
  outcomes. Setting Fernhill up keeps a sample, "Amoxicillin low", for its event start, so a test
  run and the editor's suggestions have data from the first look.
- The descriptions of an approval and a wait in the generated reference are corrected: `approved`
  with no connection ends that path well, and only `refused` and `timed_out` with none fail the
  flow; `timeoutSeconds` ends by `timed_out` rather than failing; a wait's `until` may give text
  that is a date as well as a moment.

- **The flow builder works on a phone.** Below a laptop's width, a step's settings open in a sheet
  over the bottom of the canvas, and the canvas moves so the step stays in sight above it. Drag the
  sheet up for the whole height. Drag it down, press its ×, or press Esc to close it. It stays above
  the on-screen keyboard. On a phone the header keeps **Test**, **Undo**, **Redo**, **Save draft**
  and **Deploy**. The rest is under **⋯**, with **This flow**. A flow drawn top to bottom opens as
  wide as the screen, and a step is never too small to tap.
- **The flow builder works by keyboard alone.** The arrow keys move along the flow, back, or across
  to the next case. Enter opens a step's settings, and Esc comes back to the step. Press **C** to
  connect a step: the arrows choose the way out and then the step, and Enter connects them. Delete
  removes a step, and the focus goes to the step before it. A screen reader hears each move, and the
  Keyboard help lists the new keys.
- **A branch's condition fits on one line.** The field, the operator and the value are sized to
  their words, and a value outside the field's list is never cut short.
- **An input box underlines what Problems lists.** A wrong shape or kind in a script's input is
  underlined in the box itself. Every box shows the checker's warnings as well as its errors, when
  you are not typing in it too.

- **The flow canvas is drawn the way the flow runs.** A new flow is drawn top to bottom: a step's in point is at its top, its out points at its bottom, and a branch's cases are named along the bottom. A flow that does not say which way it is drawn stays left to right, with its steps where they were. "Top to bottom" and "Left to right" in the editor's header change the way, and Undo takes it back. The choice is saved in the flow's `direction`. "Tidy up" lays the steps out for the way chosen, and moving the steps is left to you until you press it.
- **A + on every connection adds a step between its two ends.** The connection becomes two, and a branch case's connection keeps the case's name on the first half.
- **Each step is a card** with an icon for what it is, its name, what it does, and "1 problem" when the editor finds something wrong with it. Long script paths and case names are cut, with the whole in a tooltip.
- **The canvas follows the console's light or dark**, whatever the system is set to. Before, it was always drawn light.

- **The flow editor can ask for what a workspace offers in one read.** `GET /workspaces/:w/flow-contracts` gives the scripts with their input and output schemas, the events (the workspace's own and Volvel's) with payload schemas, the flows with their manual start's input, the tables with columns, the core nodes that could be added, the connections by name, and the groups and roles an approval may name. Scripts and the rest that are only drafts are in it, marked `draft`.
- **A script's list says what it gives and what it reaches.** `GET /workspaces/:w/scripts` now returns each script's `output` schema, and in `uses` the events, connection groups and data sources it declares.
- **The events Volvel publishes are served with their schemas.** `GET /platform-events` lists each with its payload as a JSON Schema.

- **A flow can say which way it is drawn.** `direction: vertical` or `direction: horizontal` is a new optional field of a flow, in YAML and in `defineFlow`. It changes nothing about how the flow runs; a flow without it is drawn left to right as before.
- **A Wait can last until a moment.** Besides `seconds`, a Wait takes `until`, an expression that gives a timestamp: `until: "now + duration('2h')"`, or `step.delay({ until: "…" })` in code. A moment already past does not wait, and a moment more than 30 days away fails the step, like `seconds`. Give `seconds` or `until`, not both. Nothing that is deployed changes.

- **A test run shows what happened where it happened.** In the flow builder, a banner over the
  canvas says what the test run is doing ("The test run is waiting at `approve`, started by `low`
  with the sample 'Amoxicillin low'") and offers **Approve as me**, **Refuse as me** and **Stop**.
  Every step shows its state, the connections the run went down are drawn strong, and the rest are
  dashed, with **not reached** on the steps it did not get to.
- **A step shows what it got and what it gave.** Choose a step to read its input and output as
  rows with their types, its log, and to **Run from this step again** or **Save as a sample**.
  A sample is the input a test started with, kept for its start; the test panel's **Use a sample**
  fills the form from one.
- **The test run is in the address.** A reload, Back or a pasted link shows the same run and the
  same chosen step.

- **Every other kind of step has the same panel as script, branch and approval.** Set values, For each, Run a flow, Wait, Answer the request, Fail and Join are laid out in the same sections (Runs, Input, Uses, Then, If it fails), each expression is the chip box with completion and underlines, and Then says what the step gives.
- **Set values lists its values as rows, each with what it gives.** A row is a name, the expression it is worked out from, and a tag such as "number", "text" or "list of 3". Rows can be added, moved and removed, and the cursor follows. Names are typed as lowercase words with underscores, since a later step reads them as `<step>.<name>`. A name kept from before that is not a word, such as `my-total`, is left as it is and the panel says how to read it (`calc['my-total']`).
- **For each says what it runs and what each item gets.** A script, a flow, or a flow the item chooses from a list. Items must give a list, and a test run says how many items it held, or that the list was empty. Each item gets the item itself, the script's or the flow's fields one box each, with `item` and `index` in scope, or one expression. With "Keep going when an item fails", Then and If it fails say that a failed item is `{ error: { message } }` in the list, not a failure of the step.
- **Run a flow shows one box for each field the other flow's manual start takes.** Each box has its type and whether it is required, read from the flow, drafts included. A flow with no manual start, one that was removed, and one whose fields could not be read are each said, and a flow that cannot be started this way is in the flow's problems. Then says what the other flow ends with, from its output schema, or that it does not declare one.
- **Wait waits for a time or until a date.** "Until a date" has a date and time picker that writes `timestamp('…')`, an expression box for anything else (`trigger.due`, `now + duration('2h')`), and says when the moment has passed (the flow will not wait), is more than 30 days away, or is not a date at all. A wait until a date can fail, so it has a failure path to wire.
- **Answer the request has a status list, header names from a list, and a preview of what is sent.** Any status from 200 to 599 can be typed. A header the server keeps for itself is flagged. "What will be sent" shows the status line, the headers and the body from the test run, with its size against the 256 KB an answer may be. The step says when no webhook start waits for its answer, and which start to change.
- **Fail's message must give text,** and the panel shows the message as Operate will. Nothing can follow it.
- **Join lists the connections that lead into it,** and after a test run whether each was taken, skipped or is still open. A join with one way in says that it waits for nothing.

- **A deploy or a test run that is refused for a type error in a flow lists it in the builder, where you fix it.** Deploying from the builder says "Not deployed: 2 type errors" with a link to the first. A test run says it did not start, and why. Each error is under This flow, Problems and in the header's count, names the step and the field with what the step gives, and choosing it opens the step and puts the cursor in the field. An error the builder already shows is not listed twice, and one in another flow says which flow, with a link to it. The list clears when you change the flow, and is made again by the next deploy or test.
- A refusal of a flow's type error now also carries `flow`, `node`, `field`, `range` and `sentence` on each entry of `errors`, beside `path` and `message`, which are unchanged.

- **A form's fields stay in the order you wrote them, after a deploy too.** A flow's by-hand
  start, a script's input and an event's payload used to come back in another order once
  deployed (`sku, item, line, clinic, …` for `line, clinic, sku, item, …`), in the form you fill
  to run them, in the field builder and in the publish form. An object schema now carries its
  order beside its properties, as `"x-order": ["line", "clinic", …]`, and every form draws its
  fields in that order, then any field it does not name.
- **You do not write `x-order` yourself.** `defineScript`, `defineEvent` and `trigger.manual`
  write it from the order of the zod object's keys, the field builder from the order of its rows,
  and a YAML file gets it when it is built, from the order of its lines. A file the console writes
  or `volvel pull` brings down has its fields in their order and no `x-order`. If you write one,
  it names only the schema's own properties, each once; a deploy that names another is refused
  with its path.
- **Redeploy to put old forms back in order.** What was deployed before keeps drawing as it did
  until it is deployed again.

- **A script step shows one box for each thing its script takes.** Each box names the input, its type, whether it is required, and what the script says it is for. A wrong name or a number where text is wanted is underlined, and completion offers a field of the same name first. "Field by field" and "One expression" are a switch, and going back keeps your mapping or tells you what would be lost.
- **One line says what a script step reaches.** It is read from what the script declares, in place of the three lists of connections, tables and events. A picker appears only for a kind the script asks to be handed. "Open script" brings you back to the flow with the same step chosen.

- **A flow that reads a field one of its starts never sends is now refused.** If a start that
  declares its input (a by-hand start with a schema, say) does not have `line`, and a step reads
  `trigger.line` without checking `has(trigger.line)`, the deploy, a test run and `volvel build`
  say so: "by_hand does not send "line": only low does". Add the field to that start's schema,
  or guard the read. A field the starts all send but one calls optional, and a start with no
  schema, are still only a warning.
- **A script input of the wrong type is now refused.** An input given as text where the script
  declares a number (`total: 'abc'`, in `inputs` or inside a whole `input` map) is an error, and
  so is a whole `input` map that leaves out a key the script, or the sub-flow you call, requires. A key the script does not
  take is a warning. An input the script does not type is never refused.

- **A start is chosen from five cards.** **By hand**, **Event**, **Schedule**, **Webhook** and
  **Form** sit side by side under **How it starts**, and the arrow keys move between them.
  Changing the kind and changing it back brings back what the start held, and its connections
  stay.
- **What a start takes is built field by field, beside the form people will get.** A manual start
  and a form start now share one builder: label, name (shown as `trigger.name`), type (text,
  number, whole number, yes or no, date, email, pick from a list), required, a word of help, and
  limits. A pick takes its values as a list. Under it, **Preview** draws the form that **Start**
  and **Test** will show, from the same schema. **Edit as JSON Schema** stays, and the two stay in
  step. A schema from your repository that uses `enum`, `format`, `pattern` or `$schema` now shows
  as fields, and a change in the builder keeps everything it does not edit.
- **An event start shows what the event carries.** Choosing an event lists the fields of its
  payload with their types, and the filter is checked against them: `event.payload.` completes
  them. An event that declares no fields says so.
- **A webhook can declare what its body holds**, with the same builder, or say that you do not
  know the shape, which leaves it untyped.
- **A flow with more than one start says what each sends.** **What each start sends** marks a
  field that one start does not send, names that start and the steps that read the field, and
  explains that later steps can rely on a field only if every start sends it. It offers no fix:
  you add the field to the start.
- A required field that is one of a few choices now shows its asterisk like any other field, in
  every form drawn from a schema.

- **Write `quote.amount` instead of `steps.quote.output.amount`.** The editor writes the short form, and the long form still works. Renaming a step in the editor rewrites both forms, and a pasted step that would take a reserved name is given another, with what reads it following.
- **Step names that an expression keeps are refused.** `defineFlow` and the YAML refuse a node called `trigger`, `now`, `item`, `index`, `event`, `steps` or a CEL word such as `list`, at its path, with a name to use instead (`list_step`). A macro can still bind its own name: in `steps.list.map(quote, quote.sku)` the `quote` is the macro's.

- **A flow can say what it ends with, and a webhook what it takes.** A flow takes an optional
  `output`, a JSON Schema (or a zod type in `defineFlow`) for the object a run ends with, keyed by
  the names of its last steps. A step that runs the flow as a sub-flow reads exactly that. A
  webhook start takes an optional `body` schema for the request body; with `input: request` it
  describes `trigger.body`. Neither refuses a request or a run: they tell the console and the
  checks what a step gives. `volvel build` refuses one that is not a valid JSON Schema, and names
  its field.
- **Every kind of step and start now has a schema for what it gives**, which later builds use for
  completion and checks. The Branch step's reference page no longer says it gives nothing: it
  gives `case`, the name of the case taken or `otherwise`.

- **The test run's banner always appears.** After **Run a test**, the banner over the flow's
  canvas could stay away even though the run had finished, taking **Approve as me**, **Stop**,
  **Run again** and the run's result with it. It now stays up from the moment the test starts,
  saying "Reading the test run…" until the run's first state comes back. Panels that slide in
  elsewhere in the console (the help dock, the add-step list) had the same fault and are fixed
  with it. With reduced motion turned on, they appear and go without moving.

- **`POST …/flow-runs/:id/approvals/:node/test-decision`** decides an approval of your own test
  run as yourself, without being on the approver list. It needs `flow_run:write` and that you
  started the run. A run of the deployed flow answers 409, and a test run someone else started
  answers 403. A decision made this way has `via: "test"`, and its audit entry has `test: true`.
- **`GET`, `POST` and `DELETE …/flow-samples`** list, keep and delete named samples of a start.
  Keep one from a run (`flowRunId`) or typed (`input`); it is checked against the start's schema
  and kept with secret-looking values masked. A name already used answers 409 naming the old one,
  so saving twice leaves one. The audit log has two new actions, `flow.sample_saved` and
  `flow.sample_deleted`.

- **A test run names the sample it was started with**, even when two samples hold the same input,
  and after a reload. A run from one of its steps keeps the same sample. A test run started from a
  sample records it as `trigger.sample` (the sample's id); `POST …/test-runs` takes `sample`.
- **Run again starts from the run on screen.** After a reload, or with no sample chosen, the test
  form is filled with the input of the run shown, from the start it ran at, so **Run again** runs
  the same thing again.
- **A refused deploy or test counts each mistake once, and says what kind it is.** An expression
  that the check finds wrong and the instance's evaluator refuses is one line in Problems, not two,
  and the message says "1 type error" or "1 expression that does not parse" rather than "1 error".
- **Samples need what building the flow needs.** Keeping or deleting a sample needs
  `resource:write` in the workspace, and reading them `resource:read`, as a flow's draft does
  (it was `flow:write` and `flow:read`). So a developer who builds flows can keep samples.
  Someone without it sees **Save as a sample** switched off, with what it needs.

- **The app builder keeps what you change while it saves an app for the first time.** On an
  app with no draft yet, a change made just after the first save (a second widget's phone
  setting, say) could be put back as it was a moment later, and its choice shown unchosen. The
  builder no longer reads the draft back over what you are editing.

- **A new resource or documentation page keeps what you type while its first save is on its
  way.** Saving a new variable, trigger, schedule or other resource, or a new page, takes the
  editor to its own address. The editor was drawn again there and read the draft back, so what
  you typed in the moment before the save answered was put back as the save had it. The editor
  that saved it now stays, as the script and flow editors already did.

## 0.7.0, released 2026-11-29

### For operators

- **Apps written as code are isolated from each other and from the console.** Every page of
  such an app is now served sandboxed, with no origin of its own, at every address. One tenant's
  app can no longer read another tenant's app, act as its visitors, or use the session of a
  member of staff who opens it. An instance no longer needs a second address to host tenants
  that do not trust each other.
- **Apps written as code are served at the console's address by default.** With no `APPS_URL`,
  they are served there, sandboxed. `APPS_ON_CONSOLE_ADDRESS` is no longer read: remove it from
  your settings. `APPS_URL` still gives apps an address of their own, if you want one.
- **An app with a hostname of its own is served only there.** Once its hostname is turned on and
  proved, the shared address sends visitors to it.
- **Approvals are decided in an app wherever it is served.** The Approvals widget no longer sends
  managers to the console to decide.

- **End users' email addresses are proved.** Where the instance sends mail, an app's sign-up now
  mails a link, and the new account cannot sign in until the link is used. Signing in with the
  right password before then sends a new link. Where the instance sends no mail, sign-up works as
  before and the address is marked unproved: set up mail before you rely on people's addresses.
- An address is also proved when a person uses an invitation or reset link that went to it by
  mail, or signs in through an identity provider that vouches for it (a proved domain, a verified
  email, or a provider whose word on emails the tenant takes). Accounts made before this release
  are unproved until one of these happens.

- **Service accounts of the instance.** Under Instance → Service accounts, an operator makes a key
  that is not a person, for a monitor, a deploy pipeline or an agent. It can do an operator's
  routine work without an operator's own key, and everything it does is audited under its own
  name. It has one of two roles:
  - **Reads the instance**: its settings, health, and every tenant's figures.
  - **Operator's routine work**: the same, and pausing triggers and reading the instance's audit
    log.

  Its keys expire, after 365 days at most. Turning the account off stops every key at once. An
  account can never make keys, roles, bindings, members or access grants, whatever role it holds,
  so a key that leaks makes no more keys or power.
- **An instance account gets into a tenant two ways, never by its instance role.** An operator can
  open a time-limited access grant for it, recorded as operator access under the account's name.
  Or a tenant's admin can give it a role in the tenant, as for a member; it stays until the tenant
  removes it.
- **An MCP server for the instance**, at `/api/v1/mcp`, takes these keys (or an operator's). Its
  tools give the instance's health, the tenants, a tenant's health and figures, and why a
  tenant's runs wait.

- **Volvel runs on Node 26.** The Docker image is built on `node:26-slim`, and the repository's `package.json`
  says `"node": ">=26"`. If you run the image from Docker Hub you change nothing. If you build the
  image yourself, the build now installs pnpm with `npm install -g pnpm@9.15.0` instead of
  corepack, which Node 25 and later no longer ship. If you run Volvel or its command line outside
  the image, install Node 26 first.
- **Building from source needs Node 26.** Use the version in `.nvmrc` (`nvm use`), then run
  `pnpm install` as before. If your pnpm came from corepack, install it with
  `npm install -g pnpm@9.15.0`, the version in `package.json`'s `packageManager` field.

- **Figures for each tenant, and a reason when runs wait.** The instance counts, every five minutes
  and for each tenant:
  - runs started and how they ended, telling a script's failure apart from a time limit and from a
    worker that stopped answering;
  - how long runs waited, and the memory scripts held;
  - API requests and their time, and the rows a tenant's data calls returned;
  - refused requests and webhook calls;
  - **why runs waited**: no free run slot, the tenant's fair share of a machine, the memory floor, a
    workspace's limit, no worker connected, or workers busy with other scripts.

  Before, all of these waits looked the same. Figures are kept 90 days, set with
  `RETENTION_FIGURES_DAYS` or for one tenant on its retention screen.
- **A figures dashboard on Instance health.** It shows runs, failures, waits and their reasons,
  requests and refusals, over the last day, week or month, with a row for each tenant. It uses the
  same chart, stat and table widgets as any dashboard. Operators see every tenant's figures without
  an access grant: they are counts and times, never rows, inputs or outputs.
- **Health that says what to do.** `GET /api/v1/instance/health` reports whether the instance is
  well: its database, object store, workers, runs waiting, late background work, and the tenants
  that are not well. Each reason is a sentence you can act on. `/api/v1/readyz` is unchanged: it
  says whether this replica can serve.
- **`GET /api/v1/instance/figures`** gives every tenant's figures, by tenant, to an operator's key.

- **The worker host works on Fly.** Fly runs every process of an app as the image's user, and
  the worker host must be root, so it could not start a single worker there. The image now
  starts as root. The control plane gives that up before it starts and runs as `node`, as before,
  and a standalone worker does the same once it has read its credential. Only the worker host
  stays root. If your platform refuses images that start as root (Kubernetes' `runAsNonRoot`),
  run the control plane and standalone workers as user `1000`.
- **One tenant's script can no longer wait for another tenant's worker.** Each worker runs as a
  Unix user of its own, taken from a range and handed on when the worker ends. A script could
  leave a process behind, which then shared a user with the next tenant's worker given that
  user. It could read that worker's files, change the code it keeps, and signal its scripts.
  Before a user is handed on, the worker host now kills every process of it and removes its
  files from `/tmp`, `/var/tmp` and `/dev/shm`.
- **The worker host's firewall is written with nftables, all of it or none.** Fly's kernel
  refused every per-user iptables rule, while the worker host said the rules were in place, so
  workers there could reach any address on the organization's private network, other apps'
  databases included. The rules are now one nftables table, loaded at once and read back. A
  worker host whose rules cannot be loaded stops with an error, instead of starting workers
  without them. The image carries `nftables` in place of `iptables`.
- **Workers write in no place they share.** In the worker host's container, `/tmp`, `/var/tmp`
  and `/dev/shm` are closed to workers' users: each worker keeps its temporary files in a directory
  of its own, as it did. A shared place let one tenant's script leave a file for another's to read,
  or one under a name another's would use.
- **No program in the image runs as its file's owner.** `su`, `mount`, `passwd` and the rest
  are no way up for a script.

- **Fernhill's example works on a Compose install.** The scripts that call the example's outside systems (TextLine and VetSupply) ran in the worker host's container, where `127.0.0.1` is the container, so they failed and the tenant showed "Failing". The setup page now has "On a Compose install": start the stand-ins with `HOST=0.0.0.0`, set `WORKER_EGRESS_ALLOW=host.docker.internal` for the trial, and give the script `STAND_INS_FOR_INSTANCE=http://host.docker.internal:4020`. The Compose file gives the worker host the name `host.docker.internal` on Linux too; scripts still reach nothing private unless `WORKER_EGRESS_ALLOW` lists it.

- **Install on Fly with a Fly Postgres app, not Fly Managed Postgres.** The install page said to
  use Managed Postgres, and the instance cannot run on it: its users cannot create roles, and its
  address goes through a transaction pooler. The page now makes a Fly Postgres app with a database
  and a user that may create roles, and says that `fly storage create` sets names the instance
  does not read.
- **Restoring on Fly, files included, is written from a run.** A restore of the database and the
  files into a clean bucket was timed: 14 seconds to back up an instance of 216 MB of files, under
  two minutes to bring it back. The page now copies the bucket too, and makes the data role as the
  instance's own user: made by `postgres`, it stops the instance with "permission denied to alter
  role".

- **`volvel tenant import` sends a file of any size.** It held the whole export file in memory as
  it sent it, so an import larger than the memory of the machine sending it was stopped. It now
  reads the file only as fast as the instance takes it: a 3.85 GB export was imported holding
  about 220 MB.
- **What more hardware buys is measured.** The sizing page has the same load on control planes
  and databases of 1, 2 and 4 CPUs: each doubling a little more than doubled reads and scripts.
  Moving a tenant gives the time for one of 3.7 GB of files.

- **Which browsers are supported is written down.** Current versions of Chrome, Edge, Firefox and
  Safari, on desktop and phones. Only Chromium is tested; a fault seen only in another supported
  browser is a bug. See the requirements page.

- **Two control planes have been run under load, and broken.** With one of two machines killed,
  8 of about 140,000 requests failed and the 3 scripts running on it failed; restarting each in
  turn, as a deploy does, lost no run. The figures, and what can and cannot be claimed about
  availability, are on the sizing page.

### For tenant developers

- **Your app's page is sandboxed.** It sends no cookie and has no `localStorage`,
  `sessionStorage` or `document.cookie`. Code that reads or writes them throws. Anything your
  app kept in the browser is forgotten when the page is reloaded.
- **Apps you built with 0.6 keep working without a rebuild.** The platform gives their calls the
  page's token. Rebuild with 0.7 when you next deploy.
- **`@volvel/app` calls the API with a token, not a cookie.** The page is given a token when it
  is served, in `appContext().token`. The helpers send and renew it for you. If you call the API
  with your own `fetch`, send `Authorization: Bearer <token>` (`appAuthorization()` gives the
  header) and no credentials.
- **Sign people in on the sign-in pages.** A sandboxed page cannot set a cookie, so an app
  cannot sign someone in by calling the API. Send people to `signInUrl()` or `staffSignInUrl()`,
  as before. `signOut()` still signs them out.
- **Your app's files are served without a sign-in.** Scripts, styles, fonts and pictures are
  fetched by a name made from their content, so anyone who has the name can fetch them. Keep
  secrets out of them, as before. Only the pages need a sign-in.
- **A member of staff acts in your app with what apps use.** At the console's address too, a
  member's calls from your app reach only what an app sign-in reaches, in that tenant.
- **`volvel dev` serves your page sandboxed too**, so what breaks when deployed breaks while you
  write it.

- **A rule can match the person's proved address.** End users have a built-in attribute `email`
  that holds their address once it is proved, and nothing before. A row rule
  `{ when: { column: "owner_email", equals: { attribute: "email" } } }` therefore never shows a
  row to someone who only typed that address at sign-up. A tenant's own attribute called `email`
  is replaced, and can no longer be set.
- Apps' `user` has `emailProved`. The API's sign-up answers `202` with `awaitingProof` where mail
  is sent, and `POST /api/v1/tenants/{t}/end-user-auth/proofs` takes the mailed link's token. A
  sign-in before the link is used is refused with `email_unproved`.

- **Scripts on an instance run on Node 26.** Volvel is tested on Node 26 only, so move your own
  machine and CI to Node 26 when you run the command line or test a script locally.

- **Your tenant's figures and health.** The tenant overview has the same dashboard for your tenant,
  with a row for each workspace. `GET /api/v1/tenants/{t}/figures` and
  `GET /api/v1/tenants/{t}/health` give the same through the API, and the MCP tools `get_figures`
  and `get_health` give them to an agent. They need the new permission `figures:read`, which a
  tenant admin and every role with `*:read` hold.
- **Figures on your own dashboards.** A dashboard widget can read figures as a data source:
  `{ figures: { names: ["runs.ended", "queue_wait.avg_ms"], every: "hour" } }`. Bind a date range
  filter to choose the period.
- **Charts name each series by its column's label**, wrap their legend onto more lines rather than
  cutting it off, and label periods shorter than a day by the hour.

- **A wide flow opens on its first step on a tablet or a phone.** A flow too wide to be read
  whole at the editor's smallest readable size used to open with its left edge a fixed distance
  in, and run off the canvas. It now opens at that size, centered on the step it starts from.
  "Fit the flow in view" and the fit button in the corner do the same. On a wide screen, where
  the whole flow fits, nothing changes.
- **The flow editor's menus open from the keyboard.** Press Shift+F10, or the Menu key, on a
  step for its menu (duplicate, copy, rename, remove), or on the canvas for the canvas's menu
  (paste, select every step, fit the flow in view). The menu opens at what has focus, Escape
  closes it, and focus goes back to where it was. The canvas can now be reached with Tab.

### Changes

- **An accessibility statement.** Volvel aims for WCAG 2.2 AA. A new page says what is checked on
  every change, what was measured against WCAG 2.2 AA, what is known not to meet it yet, and how to
  report a barrier.

- **Where to report a fault, and what to expect.** Bugs go to GitHub issues and questions to
  Discussions, answered as time allows with no promised answer time; a vulnerability report,
  made privately, is answered within 3 working days. The page on versions and support says so.

- **Start here says how to get an instance.** A newcomer following Start here alone could not
  reach a working app: it assumed an instance was already running. It now begins with getting the
  repository, installing an instance with Compose, and setting up the Fernhill example, and the
  tutorials page lists all four tutorials. Wording that no longer matched the console is fixed.

- **What a task's ending writes is there as soon as the task says it ended.** A script's input and
  output read from its code, a connection's Test result and a run's alert status were written a
  moment after their task was marked finished, so a screen that waited for the task could show
  the old value. Both are now one change.

## 0.6.0, released 2026-11-28

### For operators

- **Volvel 0.6.0 is the first public release, and it says what a version promises.** Until 1.0,
  a patch version only fixes and adds, and a minor version may change the API, the manifest format
  and the worker protocol, saying in its release notes what to do. You can upgrade from any
  earlier version straight to the newest. A standalone worker keeps working with an instance up
  to three minor versions newer. The newest minor version gets security fixes. See "Versions,
  support and license" in the Self-host documentation.

- **DOMPurify, which cleans the HTML of diagrams in the console, is 3.5.0.** It closes five
  low-severity advisories in 3.4.15, which mermaid had kept.

- **A run that overruns its time limit says so.** It is failed with "The run took longer than its
  limit", as it always should have been. On a busy instance the queue could give up on the run at
  the same moment as the worker ended it, and when the queue was first the worker's report was
  refused: the run waited for the reaper and was failed as "timed out, or its worker stopped
  responding", which was not what happened. The queue now waits 30 seconds past the limit before
  it gives up on a run, which only matters when a worker has gone.

- **A provisioning connection lists its refusals in the order they were made.** Two pushes turned
  away in quick succession could be listed swapped, because each refusal took its time when it
  was written, after the answer had gone back to the directory.

### For tenant developers

- **What you build keeps running.** A bundle built with an older SDK keeps running on an instance
  at least three minor versions newer. Until 1.0, read the release notes of each minor version
  before you move to it: the API may change in one, and the notes say how.

### Changes

- **The console's header is announced as it is shown.** A screen reader now hears the search
  button with its shortcut ("Search or jump to… Ctrl K"), and the tenant and workspace switchers
  by the name they show, then what they do ("Sandbox, switch workspace"). Before, it heard
  "Switch tenant" or "Switch workspace" without the name on the button.

- **More controls are announced as they are shown.** In the app builder, Add to page includes its
  key and View as no longer runs its words together; in the documentation section, a page's row
  includes its file name and state; an approval that opens is announced with its fields, due time
  and state; and a documentation site's search announces its close button as "Esc, close the
  search".

## Unreleased: phase 31, the documentation, written

Every screen and feature of the console, local development, administration and self-hosting is documented, at `/docs` on every instance.

### For operators

- **The documentation is on your instance.** `/docs` needs no sign-in, works offline and follows the console's branding. It has five collections: Get started, Console, Develop, Administer and Self-host, about 410 pages in all, each a tutorial, a how-to, a reference or an explanation. The reference for the API, the commands, the metrics and the kinds is generated from the code, so it cannot drift from it. The pictures are of the Fernhill example, in light and dark, taken again by one command.
- **The static export** (`packages/docs/export.mjs`) writes the same pages as plain files under a base path, for a website. The release job builds it, crawls it for broken links, and can hand it to another repository.
- **`docs/self-hosting.md` and `docs/sdk-guide.md` are now lists of where each section went.** The guides are the Self-host and Develop collections; every old section has a page, except three of self-hosting's short ones, which the console's own pages cover (see the pointer).
- **`SECURITY.md` says how to report and what is supported:** a private vulnerability report on the repository's GitHub page, answered within 3 working days; the newest two minor versions get security fixes.
- **Faults the writing found, fixed:** a Compose stack that left the worker host's user settings empty no longer restarts it; a restore makes the data role first and ends with no error; a webhook's 401 no longer repeats its token in the answer, the request log or a trace; an agent's role given for a whole workspace is enough to connect to MCP; canceled flow runs now publish `platform/flow-run-finished`; a worker is "outdated" only when older than both 0.6.0 and the control plane; a mail connection that is not deployed yet no longer fails with a type error; an unverified hostname an operator enabled says that it serves.

### For tenant developers

- **`volvel deploy` counts a changed script body as updated** (it said "0 updated"), `volvel promote` reads the breaking changes of a refusal, and a rollback says "runs what version N had, as version M" with `restoredFrom` in `--json`.
- **A waiting access change answers one shape** (`{waiting, release, detail}`) for releases, rollbacks, bindings and service accounts.
- **Tenant role and binding files take `title`**, and a schema refusal names the file.
- **A service account's key can list its own tenant,** so `--tenant` works with one in CI.
- **The MCP server is named `volvel:<slug>`.**
- **The console:** a table's columns show their rules and actions at 390 px; a run waiting for its time has no "Cancel run" that does nothing; the Tenants inspector shows Rename for an operator who may; "Add operator" with nobody chosen says "Choose one."; the words "bound" and "unbound" became "set up here" and "not set up here".

## Unreleased: phase 30, the documentation system

Volvel's own documentation is served, typed and generated like a tenant's documentation site.

### For operators

- **`/docs` on every instance**, with no sign-in and nothing fetched from outside, in the console's branding. It lists the collections, searches, filters by type and follows a page to its related pages of other types.
- **Pages have a type and subjects:** tutorial, how-to, reference or explanation, after Diataxis. A page shows its type, and related pages of the other types. Tables of reference are generated from the code and checked against it.
- **F1 in the console opens the page for the screen in a help panel,** with breadcrumbs, previous and next, and "Open in documentation". Pages can ask readers whether they helped.
- **A static export** writes the pages as files for any web server, under any base path, with the search index.
- **Code is highlighted** with Prism, in light and dark, with no script that calls out.

### For tenant developers

- **A tenant's docs writer can give a page a type and subjects** in Page details and make a new page from a type's template. A site with no types looks as it did.
- **`volvel dev` draws interface apps and docs apps** from local files with the instance's own packages.

## Unreleased: phase 28, the builder as the boards draw it, a phone layout, and publishing after a check

The builder looks and works as the owner's nineteen boards draw it, and an app has a phone layout, a readiness check before it is published, "View as" a group, and earlier drafts that can be restored. Nothing made before needs migrating: every new setting is optional, and a page without them is drawn as before, except that a list's places are renamed (see below).

### For operators

- **The console is set in Geist** (and Geist Mono for numbers such as "INV-9338"), with 36 px controls and hairline-separated panels. Instance branding may still change the face.
- **The builder has one header row:** the app's name (renamed in place), "3 draft changes", Desktop, Tablet and Phone, View as, Undo and Redo, Preview and Publish. Pages and "On this page" are in the left pane; "Add to page" is a panel under a search that matches words ("What do you want people to do here?"), with suggestions, a preview and what each widget is good for. Nothing is sent anywhere.
- **Every widget's inspector is one pattern:** the same header, four tabs with a dot only where something needs fixing, and grouped rows that open small editors. Page filters are chips, conditions are sentences, and one number-format picker shows the real number.
- **The canvas moves smoothly.** A dragged widget follows the pointer, the others slide, a chart is never blank while it is drawn again, and moving, sizing or renaming a widget reads no data again. A Section or a tab stays where it is as a widget comes to it, and takes what is dropped on it, from **Add to page** too. Every list with a drag handle slides.
- **A Text's height** fits its words, or is set by hand (drag its corner) and scrolls. Texts that were made taller by hand now also grow when their words need more, until their height is set.
- **Rows grouped under headings.** A Table and a List gain **Group rows by**: a heading over each day, week or month of a date (in the reader's own time zone), or each value of a choice, with how many rows it has in all.
- **A page's help is chosen** from the workspace's documents in a searchable window. A topic no document has any more is said in the publish check.
- **A tablet's layout is served.** A layout set for a tablet was drawn in the builder only; it is now what a tablet gets.
- **Fernhill gains Clinic operations**, an app that uses every widget, page kind and action.
- **A phone layout is made without work.** Each widget on a tablet or a phone is automatic or set by hand; on narrow screens it keeps its place, takes the full width, stacks below the rest or is hidden; a priority decides what stays near the top. A table is drawn as a list on a phone, and the filters collapse to "Filters".
- **Publish opens "Ready to publish".** It says what is missing (sources not found, actions not complete, forms not valid, a group that no longer exists, widgets hidden on a phone) and what will change, and offers "Try as" a group first.
- **View as** shows the page, its widgets, rules and actions as a group sees them. **History** restores an earlier draft.
- **Preview opens the draft**, saved first, in a tab of its own in the console. Actions there change the workspace's rows, and it says so. Where the app is published, it opens from there too.
- **A date is typed or picked** in the console and in apps: "Nov 21, 2026", "21 nov", "tomorrow" or `2026-11-21`, in the person's own language, with a calendar that works by keyboard. A phone keeps its own picker. A form's field may start with today, the person filling it in, or a fixed value.
- **Who can run an action.** A button, a row action, an Action group's button, a form's submit or a chart's click may name groups of members or of end users. Anyone else is refused by the server, a call made straight to the API too, and sees it greyed ("Only Billing can do this"). It only narrows. A widget can be shown only to some groups; that decides what is drawn and is not security.
- **A sheet or a modal is sized by its maker:** drag its edge in the builder to Small, Medium, Large, Extra large or Full. Served, it opens at that size, with its widgets laid out as placed; they stack only on a narrow screen. This replaces phase 26's rule that a served sheet or modal drew its widgets in one column.
- **A Markdown alert in a widget is drawn as a callout** with a rail and an icon. The Text widget is edited with the documentation's editor, with Source and Preview, a menu of components, and "Edit on the page".
- **Approvals, on a page.** A new widget, **Approvals**, lists the approval steps of the workflows you choose that wait for a decision, and lets a member approve or reject them where they work: a queue, rows or cards; each request with its details as Record detail draws them, how long it has waited and when it is due; a reason asked when rejecting; the next one open after one is decided. Who may decide is still set on the workflow's step. Only a member decides, as themselves; an end user, a guest and a service account see nothing (decision 0007). Where apps are served at an address of their own, requests are shown there and decided in the console (a button opens them), because an app written as code runs at that address. Fernhill's **Stock** page has it for the reorder flow.
- **Fernhill shows it:** Clinic performance's invoices are a table with status badges, a total, row actions, "select several" and buttons above it; the invoice sheet is large, with sections and a Mark paid that Practice managers and Billing run; Visits uses a card Section and pill Tabs. The setup makes a **Billing** member group (Rowan Ellis, Devi Shah) and says so at its end; the front desk board follows the selected visit, and the pet owners' account has "My details", the owner's own client row.

### For tenant developers

- `Action.runBy?: { groups }` and `WidgetRules.seenBy?: { groups }` name groups by path (`groups/<key>`, `end-user-groups/<key>`, or a bare key). `runBy` is enforced on the server and checked again at publish.
- A data input's source may be `{ selected: "<table or list id>" }` (the row chosen in it, on an app page) or `{ own: { table, by } }` (the current user's own row, where `by` holds their email).
- `POST …/page-actions` answers `started`, how many scripts and workflows it started.
- `@volvel/widgets` is published with the SDK, which depends on it. The types of pages and of actions are at `@volvel/widgets/page` and `@volvel/widgets/action`; the SDK no longer names a package that is not published.
- `core/table` and `core/list` gain `groupRows`: `{ column, by?: "day" | "week" | "month", descending? }`. `GET …/widget-data` takes `zone` (the reader's time zone) and answers a grouped rows input's first page with `groups`, each group and how many rows it has; `RowsData.groups` in the widget SDK, and the inspector control `groupRows`.
- `core/text` gains `height`: `fit` (the default) or `set`. In `@volvel/screens`, `CarryRequest.onDrop` is told the container it landed in, and a carried card says whether it is a `container`.
- `Page.size` (`small`, `medium`, `large`, `xlarge`, `full`) and `Page.icon` (a name from the kit's icon set). `PageWidget.layout` is `{ tablet?: { at }, phone?: { at }, narrow?: "full" | "stack" | "hide", priority? }`; leaving out tablet or phone means automatic.
- **Widget options.** `core/chart`: `smooth`, `points`, `values`, `axisTitles`, `colors`, `order`, `fillGaps`, and `compare` (a switch, with the page's date filter in `compareTo`). `core/stat`: `compare`, `delta`, `goodWhen`. `core/table`: a column's `as: "badge"` with `badges`, `align`, `width`, `sortable`, `total`, `phone`; `rowHeight`, `empty`, `stripes`, `buttons`, `select`. `core/list`: places `title`, `subtitle`, `right`, `badge`, `picture` (they replace `primary`, `secondary`, `meta` and `status`) and `look`. `core/detail`: `across`, `edit`, and a field's `section`. `core/button`: `tone: "quiet"`, `icon`, `full`, `place`. `core/actions`: `lineUp`, `showUpTo`, `place`, each button's `icon`. `core/section`: `look`. `core/tabs`: `look`, `opensFirst`, `remember`. `core/filter`: `sit`. `core/text`: `look`. `labs/goal`: `goalFrom`, `reached`.
- **Conditions** of a visual query gain `last` (`{ count, unit }`, counted back from today, today included) and `between` (`[from, to]`, both included).
- **Reads for choosing:** `GET …/column-values?table=&column=` and `GET …/column-counts?table=` (both under the table's row policy, with `data:read`), and `GET …/group-keys`. `core/form` fields gain `initial`; `core/detail` gains `figure`.
- **In the widget SDK:** `formatDay`, `sentenceCase` and `choiceWords` are how a date and a choice are said; a view may be given `viewer`, `viewing` and `refresh`.
- **A new widget, `core/approvals`,** with a data input whose source is `{ approvals: { flows?: string[]; whose?: "mine" | "all" } }` and the settings `look` (`rows`, `cards`, `queue`), `fields` (`[{ name, label?, hidden? }]`), `opens` (`sheet`, `modal`, `nothing`), `decided`, `askWhy` (`never`, `rejecting`, `always`), `approveLabel`, `rejectLabel`, `confirm`, `advance` and `empty`. Reading is `widget-data`'s, with a new data shape `approvals`; deciding is `POST /tenants/:t/workspaces/:w/page-approvals` (`{ path, page, widget, id, decision, comment?, draft? }`), answered with 409 and words when someone decided first. `GET …/flows` also lists each flow's `approvals` steps and its `title`.
- **In the widget SDK:** a view may be given `decide(id, decision, comment?)`; `WidgetDefinition.initialData` says what a widget is added with; the data shape `approvals` and the type `ApprovalsData`.
- **In the widget SDK:** `InspectorHint.group` names the group a setting is drawn in, and the controls `position`, `tiles`, `slots`, `icon` and `groups` are new.
- The editing core of the documentation's Markdown editor is a kit component, used by the console's docs and by the Text widget.

## Unreleased: phase 27, pages composed of sections, tabs, a search bar and toolbars

A page holds its widgets in Sections and Tabs. Its search box and filters are a widget on the page, Search and filter, and related buttons are one toolbar, an Action group. Suggestions help start a page from a table. **Nothing made before is kept as it was:** a page's or a dashboard's own `filters` are refused. Re-run the examples' setup, or move them into a Search and filter widget.

### For operators

- **A page's filters are a Search and filter widget** placed on it, not a bar above the page. A search box looks for words across the columns each widget shows; a filter by a column is a range of dates, a choice, a number or text. In a published app what was typed and chosen is in the address, so a reload and a link keep it.
- **A Section** groups widgets under a heading and may fold; a reader's fold is kept across a reload. **Tabs** show one view of a place at a time; the open tab is in the address. Widgets are dragged into them and out, or moved with ⋯ › Move to; one level deep.
- **An Action group** is a row of buttons; what doesn't fit goes under "More". It is for apps, as Button is.
- **"Add to page" opens with suggestions** for the page's table; a button offers to be grouped with the ones beside it; "+ Page" starts a list of a table, or a record page for it.
- **A list of rows sorts by any column of its table**, shown or not (newest first by when each was made).

### For tenant developers

- `Page.filters` and a dashboard body's `filters` are gone. A widget of type `core/filter` declares them in `config.filters`; a data input's `filters` bind to them by name, as before. A `search` filter's binding names `columns` (or a `column`) for a table read from menus, or a `parameter` for a saved query or SQL.
- A widget in a container says so: `in: { widget, tab? }`, with its `at` on the container's own twelve columns. `core/section` and `core/tabs` (`config.tabs`) hold widgets; a container is never in one.
- The core pack gains `core/section`, `core/tabs`, `core/filter` and `core/actions`. A definition may have a `role` (`container` or `filters`, the platform's pack only); views are given `title`, and a container's `place` and `tab`, a filter widget's `filters`.
- `@volvel/manifest/parts` exports the pure helpers for a page's filters and containers (`filtersOf`, `childrenOf`, `containerHeight`, …), for code where nothing may be compiled.

## Unreleased: phase 26, records, actions and forms in apps

An app's pages open on a record, and buttons, row actions and forms change records through actions that run on the server (S9 "Records and actions", decision 0004). Nothing needs migrating; bodies written for phase 25 are still valid, except a form whose submit saves nothing, which is now refused.

### For operators

- **An app's action is its own grant.** Whoever may open a published app may run its deployed actions. Each changes only the fields it names, on rows the person may read, with its conditions checked again on the server, in one transaction; the audit names the app, page, widget and action (`page_action.update`, `.create`, `.delete`). People who can't write a table through the API can still press a button that changes it, and nothing else.
- **`POST …/page-actions`** runs an action from the stored page (the draft only for someone who may edit it). **`GET …/widget-choices`** offers a reference's rows to a form. `GET …/widget-data` takes `record` and `behind`.
- **Pages open on a record** as a page, a side sheet or a modal, in the address (`?sheet=invoice&record=…`), so Back closes them and a link opens them. A sheet steps through the rows that opened it ("2 of 100"). A modal opened from a sheet goes over it.
- **The builder writes actions as steps** (ask to confirm, update, make, remove, open a page, close, say, start a workflow, run a script) and conditions as sentences, with no code. It makes a detail page for "When a row is clicked", a form from a table ("Add a form"), and previews a record page with a sample record.
- **A number on a dashboard shows the rows behind it**, following the page's filters.

### For tenant developers

- A page has `kind` (`page`, `record`, `sheet`, `modal`) and, for the last three, `record: { table }`. A widget has `on` (its events mapped to actions) and `rules.showWhen`. An input may read `{ record: "this" }`.
- `Action` is `{ confirm?, steps, when?, done? }`; values are a constant, today, now, the user, a field of a record, or what was asked, never an expression. The model's values are exported from `@volvel/manifest/action` as well, for code that runs where no validator may be compiled.
- The core pack gains `core/button`, `core/detail` and `core/form`; Table and List take `rowActions`. A form field may take a `format` (money typed in dollars and kept in cents).
- The widget contract gives views `act`, `can`, `why`, `listens`, `choices`, `close` and `selectedRecord`, and a definition may ask for no card (`layout.frame: "none"`).

## Unreleased: phase 25, apps and dashboards from one set of widgets

Apps made in the console and dashboards are now one system: pages of widgets from packs, configured in one inspector, read on the server (S9, decisions 0004 to 0006). **Nothing made before is kept:** a migration (`0085`) deletes members' dashboards and their shares, and interfaces and dashboards written in the old shapes are refused. Re-run the examples' setup, or write pages in the new shape.

### For operators

- **Members' dashboards are deleted** by migration `0085`. Resource dashboards and interfaces deployed before are refused at the next deploy until they are rewritten.
- **One endpoint reads every widget**: `GET …/widget-data`, which reads the stored page (the draft only for someone who may edit it) and runs each widget's data under the viewer's row policies. `GET …/dashboards/:d/widgets/:w/data` and `GET …/interface-targets` are gone.
- **A choice filter over a column** offers its values from `GET …/filter-options`, read as the viewer may.
- **The builder's inspector is Data, Display, Actions and Rules**, made from each widget's definition; size and place live on the page (drag, the arrow keys, Shift and the arrows, ⌘D, Delete, Esc); "Add to page" lists widgets by what they are for.
- **Text on a page or a dashboard is Markdown**, with the documentation's alerts, steps, tabs and folds.
- **A widget is carried from "Add to page" onto the page**, lands where it is let go, and what is in its way moves aside as it travels. A widget is moved the same way.
- **A widget not yet finished is kept while a page is being made** (no source yet, a pivot broken down one way), and drawn as waiting; a deploy still refuses it.
- **Not yet back:** forms, buttons, editing in a table, widgets that follow another's chosen row, the rows behind a number on a dashboard, and "See it as" (phase 29). Forms, buttons and the rows behind a number return in phase 26.

### For tenant developers

- `interface` bodies are version 2 and `dashboard` bodies version 3: `{ title, pages: [{ id, title, filters, widgets }] }` and `{ title, filters, widgets }`, where a widget is `{ id, type: "core/chart", title, at, data: { <input>: { source, filters } }, config }`.
- `@volvel/sdk` exports the widget contract (`defineWidget`, the hints, the data shapes) from `@volvel/widgets`, `defineInterface` and `defineDashboard`. `InterfaceWidget` and the kit's widget registry are gone.
- The core pack is `core/table`, `core/list`, `core/stat`, `core/chart`, `core/pivot` and `core/text`; `labs/goal` is the platform's trial pack.

## Unreleased: phase 24, the follow-through on phase 23's open items

Five items phase 23 left, each as the owner chose. A migration (`0084`) adds the record of what each dashboard widget names. Nothing needs migrating by hand.

### For operators

- **A dashboard follows a renamed query, for good.** A widget names a query by its readable path, and a deploy records the key of the query that path named. A widget whose path no longer resolves (its alias has run out) runs the query by that key.
- **A rename drafts the console's dashboards.** The rename dialog lists the console-made dashboards that name the query, and saves each as a draft with the new path. Discarding the rename sets aside only the dashboard drafts it wrote and that are unchanged; one edited since is kept.
- **A repository dashboard says what to change.** Its widget shows "Names `old`, now `new`: change it in the repository". It is not drafted from the console.
- **One feedback table for a workspace's sites.** `docs-feedback` is made the first time a site turns feedback on, and every site with feedback on writes to it, naming itself by `site_key` (the site app's key, which a rename keeps) and, for people, `site`. A second site only changes itself, and the dialog says which it does. Per-site `<site>-feedback` tables are no longer made, and ones made before are not read.
- **A doc writer turns feedback on alone.** They may draft and deploy `docs-feedback` with exactly its columns, and no other table.
- **A file a worker script replaces is kept like one replaced in the console:** until the tenant's audit retention ends, then removed. A source table's files belong to the source, so none are kept.
- **A data source's page fills the window.** The rows are the one scroller, the list of tables scrolls beside them.
- **A reference is named in the grid** when its table names no display column: `name`, else `title`, else the first text column, the same rule as the picker.

### For tenant developers

- `GET …/rename-effects/<path>` answers the dashboards that name a query, with their `ownership` and the number of widgets that do.
- A widget's data answer has `followed: { names, now }` when it ran through a recorded key.
- The rows API's `expanded` names rows by the shared rule `displayGuess` (exported from `@volvel/manifest`) when the table names no display column.
- `PUT drafts/docs-feedback` as a `table` is allowed for a caller who may change a docs site, when its columns are exactly `site_key`, `site`, `page`, `helpful`, `version` and `at`.
- The served docs site writes `site_key` and `site` with each answer.

## Unreleased: phase 23, what the owner chose for phase 22's open items

Eight decisions, built. Nothing needs migrating by hand, and a new migration only rewords the `doc_writer` role's description.

### For operators

- **A table's rows scroll in one place.** The table screen fills the window, with the header pinned, at any width. The Rows and Definition tabs both do.
- **A reference is found by typing.** The picker asks the server for rows whose display column contains what was typed, so a row past the first 200 is found. It shows 50 and says "Type to find more". A table with no display column is searched by `name`, `title` or its first text column.
- **A file in a row is replaced and removed from the row inspector,** after asking. The old file stays in the row's history (`row_file_history`) until the tenant's audit retention (400 days by default), then goes.
- **Release is one list of deploys,** with "Activate this version" on each, through the confirm that is a danger in production. Bundles never run in the workspace are under it, "Not yet run here". The "Bundles and rollback" table is gone.
- **Going back to an access release lists what it removes** ("These are removed") before it is done, and is a danger confirm when anything is.
- **A doc writer may deploy a site's feedback table,** and only that table, in the same deploy as the site that names it. Any other table is refused, as before.
- **The tenant overview counts what you may decide.** "Waiting for you" and "for someone else" are counted apart, and the tenant's queue lists the same; **Waiting for others** is read-only.
- **A list's filters are on a row of their own** under the title, in the shared header: the audit log, runs, events and every other list.
- **Queries are renamed** ("Name and path"), and an App Builder app's title is changed ("Rename"). An app's address is unchanged: changing it is for a later phase.

### For tenant developers

- `GET …/summary` of a tenant answers `approvalsWaitingMine`, as a workspace's does, counting the approvals surfaced to the tenant that the caller may decide.
- A route answers what going back to an access release would remove, before the rollback is sent.
- A caller with `doc:write` and without `deployment:write` may deploy a `table` draft that a `docs` site in the same deploy names as its feedback table, when its columns are exactly the feedback columns.
- Rows accept a filter `{"column": …, "op": "contains", "value": …}`, as before; the console now sends one for every typed search of a reference.

## Unreleased: phase 22, what the polish audit found

Corrections made once where they are shared, instead of again on each screen. Nothing needs migrating.

### For operators

- **Removal is everywhere.** A script, a flow, an extension, an App Builder app and a query are removed where they are listed, as a draft, and **Keep** takes the removal back before it is deployed. A flow, app or query that the repository manages is not offered for removal, since the server refuses it, and lists say who manages each.
- **A docs site has a publishing switch.** Off stops serving it and keeps its pages and its app; on serves it again at the next deploy. Removing the site's app also unpublishes it, and says so first. Page feedback can be turned off from the site's menu. Undo of a move restores the address, and a publish offers Undo.
- **Deploying a site that asks for feedback deploys its table too**, and the count says so. A member with only `interface:write` cannot deploy a table: if a developer leaves the feedback table as a draft, that member's docs deploy is refused.
- **Retention asks first** when any period gets shorter, naming the kind and its old and new days. It saves from the bar, as Branding does.
- **Approvals say for whom.** The overview counts what waits for you apart from what waits for others, and "Decide" opens exactly that queue. **Waiting for others** is a read-only view. A viewer is not offered Approve, a flow run says per step whether you may decide, and access releases show every change before approve or roll back and take a comment on a decline.
- **"Stop asking for a second person" and an SSO provider's "Turn off"** confirm, and say what they change. Nothing changes on the server: turning off two-person approval still does not wait for a second person.
- **Lists page.** Members, tenants, instance members, group pickers and events load fifty at a time, and search asks the server. A list that does not yet page says "Showing the first 200".
- **Git sync has one set of controls.** The page's own side-by-side choice for each file changed on both sides, with no default, and "Push with drafts". Push takes a commit message, with a default. The panel beside other screens keeps only "no repository" and "Follow this branch", and no longer defaults to keeping this workspace's version.
- **One promotion confirmation** in the Promote step and in a request's review, so a request with breaking names can be approved. A rollback in production is a danger confirm naming the workspace.
- **Renames.** A workspace, a tenant, an end-user group and a table are renamed from their screens, and a table's definition and row rules have undo and redo. A data source has "Change".
- **Editors save what was typed.** ⌘S right after typing, or typing during an autosave, no longer saves the text from before. Closing the widget editor or the row inspector with unsaved edits asks first.
- **Served sites.** Help in code apps stays open with motion and follows the theme. The docs phone sheet takes focus and returns it, the search list is a well-formed listbox, and a failed search, vote, copy or "Load more" says so and whom to ask.
- Runs, saved queries and App Builder show loading and failure before "none yet". The audit log's cut text and raw targets read as words. The release screen has one heading, and Promote names its real target.

### For tenant developers

- **A create never overwrites.** `PUT drafts/<path>` takes `create: true`: a path held by a draft or a deployed resource is refused with 409 `path_taken`. The console sends it for New script, New flow, New resource, Make an app and Add a schedule, and shows the refusal on the path field. A save without the flag, a save with a revision, the CLI and git sync are as they were.
- **A trigger's key on a script or flow page is `path#node`.** Its link opens that trigger.
- `GET …/summary` answers `approvalsWaitingMine` beside `approvalsWaiting`.
- A text area in a generated form is for `format: "textarea"`, or a `maxLength` above 1000 with no format. A one-line field is one line.

## Unreleased: phase 21, documentation that reads and writes like a documentation product

Documentation sites look and work like a documentation product, and the console changes pages and folders in place.

### For operators

- A docs app's pages are drawn in a new frame: the navigation, a home page, search that answers as it is typed, and a phone layout. Its stylesheet and script are still the instance's own files, under the same policy.
- A docs app takes one kind of POST, at `<app>/_feedback`: a reader's answer to "Was this page helpful?", for an app that asks. It is rate limited by address, refused from another site, and kept as a row of the workspace's own table, not in the audit log.
- `<app>/_search.json` and `<page>.md` answer the site's own script, to whoever may open the app.
- Docs sites now allow inline styles (`style-src 'self' 'unsafe-inline'`), as other apps already do, so that Mermaid can draw diagrams. Scripts are still the instance's own only.
- `/_platform/diagrams.js` is Mermaid and the instance's drawing, built with the console (3.4 MB, sent compressed when the browser takes it), and fetched only by a page that has a diagram. Nothing is fetched from another site.
- No migration.

### For tenant developers

- **A folder's order is its own page's `pages:` list.** `order:` is gone from a page's top: list the folder's pages and folders, by name, in its `index.md`. What is not listed comes after, by title. A page that still says `order:` is refused, naming the line.
- **Folders go as deep as they are written.** A page is no longer refused for being more than two folders down.
- **A docs app serves a top-level folder.** `docs: handbook/support` is refused: serve `handbook`.
- `::glossary` lists every term a collection's pages define, from A to Z. A block of code written as `mermaid` is a diagram, in the site's colours, that the reader can move and zoom.
- `::pages` lists what is in a page's folder. A folder's own page with nothing written in it does the same.
- Every component may sit inside any other. The editor's Insert writes it one level deeper inside another.
- `defineApp({ docs, feedback: { table } })` asks readers whether a page helped. The table needs `page` (text), `helpful` (boolean), `version` (text) and `at` (timestamp).
- `POST …/drafts/batch` saves several drafts at once, all or none: what the console uses for a change to the tree of pages.

## Unreleased: phase 20, the name Volvel, and documentation

The product is named Volvel. Every name that said Vynxlabs or `platform` where a person or a program meets it has changed, and no old name is accepted. There was no published version and no instance to keep working.

The console has help beside every screen, and a workspace has documentation of its own: pages of Markdown, served as sites.

### For operators

- The image's entry scripts are `volvel-start` and `volvel-worker-host`, and the worker's commands are `volvel-worker` and `volvel-worker-host`.
- In the Compose files: `PLATFORM_IMAGE` is `VOLVEL_IMAGE` and `PLATFORM_BIND` is `VOLVEL_BIND`. The project is named `volvel`, so Compose looks for volumes under that name. An install made under the old name keeps its data in the old volumes: start from new, or pass `-p vynxlabs-platform`.
- A worker reads `VOLVEL_URL`, `VOLVEL_WORKER_TOKEN`, `VOLVEL_WORKER_IDLE_EXIT` and `VOLVEL_WORKER_MACHINE`.
- `OTEL_SERVICE_NAME` is `volvel` when it is not set, and `volvel-worker` for a worker.
- An instance with no product name of its own shows "Volvel".
- A tenant export is stamped `volvel-tenant-export`. An export made before this is not read.
- One migration, `0081`, adds a built-in role, `doc_writer`. Nothing else in the database changes.
- **Help is in the image.** `F1` opens it beside any screen. It is fetched from the instance alone.
- `DOCS_URL`, new and optional: where the documentation is on the web. With it each page of the help offers to open online.
- Every setting the instance reads is listed in the help under Reference, from the table it reads them by. An environment variable the instance does not know is still ignored.
- Docs apps are served under a policy of their own: no script but the instance's own file, no inline style, and pictures from the app or from an `https` address.
- The API's description says what each route needs, under `x-access`.

### For tenant developers

- The packages are `@volvel/sdk`, `@volvel/app` and `@volvel/ui`. Change every import.
- The command is `volvel`, not `platform`: `volvel deploy`, `volvel dev`. It reads `VOLVEL_URL`, `VOLVEL_TOKEN` and `VOLVEL_EXPORT_PASSPHRASE`, and keeps its sign-in in `~/.config/volvel/`. Sign in again.
- A repository says where its files are in `volvel.yaml`, not `vynxlabs.yaml`. The `platform/` folder keeps its name.
- A resource that was renamed answers at its old path with the header `Volvel-Resource-Moved`.
- **Documentation.** A page is a Markdown file under `platform/docs`, or under the folders `docs:` names in `volvel.yaml`. `defineApp({ docs: "handbook" })` serves a folder of pages as a site. See "Documentation" in the SDK guide.
- A build, and every deploy, now refuses documentation that does not hold together: a link that leads nowhere, a term nobody defines, a page about a resource that is not there.
- `description` on a table's columns, and on `defineSchedule`, `defineWebhook`, `defineEventTrigger` and `defineBinding`. A column's is shown on its heading in the console and in apps.
- A page of an interface takes `help`, a topic of the documentation, and the app then offers that page as its help.
- `@volvel/app`: `terms()` gives the workspace's glossary, what its tables and scripts are for, and the pages that go with them, as far as the person using the app may know. `helpUrl(topic)` gives a page's address. `<HelpPanel topic="…" />` is a Help button that opens that page beside the app, and draws nothing for someone who may not read it.
- In the console, a page is moved by dragging it onto a folder of the tree, and what its top says is a form, "Page details", that writes the page's own source.
- New permissions: `doc:read` and `doc:write`. Whoever holds `doc:write` writes and deploys pages and nothing else. The built-in role `doc_writer` holds it.
- An error's `code` is one of a published list, in the help under Reference, and keeps its meaning. A sign-in that fails still carries the sign-in library's own code.
- A push through git sync writes a page as its Markdown file, and a pull reads one.

## Unreleased: phase 19, dashboards placed by drag, and motion that is kept

### For operators

- Nothing to do. No migration and no new setting.

### For tenant developers

- **Every sheet and dialog in the console and in apps slides or fades both ways**, and whatever is moved a place by a button or an arrow key is seen to move. Under reduced motion nothing moves, as before.
- **A dashboard's widgets are placed by dragging.** A widget has `at: { x, y, w, h }` on twelve columns, in rows 40 px tall. `width` is still read, and a widget with no place is laid in rows in order, so a dashboard file written for phase 18 is drawn as it was. Nothing has to be changed.
- **A dashboard refreshes by itself**, every 5 minutes unless its `refresh` says `off`, 1, 15 or 60, and says when it last did. The server runs each widget's query again for each person looking.
- **New in a dashboard's widgets:** `subtitle`; a figure's `trend`, `delta`, `goodWhen` and `caption`; a chart's `compare`, `horizontal` and the `heatmap` mark; a table's `cells` and `totals`. `GET …/widgets/:id/data` takes `part=trend`. All are optional, and a file without them is read as before.
- **Undo and redo in the dashboard builder**, with ⌘Z and ⇧⌘Z (Ctrl+Z and Ctrl+Y) or the buttons beside Filters: moving, stretching, adding, changing and removing widgets, the filters and the refresh, a hundred changes back. Each is saved as it is made.
- **The rail's areas show their screens and go nowhere**, and the breadcrumb's tenant and section are links; the workspace's name opens the list of workspaces. Tests that pressed a rail area as a link press a button now, then the screen.
- **Tables that show an answer sort, filter and have their columns chosen**: a dashboard's table, the rows behind a number, a query's result. Pressing a chart's bar opens the rows behind it.
- **`@vynxlabs/ui`'s `Dialog` has `size="table"`**, and `Chart` takes `onPick`. **`@vynxlabs/screens` exports `usePlacement`**, the drag placement the app builder and dashboards share.
- **`@vynxlabs/ui` gains** `Closing`, `Appear`, `useOpening`, `useLast`, `useFlip`, `useKeys` and `MoveButtons`. A `SchemaForm` list's move buttons are icons, named as before.

## Unreleased: phase 18, data you can ask questions of

### For operators

- **Database migrations 0076 to 0078.** Every approval there was keeps its place on the tenant's Approvals page. Columns gain what an enum's values are and what a reference does on a delete, and tables the column that stands for a row. Three built-in roles are given `sql:read`.
- **Row policies now read a signed claim.** Each database that holds tenants' tables gets a schema `vx` with a key and a function, `vx.claim()`. The first time an instance on this version opens a database, it compiles every table's row policy again to read who is asking from that claim, and says so in its log. Nothing is asked of the operator. A dedicated database must be reachable and writable for it, as for any upgrade.
- **`SQL_STATEMENT_TIMEOUT_MS`** (15000) is how long one query written in SQL may run.
- **A production workspace can be deleted**, by someone who holds `workspace_production:write`. No role holds it, not `tenant_admin` and not an operator: it is given only by adding it to a role by name. `DELETE …/workspaces/:w` answers 403 for production where it answered 409.
- **A permission can be explicit**: only its own name gives it, and `*:*` does not. `workspace_production:write` and `sql:read` are. `GET …/permissions` says which.
- **Approvals are a workspace's.** `GET /tenants/:t/approvals` and `…/approvals/decided` now list only approvals whose step says `surface: tenant`. `GET …/workspaces/:w/approvals` takes `mine=true`, and `…/workspaces/:w/approvals/decided` is new. The console has an Approvals page under each workspace's Operate.
- **Triggers, variables and connection groups are listed from their drafts**, each with `draft`: `new`, `changed`, `removed` or null. A client that compared these lists exactly sees the new field.
- **New routes:** `POST …/queries/run`, `GET …/queries/schema`, `GET …/queries`, `GET …/queries/saved/*`. Rows take `?expand=`.
- **Dashboards ask queries.** `PUT …/dashboards/:d` takes `body`, a dashboard as the `dashboard` schema describes it, where it took `page`; `GET` answers with `body` and `upgraded` where it had `page` and `problems`. A dashboard made before this is given converted, and is stored converted when it is next saved. `GET …/dashboards/:d/widgets/:widget/data` gives what a widget shows. Dashboards the workspace keeps as resources are listed with members' own.
- **`GET …/queries/visual`** runs a query built from menus, and **`GET …/queries/schema` no longer needs `sql:read`**: it gives the tables the caller may read rows of.
- **Database migration 0080.** A run and a flow run keep the trace they are part of.
- **OpenTelemetry.** Set `OTEL_EXPORTER_OTLP_ENDPOINT` and the instance sends traces and metrics by OTLP (HTTP with JSON) to it; set nothing and it sends nothing. One trace is the request, the run or flow run it started, the wait for a worker, the execution and each flow step. No collector is shipped. See "OpenTelemetry" in the self-hosting guide.
- **Prometheus.** `METRICS_TOKEN` lets a scraper read `/api/v1/metrics` with no member or API key. Two new series count requests by route and status and time them.
- **Every response has `x-trace-id`**, and a run and a flow run say their `traceId`.
- **Database migration 0079.** The console and each tenant's portal keep icons made from their logo.
- **The console has an icon.** `/favicon.ico` and `/site.webmanifest` are answered at the root, where `/favicon.ico` used to answer with the console's page. An instance with no logo gets the platform's own icon. Setting a logo in the console makes the icons from it, in the browser. **A logo set through the API alone gets none**: send `PUT /instance/branding/icons/:size` (or `/tenants/:t/portal/icons/:size`) for 32, 180, 192 and 512 as well, each a PNG of that size.
- **New dependencies:** `pgsql-parser` in the control plane (Postgres's own parser, as WebAssembly), and `@dnd-kit` in the console. Both MIT.

### For tenant developers

- **Enum columns.** `column.enum(["new", "paid"])` holds one of its values and `column.enumList([...])` several. A row's type is narrowed to them, and the database refuses anything else. A value can be written `{ value, label, color, renamedFrom }`. A value taken out of the definition stays on the rows that hold it and is offered no more; one given `renamedFrom` is rewritten in every row.
- **A text column becomes an enum** only when every row already holds one of its values. The deploy is refused otherwise, naming the values in the way.
- **References say what a delete does**: `column.reference("devices", { onDelete: "set_null" })`, or `cascade`. Left out, the deletion is refused as before. Every reference is now indexed.
- **A reference pointed at another table is held to that table.** It was not before: the old constraint stayed. A deploy that changes where a reference points is refused while rows point at the old table.
- **`display`** on a table names the column that stands for a row. `GET …/rows/<table>?expand=<column>` gives it for the rows a reference points to.
- **SQL.** With `sql:read`, `POST …/queries/run` runs one SELECT over the workspace's tables, each named by its path. Only reading is possible, each table needs `data:read`, and each table's row policy applies to the caller. See [Decision 0003](docs/adr/0003-read-only-sql.md) for what a query may and may not contain.
- **`defineQuery`** keeps a query by name, with parameters. It is run with `GET …/queries/saved/<path>` by whoever may read its tables, as themselves.
- **Dashboards** are figures, charts, tables and pivots over queries: built from menus over a table and the tables its references point to, from a saved query, or from SQL. A dashboard's filters narrow every widget bound to them, a number opens the rows behind it, and a result downloads as CSV or a spreadsheet. A dashboard can be kept as a `dashboard` resource, deployed and promoted like anything else.
- **An approval step takes `surface: "tenant"`** to be listed on the tenant's Approvals page as well as its workspace's. **A step that says nothing is now listed in its workspace only.** Flows whose approvals should be seen tenant-wide need the line added.
- **A table that comes back from retirement is given its row policy again**, whether or not the policy changed.

## Unreleased: phase 17, resource identity

### For operators

- **Database migrations 0068 to 0070.** Every resource, version and draft gets a `key`, which is its path. `run.resource_id` and `flow_run.resource_id` become nullable and stop holding a bundle's ID. Titles are filled in from bodies. A tenant export's format number does not change.
- **A deploy matches resources by key, so a resource can be renamed.** The same key at another path is a rename in place: the resource keeps its ID, its history, its runs, its rows and what the workspace bound to it. The summary counts `renamed` and each change says `from`. New refusals: `kind_changed` (a key that belongs to another kind) and `path_taken` (a path the deploy does not free).
- **The path a renamed resource had keeps answering for 90 days.** Answers reached through it carry `Deprecation`, `Sunset`, `Warning` and `Vynx-Resource-Moved`. An app's old address redirects with 308. `GET …/aliases` lists them and `DELETE …/aliases/<path>` ends one; the console shows them under a workspace's Resources.
- **Resources answer with `key` and `title`.**
- **A change to the name of an agent's tool is named, and promoting it to production is confirmed.** A deploy's summary has `breaking`. Promoting one to a production workspace without `confirmBreaking: true` answers 409 `breaking_changes`; the preview lists them. The console asks; `platform promote` takes `--confirm-breaking`.
- **The release screen can allow a deletion the rename guard refused**, after asking.
- **Database migrations 0071 and 0072.** Member groups, groups of end users and service accounts get a `key`, made from their name. `tenant_release` records each change to a tenant's access. Roles that could change groups, service accounts or roles are given the new `access:write`.
- **A tenant's access is released.** `GET …/access` reads a tenant's groups, service accounts, own roles and what they are given as resources and files. `POST …/access/plan` says what releasing a set would change, `POST …/access/releases` does it, and `…/releases/:id/rollback` goes back. See the phase document for the refusals.
- **Optional approval by a second person.** `PUT …/access/approval`. With it on, a release, and every change to a group, a service account, a tenant role or what one is given made in the console or the API, answers 202 and waits. Routes that used to answer 201 or 204 can now answer 202: `{ waiting: true, release, detail }`.
- **Groups and service accounts can be renamed** (`PATCH …/groups/:g`, `PATCH …/service-accounts/:id` with `name`). The key stays.
- **Deleting a group or a service account is refused while a workspace's bundle still gives it access** (`principal_in_use`). It used to remove that access without a word.
- **`tenantBranch`** on `PUT …/git-repository`: each release of the tenant's access is committed to that branch, under `tenant/`.
- **Database migration 0073.** Steps waiting for approval get their approvers by ID.
- **A group can be renamed while an approval waits for it**, and its members still decide it. A group that a waiting step names cannot be deleted. A deploy warns when a flow names its approvers by a group's title, or names a group the tenant does not have.
- **Groups of end users can be renamed** (`PATCH …/end-user-groups/:g`). A group cannot be called by another group's key.
- **A resource is renamed from the console.** `PUT …/drafts/<path>` takes `path`, the path the resource is to have, and `title`. A draft answers with `key`, `title`, and `renamedFrom` with `change: "rename"`. New refusal on saving a draft: `path_taken`.
- **Resources answer with `definedIn`**, the file in the repository that defines one, when its bundle said.
- **Git sync reads and writes resource files anywhere in the repository**, not one folder. A file under `src/` is pulled, edited in the console and committed back where it is; a rename moves it. A file is rewritten only when what it says changed in the workspace.
  - **Breaking for API clients:** `conflicts`, `applied` and `changedOnBranch` on `POST …/git/push` and `…/git/pull`, and `files[].path` on `GET …/git/compare`, are now paths from the repository's root (`platform/orders/hello.script`). `resolutions` takes those; the old form is still understood. Compare adds `files[].resource`.
  - The first push to a new branch leaves resource files outside the console's folder that the workspace does not have, and answers `state: "behind"`.
  - A push that would leave the branch unable to build writes nothing and says why.
  - **Database migration 0074** moves each workspace's sync state to repository paths.
- **Name and path in the console.** One dialog, on the resources list and in the script, flow and resource editors, shows a resource's key and changes its path and its title, as a draft. `PUT …/drafts/<path>` with `title: null` now takes the title away; it used to keep the old one.
- **"Move to a file".** The editor of a schedule, trigger, variable or other kind without code, opened on one the repository's code defines, offers to move it to a file: a draft that takes it over as it is.
- **A release of a tenant's whole access says what it undoes.** `summary.warnings` on `POST …/access/plan` and `…/access/releases` names each group, service account or role that was last changed one at a time, in the console or the API, since the last release of the whole set. `platform tenant plan` prints them.
- **A file written by hand keeps its comments when the console changes it.** A push writes only what is said differently into the file as its author wrote it: comments, order, quoting and blank lines stay. `platform pull` and `platform tenant pull` do the same to the files in a working copy.
- **Database migration 0075** adds `workspace_git.synced_said`. A workspace's changes since its last sync are now told by what its resources say, so a developer changing a hand-written file twice is no longer a conflict.
- **A run that was going when a resource was renamed still reaches it** by the path its bundle knows: variables, connections, connection groups, tables and data sources. An event published by a name it had goes out under the name it has now.
- **Connecting an empty repository says so.** `PUT …/git-repository` answered "The branch was not found" for a repository with no commits. It now says to make a first commit on the default branch, and names the branches there are when the default branch is called something else.
- **`GET …/git/compare` says what each difference is**: `files[].change` is `new_here`, `removed_here`, `new_there`, `removed_there` or `changed`. The console shows it. A resource taken over from the repository's code shows as new here, since code has no file.
- **The release screen explains a takeover from code** and points out drafts saved more than a day ago before every draft is deployed. The script editor says that a script the code defines can be replaced from the console, not converted.
- **Fixed: undoing a rename was reported as breaking**, and promoting it to production asked for confirmation. A resource that takes back a path it had cuts nobody off.
- **Fixed: `POST …/promotions` with no body answered 400** on this branch. It takes none again.
- **`GET …/resource-files` adds `elsewhere`**: the files of resources kept outside the console's folder, by path from the repository's root. It takes `roots`. `platform pull` writes them where they are.
- **A group pushed by a directory is marked as the provider's** (`managedBy: "provider"`), and no release removes it.
- **A deploy that looks like a rename done wrong is refused.** Deleting a script or flow with runs, a table with rows, or anything with access given to it by hand, while creating another of the same kind, answers 409 `rename_suspected` and names each path and what it holds. `allowDelete` (a list of paths) lets it through, on `POST …/deployments`, `POST …/promotions`, a promotion request's decision and `POST …/git/pull`; the promotion preview takes `?allowDelete=a,b`. Deleting a resource in the console is not affected.

### For tenant developers

- **A definition that is not exported fails the build**, by name. Before, it was left out without a word, and the next deploy deleted it. This includes two files that export the same name through `export *`, which cancel each other out: export each by name. Needs the SDK of this release in the repository; an older SDK builds as before.
- `platform deploy` and `platform promote` take `--allow-delete <path>`, once per path, for a deletion the instance would refuse as a suspected rename.
- `platform deploy` lists what it created, updated, renamed and deleted, and prints the deploy's warnings.
- **Moving a resource to another path.** Give it `key`, set to the path it had: `defineScript({ path: "lending/requests/file", key: "requests/submit", … })`. It stays the same resource. Without `key` it is a delete and a create, which the instance refuses when the old one holds runs, rows or access. Every `define*` also takes `title`.
- **A key never changes**, and is unique in the workspace. Something new at the path a moved resource had must say a key of its own; the build tells you.
- **A reference written as text may name a moved resource by its key.** `script: "requests/submit"` keeps building after the move and the build notes the new path. A reference made by passing the definition needs nothing.
- **Bundle format 4** carries `key` and `title`. The CLI writes it only when a resource says one, so a repository that says none still deploys to an older instance. See `docs/contracts/bundle.md`.
- A schedule that starts a flow that is not in the repository now fails the build.
- **A repository can bring up its tenant's access.** Files named `<key>.<kind>.yaml`, kept anywhere in the repository, for `group`, `end_user_group`, `service_account`, `tenant_role` and `tenant_binding`. `platform tenant plan --tenant <slug>` says what a release would change, `platform tenant release` does it, and `platform tenant pull` writes what the tenant has now.
- **Name a group or a service account by key in a binding:** `principal: { type: "group", key: "tech-desk" }`. A binding by `name` still works, and each deploy tells you the key. A key nobody has fails the deploy and names the file to add.
- **Name a flow's approvers by the group's key:** `approvers: { groups: ["tech-desk"] }`. By title still works, and the deploy tells you the key.
- **Rows that belong to a group should hold its key.** A `text` column checked with `in: "groups"` matches a group's key as well as what it is called. A row that holds the name stops matching when the group is renamed.
- **An app's session has `groupKeys`**, the keys of an end user's groups, beside `groups`, which is what they are called. Decide by the keys.
- **Resource files can be kept anywhere in the repository.** `platform build` finds `<name>.<kind>.yaml` in any folder. A file under `platform/` or a root listed in `vynxlabs.yaml` (`roots: [src]`) gets its path from where it is; anywhere else it says `path:`. A file may also say `key:` and `title:`. The console changes only files in its own folder (`platform/`).
- **`platform schemas`** writes a JSON Schema for each kind's file to `.platform/schemas/`, and tells VS Code which files each checks (`yaml.schemas` in `.vscode/settings.json`, keeping what is there). `<name>.<kind>.yaml` then completes and is checked as you type. Run it again after upgrading the CLI.
- **`docs/sdk-guide.md`** covers keys and renames, tool names, files, and a tenant's access. `examples/higher-ed-devices` and `examples/fernhill` name their groups and agents by key and define them under `tenant/`.
- **Choose the name of an agent's tool.** `defineScript({ …, mcp: { name: "submit_device_request" } })`, and the same on `defineFlow`. The agent sees exactly that, and it no longer changes when the path does. Without it the name is made from the path as before (`run_requests__submit`), and after a rename the old name keeps working for 90 days. Choosing a name for a script that already has a tool changes that tool's name at once: the deploy says so.
- **Breaking: two scripts, or two flows, whose paths make the same tool name fail the build and the upload.** A tool's name is made from the path with `-` written as `_` and cut at 64 characters, so `desk/look-up` and `desk/look_up` collide, as two long paths can. An agent was offered one and could not reach the other. Give one an `mcp.name`, or another path.
- **Fixed: the CLI found a tenant by its slug only among the first 200** the key could see. It reads every page.
- **`examples/higher-ed-devices` keeps what has no code as YAML files** under `platform/`: apps, screens, theme, a variable and a schedule. Its README explains who owns a resource, and why that split keeps the console from taking anything over.

## Unreleased: phase 16, visual refinement

### For operators

- **No database change.** The preferences API accepts two more keys: `seen:<list>` (whether a member has read a list's description) and `operator.strip` (the operator-access strip a member hid).
- **Lists start higher.**
  - A list's description shows on a member's first visit, then folds behind an ⓘ beside its title.
  - A list's title, filters and actions share one row from a laptop's width. Filters' labels are read by screen readers, not shown.
  - A note about the whole list ("3 runs are waiting for a person") sits beside its title instead of above the table.
  - On every list the first row now starts within 160 px of the top of the work area.
- **Operator access** is a one-line strip under the header, instead of a notice above every screen. "Hide" folds it to an "Operator" mark in the header, from which it comes back or access ends. A new grant shows the strip again. What is recorded for the tenant does not change.
- **Production** is marked three ways that agree: a filled amber tag in the header, the same tag in the workspace switcher, and an amber rule under the header. Dev shows none of them. "Instance · operator" is now a neutral tag.
- **Times and durations** read the same everywhere: "420 ms", "3.0 s", "4m 12s"; "5m ago" in lists; "16:38:54" today and "2026-11-16 16:38:54" otherwise. Pointing at a time shows it in local time, in UTC and how long ago. IDs are cut in their middle (`01a1e7…00999`), with the whole on hover and a copy button.
- **Long paths keep their last part** (`bil…/record-payment`), and cut text shows whole on hover.
- **Fewer boxes.** A notice inside a panel drops its border. Workspace settings is one panel of rows, its delete a row with a red action.
- **Motion.** A run that starts while the runs list is open fades in; while you are down the list, or have rows checked, it waits behind an "N new runs" button. Tooltips open as menus do. Under reduced motion nothing moves, the flow canvas included.

### For tenant developers

- **Breaking: `Card` is now `Panel`.** Rename the import and the tag. A `Panel` with no `title`, `action` or `footer` draws only its border and surface; add `padded` for `Card`'s padding.
- **`Panel`** is the kit's one container. A `Notice` or `Facts` inside it drops its border. `ContainedArea` marks other containers the same way; `Notice` takes `bare`.
- **`Popover`**, a small panel opened from a control, closed by Escape or a click outside.
- **Icons.** The kit's marks are now lucide icons: checks in menus and comboboxes, clear and remove, the grid's sort arrows, the log viewer's arrows, the day picker's arrows, and the close of dialogs and sheets. `@vynxlabs/ui/icons` exports `ICON` (14, 16 and 20 px) and `STROKE`, and `PageShell` draws every icon at that stroke.
- **`duration`** now writes "4m 12s" and "2h 5m", not "4 m 12 s".
- `TextField` and `SelectField` take `labelHidden`, for a field in a toolbar. `Menu` items take `detail`, drawn after the label.
- Tooltips and context menus now use `motion-base` with a 4 px shift; `motion-instant` and the `animate-arrive` animation are new.


## Unreleased: phase 15, expert efficiency

### For operators

- **Database change.** Migration 0066 adds `member_preference` (a member's own settings) and `member_saved_view` (saved views of a list). Both are preferences: they are never audited, and are not exported with a tenant. Saved views go when their tenant does.
- **Preferences API.**
  - New `GET /me/preferences`, `PUT /me/preferences/:key {value}` and `DELETE /me/preferences/:key`.
  - Only the keys the console keeps are accepted: `theme`, `panel`, `shortcuts.single-key`, `editor.*`, `density:*`, `split:*`, `palette.pins:<tenant>`.
  - Each value may be at most 4 KB, and a member keeps at most 200.
- **Saved views API.** New `GET /me/views?tenant=&workspace=&list=`, `POST /me/views`, `PATCH /me/views/:id` and `DELETE /me/views/:id`. Views are private to their maker, and names are unique per list, ignoring case. A member keeps at most 50 views per list.
- **The console's theme, table density, pane sizes and editor tabs follow a member between browsers.** The first sign-in after upgrading moves what this browser had kept onto the server.
- **Keyboard.**
  - Every shortcut is listed under "Keyboard shortcuts" in the account menu and the palette, as well as on `?`.
  - Single-key shortcuts (`?`, `/`, `j`, `k`, `x`, `g` then a letter) can be turned off there.
  - New shortcuts: `g` then `o`, `r`, `f`, `s`, `t` or `a` goes to the overview, runs, flows, scripts, triggers or approvals; `/` searches the list on screen; ⌘S saves at once in the flow editor, the app builder and dashboards.
  - ⌘K now opens the palette from inside the code editor.
- **Command palette.**
  - With a run, script, flow, trigger or approval open, ⌘K first offers what can be done with it: run again, retry, cancel, start, pause, approve.
  - Anything found can be pinned (⌘P, or "Pin to the palette"), and pins come before recent items.
  - Results are grouped under headings.
  - Every result opens its own page: a script opens its page rather than its editor, a person opens their member page, and an app opens in its list.
  - A failed search says so, with the request ID and Try again, rather than "Nothing matches".
  - ⌘↵ "Run again" now asks first.
- **Database change.** Migration 0067 adds two partial indexes, on succeeded script runs and on succeeded top-level flow runs, by workspace, path and ID. They make the last success before a run a short read however long the history.
- **Comparison API.** New `GET runs/:id/previous-success` and `GET flow-runs/:id/previous-success`. Each gives the last success of the same script or flow before this run (or `null`), its version and timing, and whether the version and the input differ from this run's.
- **Batch API.**
  - New `POST runs/batch {action: cancel|rerun, ids}`, `POST flow-runs/batch {action: cancel|retry|restart, ids}`, `POST trigger-pauses/batch {paused, reason?, triggers}`, `POST drafts/batch-discard {paths}` and `POST /tenants/:t/approvals/batch {decision, comment?, approvals}`.
  - Each takes up to 100 items. Each item is done by its single action's own route, as the caller, so it is checked and audited exactly as it would be alone.
  - The answer is `{results: [{id, ok, status, detail?, requestId?, runId?}], done, failed}`.
- **Batch actions in the console.**
  - Rows can be checked on the runs list (Cancel, Run again), approvals (Approve or Reject, with one comment) and triggers (Pause, Resume). Shift and a click checks a range.
  - When some items are not done, a dialog lists each one with why and its request ID, and offers to retry just those.
  - Release deploys, or sets aside, only the drafts chosen.
  - The triggers list's kind filter is now kept in the address.
- **Saved views and columns.**
  - The runs list, the audit log, events and a table's rows have a "Saved views" menu. It saves the list's filters, sort, columns and density by name, and puts them back in one choice.
  - A view is private to whoever saved it. Its link carries the view, so anyone who may see the list opens it the same.
  - The runs list and the audit log can hide columns and reorder them, with Move up and Move down. The choice is kept in the address and in views.
  - The events list's name filter is now kept in the address.
- **Panes.**
  - The flow editor's canvas and step settings, the canvas and its test run, a run page's attempts and details, and Release's drafts and deploy panel can be resized by dragging or with the arrow keys; a double-click resets them.
  - The flow editor's step settings and a run page's attempts can be folded away (Enter on the divider) and opened again from the rail they leave.
  - The panel beside every list can be made wider or narrower.
  - Every size is kept with the member's settings.
  - The step chosen in the flow editor, the canvas position (for the session), a run's Input or Output tab, and a flow run's Timeline or Graph are kept, in the address where they can be.
  - The runs list's Columns, Density and Views tools are now icon buttons, so they fit beside the filters.
- **Flow canvas.**
  - Steps can be copied, cut and pasted (⌘C, ⌘X, ⌘V), within a flow or into another, and duplicated (⌘D). Pasted steps whose names are taken get a suffix, and references between them follow the new names.
  - A right-click, or Shift+F10, opens a menu on a step (Duplicate, Copy, Rename…, Remove) or on the canvas (Paste, Select every step, Fit the flow in view).
  - With several steps chosen, the panel says so and offers Duplicate and Remove. Dragging a box of steps is one step to undo.
  - **Fixed:** renaming a branch's case now keeps the connection that leaves it. Before, the connection still named the old case.
- **Since it last worked.**
  - A failed or canceled run's page says when the script or flow last succeeded, on which version, whether the input and version differ, and how long each took.
  - When the input differs, the difference can be shown. When the version differs, "Compare the source" (or "Compare the flow") opens the two versions side by side.
  - The palette offers "Compare with the last success" on a run's page.
- **Wide screens (1920 px and up).**
  - A run page shows its log beside its input and output, and a flow run its timeline beside the chosen step.
  - The overview has three columns and may be up to 1920 px wide.
  - The runs list's Target column keeps what it needs, and the panel beside lists is wider.
- **Fixed:**
  - A run page now scrolls. On a window shorter than the page, what was below the fold could not be reached.
  - A failed run's last attempt now reads "failed" even when the script threw without logging an error. Before, it read "succeeded".

### For tenant developers

- **New in `@vynxlabs/ui`:**
  - `Tooltip`, `TooltipProvider` and `Kbd`;
  - `Button` takes `tooltip` and `keys`. A disabled button with a tooltip is wrapped so that it can still be focused and say why it is disabled.
  - `ContextMenu`, with the same items as `Menu`. Menu items take `keys`, the shortcut shown beside them.


## Unreleased: phase 14, one design system

### For operators

- **Database change.** Migration 0064 records when, and by whom, each stored credential was last set: connection and data source credentials, connection group members, the Git token and identity providers' secrets. A trigger stamps it whenever the sealed value changes. Credentials stored before the migration take their row's last change as their date, with no name. Every change's transaction now sets `vx.actor_type` and `vx.actor_id` locally for this.
- **Rows API.**
  - Row cursors now point after the last row seen (keyset), wherever a table has a key and is sorted by one column or none. Pages no longer repeat or skip rows when rows are added meanwhile, and deep pages cost the same as the first. Cursors stay opaque, and old offset cursors still work.
  - New `POST rows-deletions/*`, written `POST /workspaces/:w/row-deletions/<table> {ids}`. It deletes up to 1,000 rows the policy allows, in one statement, and returns `deleted` and `missing`.
  - New `GET rows-export/<table>?filter=&sort=` streams the rows the caller may read as CSV, up to 100,000. Values a spreadsheet would run as a formula start with an apostrophe.
- **Database change.** Migration 0065 adds two indexes to the audit log, by actor and by target, for searching a tenant's log. Made on the partitioned table, they reach every month's partition.
- **Audit API.**
  - `GET audit` takes `targetType`, `workspaceId` and `q` (text in the action, target or kind of target), and its entries carry `targetLabel`, what the target is called now.
  - New `GET audit/:id` for a link to one entry.
  - New `GET audit-facets` gives the actions, actors and kinds of target among the entries the same filters keep, with counts.
  - New `GET audit-export` streams the same entries as CSV, up to 100,000.
- **People API.**
  - New `GET principals?q=` finds members, groups, service accounts, end users and groups of end users by name or email.
  - `POST members` takes optional `bindings` (role, and workspace), given in the same change as the membership. Each needs `binding:write` where it applies.
- **Creating a tenant can make its creator a member.** `POST /tenants {addCreator: true}` makes the operator a member of the new tenant holding `tenant_admin`, in the same change and in its audit log. The console's dialog offers it, checked by default. Without it, as before, an operator works inside only through an access grant.
- **Workspace summary.** `GET /workspaces/:w/summary` adds `scripts` and `flows` (deployed or in draft), `everRan` and `workersOnline`, for a new workspace's first steps.
- **Scripts list.** `GET scripts` lists scripts that are only drafts too, with `draft` and `deployed` on each.
- **New API.** `POST /workspaces/:w/secrets {name, value}` makes a secret and refuses a name already in use (409). `PUT secrets/:name` still sets or replaces one. Connection, data source, group member, Git repository and identity provider responses carry `credentialSetAt` and `credentialSetBy`.

### For tenant developers

- **The kit's tokens are version 2, and apps built on `@vynxlabs/ui` look slightly different.** What moved:
  - **Type.** New roles `text-display-lg` (26 px), `text-emphasis` (15), `text-body-sm` (13), `text-code` (13, mono) and `text-code-sm` (12, mono). `text-display` is now 20 px (was 26), `text-title` 16 (was 18), `text-meta` 12 (was 12.5) and `text-label` 11 (was 12). Line heights are whole pixels. `text-telemetry` and `text-micro` are gone: use `font-mono text-code` and `text-meta`.
  - **Corners.** Panels are 8 px (was 10). New `rounded-inner` (2 px inside the control radius, for tags, chips and cells) and `rounded-overlay` (dialogs and sheets). A theme's `radius-panel` still overrides it.
  - **Elevation and layers.** `shadow-overlay` (menus, popovers, toasts), `shadow-modal` (dialogs, sheets) and `shadow-drag`, deeper in dark. `layer-sticky`, `layer-sheet`, `layer-dialog`, `layer-popover`, `layer-toast` and `layer-skip` in place of z-index numbers.
  - **Controls.** `h-control` is the page's control height: 36 px by default, set by `--vx-control-height`. `Button` takes `size="large"` (always 36 px) beside `regular` and `small`, and shows a pressed state. Inputs pad 12 px.
  - **Motion.** Dialogs fade and settle, sheets slide in from their edge, menus and comboboxes fade in (`motion-fast`, `motion-base`, `motion-slow`). Nothing moves under `prefers-reduced-motion`.
  - **Prose** is set to one measure, `max-w-measure` (72ch).
- **What to do.** Nothing, unless an app used `text-telemetry` or `text-micro`, or depends on the old sizes. Look over your app's screens after upgrading.
- **Fields** (`TextField`, `SelectField`, `TextAreaField`, `NumberField`, `DateField`, `ComboboxField`): the error is tied to its control by `aria-describedby`, beside the hint, which now stays. An invalid control has a danger edge. `required` shows a mark, and `required={false}` shows "optional". The marks are hidden from assistive technology, which hears the control's own `required`, so labels and accessible names are unchanged. `FieldFrame` is exported, to give a field of your own the same label, hint and error.
- **Toasts** take a `title`, a `link` to the result and an `info` tone. Three show at a time, and Esc dismisses one. `ToastProvider` takes `navigate` to follow links through your router.
- **`Button loading`** shows a spinner beside the label, sets `aria-busy` and refuses a second press.
- **Served apps lay out by the room they are given** (container queries), not by the window's width. The page switches to its 12-column grid once it has 672 px, about a tablet's width. A page embedded in something narrower stacks as a phone's does, and the App Builder's phone and tablet previews now show what a phone and a tablet would.
- **`Grid navigation="grid"`** follows the WAI-ARIA grid pattern:
  - one tab stop, with arrow keys, Home/End and Page keys between cells;
  - Enter or F2 to edit, Escape to put a value back, Space to check a row;
  - a sticky header and a pinned first column;
  - `density` (`compact` rows are 28 px), and checkboxes through `checked` and `onCheck`.
  
  Without it, the grid works as before.

## Unreleased: phase 13, the debugging and authoring loop

### For operators

- **Database changes.** Migration 0062 adds a short output summary to runs and flow runs, and 0063 adds a workspace's time zone. Runs that ended before 0062 have no summary.
- **Payloads are masked where they are shown.** `GET runs/:id` and `GET flow-runs/:id` (input, output, each step's input, output and detail) and the approvals list replace secret-looking values with `"[redacted]"`. A value is masked when its schema marks it `writeOnly`, `format: "password"` or `x-secret`, or when its key names a secret (`password`, `token`, `apiKey`, `authorization`, `clientSecret`, and keys ending that way). What is stored, what workers receive and what a run again uses are unchanged. Clients that read payloads from the API, such as scripts that check another run's output, see the masked form.
- **Workspaces have a time zone,** `UTC` until set in workspace settings or with `PATCH /workspaces/:id {"timeZone": "Europe/Berlin"}`. New schedules start in it; existing ones keep their own.
- **"Cancel queued runs" from a filtered runs list cancels only what the list shows.** It used to cancel every queued script run in the workspace, flow steps included. `POST runs/cancel` takes the list's `filters`; without them it behaves as before.

### For tenant developers

- **New API:**
  - `GET activity` takes `sort=started|duration` and `dir`, and its rows have `outputSummary` and `scheduledFor`.
  - `GET connection-bindings/*` and `GET variable-values/*` read one.
  - `GET triggers?target=`.
  - `GET references?drafts=true`.
  - `GET flow-runs/:id/definition` (the flow as the run ran it).
  - `GET script-source/*?run=|bundle=`.
  - `retry-plan?bundle=` reports `bundleVersion` and `changed`.
  - `POST test-runs` takes `triggerNode` and `testFrom {flowRunId, node}`, and runs the deployed version when there are no drafts.
  - `schedule-firings` takes `node`.
- **A flow run can be retried from its failed step on a newer version** (`bundle: "active"` or `bundleId`), as long as the steps it keeps are the same there. It is refused, naming them, otherwise. `runs/:id/rerun` takes `bundleId` too. A step retry still keeps the original input.
- **Bundles carry the console's sources and a source map** (`consoleSources`), so a failure in code written in the console points at its line.
- **`LogViewer` from `@vynxlabs/ui`:**
  - Search finds and steps through matches, and "Only matching" narrows to them.
  - Lines are numbered and link as `#L42`.
  - Lines, a selection or everything can be copied, and fields open in place.
  - A mark starts each attempt, and follow pauses when scrolled up.
  - Levels are chips with counts, where they were a `<select>`.
  - Logs past 500 lines draw only the lines in view. The default height is now `min(70vh, 48rem)`.
  - New optional props: `fill` and `firstLine`. `LogLine` gains `attempt`.
  - Tests that read `role="list"` or the level select should use the `Log lines` region and the level buttons.

## Unreleased: phase 12, trust and access

### For operators

- **`GET /api/v1/instance` returns `publicUrl`,** the address set in `PUBLIC_URL`. The console fills it into the command that starts a standalone worker.
- **Console branding warns about colors that are hard to read.** The preview lists each pair under 4.5:1 for text, or 3:1 for the edges of controls. Saving is still allowed.

### For tenant developers

- **The kit's default colors are darker where they were hard to read,** to meet WCAG 2.2 AA:
  - in the light theme, `ink-muted` is `#4b5666`, `ink-subtle` is `#586474`, `attention` is `#9a4707` and `success` is `#1b6e45`;
  - in the dark theme, `ink-subtle` is `#8a97a7`.

  A new token, `line-control` (`#748090` light, `#6b7b90` dark), draws the edges of inputs, selects and secondary buttons at 3:1 or more. Apps and portals on the defaults look slightly darker. A theme that sets these tokens keeps its values, and can set `line-control` too.

- **Toasts from `@vynxlabs/ui` read better and wait for people.** A `danger` toast stays until it is dismissed instead of leaving after five seconds, and is announced as an alert. Other toasts wait while they are pointed at or focused, and are announced once, as they are added to the toast stack, which is a live region of its own. Failures sit together below the others. The same message shown twice no longer stacks. `show`, `success` and `danger` take an optional `{ action: { label, onClick } }`, such as Undo, and a toast with one stays twice as long. Tests that found toasts by `role="status"` should look for their text.

## Unreleased: phase 11, holding up under load

### For operators

- **Database change.** Migration 0059 adds the machine a worker runs on.
- **A machine that runs scripts is held to its run slots.** The scripts running there, across all its workers and tenants, never go past `RUN_SLOTS`, which by default comes from its memory. While others wait, a tenant takes no more than its share. Below `RUN_MEMORY_FLOOR_MB` of free memory no worker takes more work, and when memory still runs low the largest script is stopped. The worker host takes `--run-slots` and `--memory-floor`, and by default starts at most twice its run slots in workers, down from 50. `MANAGED_WORKERS_MAX` caps managed workers in `process` mode. See "Sizing" in the self-hosting guide.
- **Scripts run at a lower CPU priority** than the control plane and the workers.
- **`deploy/fly/fly.toml` asks for 1 GB and 512 MB of swap,** up from 512 MB and none.
- **New metrics:** `platform_machine_running`, `platform_memory_available_bytes`, and `platform_db_pool{pool,state}`.
- **Each tenant has a share of the table connections.** On the platform database a tenant's table requests past `DATA_TENANT_CONNECTIONS` (a third of the pool by default) wait their turn, and the others' go on.
- **Every data request has a time limit,** `DATA_STATEMENT_TIMEOUT_MS`, 15 seconds by default.
- **Pool sizes can be set:** `DATABASE_POOL_SIZE` and `DATA_POOL_SIZE`, each 10 by default as before.
- **A database that takes no writes no longer takes the instance down.** One whose disk is full keeps serving reads, and `/readyz` stays 200 with `readOnly: true`. Changes and sign-ins are answered 503 `read_only`, and the queue and background work stop. They start again on their own once writes come back. The instance also starts this way: migrations are checked by reading alone when none are pending. Pooled connections are renewed each minute.
- **A busy database is a 503 with `Retry-After`,** no longer a 500.
- **Database change.** Migration 0060 adds the instance's own switches.
- **An emergency stop for triggers.** **Instance → Triggers**, or `PUT /api/v1/instance/triggers`, pauses every schedule, source, webhook, form and event in every tenant at once. `TRIGGERS_PAUSED=true` does the same from the environment.
- **A workspace with a long queue gets no more from its schedules:** past `SCHEDULE_BACKLOG_LIMIT` queued runs (200), a schedule passes over its time and says why.
- **Database change.** Migration 0061 lets a clone wait its turn.
- **One clone copies rows at a time across the instance,** in pages of 5,000 with a pause between, so a large copy no longer slows every tenant's tables. Others wait as `queued`. A clone is still one transaction, never half-copied. A clone still waiting when its instance restarts fails, as a running one does, and can be started again.
- **Waiting workers are woken when work arrives** rather than every half second. A foreach went from about 150 to 530 items a minute on a development machine. A database that takes no writes, such as one whose disk is full, is a 503 `read_only`.

### For tenant developers

- **`memoryMb` now covers all of a script's memory,** Buffers and native memory included, plus 64 MB for Node itself. It used to cover only the JavaScript heap. A script that held large files, images or downloads in Buffers past its `memoryMb` now fails with "The script ran out of memory": raise its `memoryMb`.
- A run stopped because its machine ran low on memory fails with "The script was stopped: the machine ran low on memory." Its retries apply.
- **A table request that runs past 15 seconds is stopped** and answered 422 `too_slow`. Narrow its filter, or add an index on the columns it filters and sorts by. It used to run as long as it took, and hold a connection all the while.
- **A flow's schedule passes over a time while its last run from that trigger is still going.** It used to start another beside it, so a flow that took longer than its interval piled up. Say `overlap: "allow"` on the trigger (`trigger.schedule(cron, { overlap: "allow" })`) to keep the old behaviour. `defineSchedule` takes `overlap` and `tags` too, as the manifest already did.
- **A new dev workspace starts with its triggers paused,** so a schedule you try there does not run beside production's. Resume them in its settings, or create it with `triggersPaused: false`. Existing workspaces are unchanged.
- **Runs can be cancelled in bulk:** **Cancel queued runs** on a workspace's Runs, `POST …/runs/cancel` and `POST …/flow-runs/cancel`, and `platform runs cancel`.
- **Scripts and `@vynxlabs/app` try a busy request again by themselves,** twice, after the wait the platform asks for. Your own code that calls the API should do the same on a 503 with `Retry-After`.

## Unreleased: phase 10, platform expansion

### For operators

- **Database changes.** Migration 0052 adds who started a run to the run events the database announces; the control plane uses it to choose who receives an event, and never passes it on. Migration 0053 adds the built-in role `agent_runner`.
- **The master key can be rotated.** `MASTER_KEY_SECONDARY` is a second key the instance opens with and never seals with; while it is set, what it sealed is sealed again with `MASTER_KEY`, at start, every ten minutes, and with `node dist/main.js rekey` in the image. `GET /api/v1/instance/master-key` says when the second key can be removed. See "Rotating the master key" in the self-hosting guide, which also gives the order for several replicas.
- **The data role's password is made from a secret kept in the database,** no longer from the master key itself. Migration 0055 adds the table; the first start after upgrading writes the secret from the master key you have, so the password does not change. A rotation never changes it.
- **Database change.** Migration 0054 adds the concurrency key a run was given.
- **Database change.** Migration 0058 adds approval links.
- **Approvers are mailed,** when the instance sends mail. `MAIL_CAPTURE_DIR` keeps mail as files instead, for development and tests. See "Approval mail" in the self-hosting guide.
- **Database change.** Migration 0057 adds promotion requests.
- **Database change.** Migration 0056 adds OAuth tokens to connection bindings, sealed with the tenant's key, and the authorizations in progress.
- **OAuth connections call the provider's token address from the control plane,** through the egress guard, and providers send members back to `<PUBLIC_URL>/api/v1/oauth/connections/callback`. See "OAuth connections" in the self-hosting guide. Decision 0001 names the token endpoints among the control plane's exceptions.
- **End users can follow their own runs live.** The run event stream (`GET /api/v1/tenants/<id>/stream`) now accepts someone who may read no runs in the tenant, such as an end user of an app, and sends them the events of the runs and flow runs they started, at most two streams each. A proxy must not buffer that path on the apps' address either.

### For tenant developers

- **A script can limit its runs per value of its input,** such as one at a time per customer: `concurrency: { key: "input.customerId", limit: 1 }` in the SDK or the manifest, beside the plain number, which is unchanged. Runs for other values go ahead. A run whose input has no value there shares one lane with the others that have none. A key naming a field the input schema does not list is refused at deploy. The run page shows a run's key, and a queued run held back by it says so. An addition to schema version 1 that needs this core.
- **Run output is shown by its shape.** A list of records is a table, `{ markdown }` is formatted text, and an address is a link, or an image once asked for, on the run page, beside a run in the list, and on a flow's steps. The JSON is one click away. Markdown is never read as HTML.
- **`@vynxlabs/app` follows runs live.** `useRun(id)` and `useFlowRun(id)` keep a run or flow run up to date from the platform's stream, and look every two seconds where there is none. `runScript` and `runFlow` learn that a run ended as it happens. `scriptRun(id)` reads a run once.
- **A script or flow can be offered to an AI agent.** **Offer to an agent…** on a script, and on a flow with a manual trigger, binds a service account to the new Agent runner role at that script or flow alone. An agent connecting with the account's key is offered it as a tool, and sees nothing else of the workspace: a binding to single scripts or flows now reaches a workspace's MCP server, for those tools only.
- **Connections are set up in one place.** **New connection** on a workspace's Connections opens one sheet: what it is, its settings drawn from its connector's schema (nested settings included), its secret, then a Test from one of the workspace's workers. A connection nothing declares yet is declared in a draft. **Set up** and **Change** on a row open the same sheet.
- **A Test is kept as the connection's health.** The list shows "Reached" with how long it took, or "Failed" with the status, until the next Test or until the settings change. Tests run only when someone asks.
- **OAuth 2.0 connections.** `connector: "oauth2"` is built in: settings name the API, the provider's authorization and token addresses, the client ID and the scopes; the secret is the client's. A member presses **Connect** and agrees at the provider. Google and Microsoft are filled in for you. Scripts use it as an http client, `ctx.connection("google")`, with the access token sent as a bearer token and refreshed unattended. A provider that refuses a refresh marks the connection **Needs reconnecting**, and runs fail with that message until a member reconnects it. A connection group cannot be an OAuth one yet.
- **A draft flow is tested from its editor.** **Test** opens a panel under the graph: input for its manual trigger, then the run's steps as they go. Each step's state and how long it took show on the editor's own graph, and the paths the run took are drawn strong. Choosing a step shows its **Last test** beside its settings, with its output drawn by its shape. Nothing is deployed, and you stay in the editor.
- **An expression shows what it gives.** Under each expression field of a flow, a moment after you stop typing, is its value against the last test run, worked out as the engine would, with the engine's own error when it fails. A foreach's input is shown for its first item, and a branch case that gives something other than true or false says so. The API is `GET …/expressions/value`, with `flow_run:read`.
- **Undo and redo in the flow editor,** with ⌘Z and ⇧⌘Z (Ctrl+Z and Ctrl+Y), or the header's buttons: adding, removing, connecting, moving and changing steps, a hundred changes back. Typing in a field stays the field's own undo. Autosave keeps what was undone.
- **`platform pull`** writes the workspace's console resources, drafts included, as the `platform/` files a build reads, and keeps a file you changed since the last pull unless you say `--force`. A deploy of the repository clears the drafts the pull took (`settleDrafts` on a deployment), and any deploy clears drafts it made true, so the console's Changes screen is empty after pull, edit, deploy. `GET …/resource-files` is the route under it.
- **`platform run <script|flow> --remote`** tries a local build on the platform, in a dev workspace, and follows it. The build is uploaded as a preview (`POST …/bundles?preview=true`), which is never deployed and is removed after a week, and a test run starts from it (`bundleId` on `POST …/test-runs`).
- **`platform logs <run> [-f]`** prints a run's logs, or a flow run's steps with each step's logs, and with `-f` follows it to its end over the instance's event stream, or by looking every two seconds without it. It exits 0 when the run succeeded, 1 when it failed and 3 when it was canceled.
- **Fixed: a test run in a dev workspace with nothing deployed yet waited for ever.** Workers took runs only from workspaces with a deployed bundle.
- **A promotion can be asked for.** One who may not promote sees **Request promotion** in place of the Promote button, with a note. Those who may promote to that workspace see it under "Needs attention" on the tenant's overview, review what it would change, and promote or decline it there; declining says why, to the one who asked. A request is for the version the dev workspace ran when asked, and promoting it promotes that one. The API is `…/promotion-requests`, and the promotion preview says `canPromote`.
- **Drift: how dev differs from production, now.** The Release screen's promote step lists each resource as changed in dev, only in dev, only in production or in sync, with what differs in words and line by line (`GET …/drift`). One made in production's console that a promotion leaves alone says so.
- **Why someone can do what they can.** A member has a page of their own, and a service account's page an Access section: every permission they hold in the tenant, where, and the binding or operator access that gives it, through which group, each linking to its binding on the access list, which shows it marked. A box answers whether they hold one permission, and where (`GET /tenants/:t/access/:type/:id`). A suspended member's bindings are shown as not counting.
- **Fixed: a question asked from a side sheet opened behind it.** Dialogs now open above side sheets, and menus, pickers and messages above both.
- **Approve from the mail.** When a flow waits for an approval, each member who may decide it is mailed a link of their own. It opens a page with what is asked and Approve and Reject, with no sign-in; the decision is theirs, with their comment, in the audit log and the console's Approvals, which now shows each decision's comment. A link works once, for 48 hours or until the step's timeout, and stops working when anyone decides. `GET` and `POST /api/v1/approval-links/:token`.
- **A tool can be tried from the console.** On a service account's Agent access, **Try** calls a tool as the account would, with a form drawn from its input, and shows what the agent would be told (`POST /tenants/:t/service-accounts/:id/tool-calls`, with `service_account:write`). The call is real, made as the account, and the audit log names the member who asked.

## Unreleased: phase 9, maturity

### For operators

- **History is no longer kept forever.** A retention pass runs every ten minutes, on one replica at a time. On the first pass after upgrading it removes runs (with their logs, steps and stored inputs and outputs) and events older than 30 days, refused webhook and SCIM requests older than 7 days, and audit entries older than 400 days. **To keep more, set `RETENTION_RUNS_DAYS`, `RETENTION_EVENTS_DAYS`, `RETENTION_REFUSALS_DAYS` or `RETENTION_AUDIT_DAYS` before upgrading.** A tenant can set its own periods, from 1 day (90 for audit) to 3650, under Retention. See "Retention" in the self-hosting guide.
- **The audit log is kept a month to a partition.** Migration 0047 moves the existing entries, in one transaction, at start. A month past every tenant's period is exported to the object store under `audit/<yyyy-mm>/` and then dropped. Entries stay append-only one by one.
- **Database changes.** Migrations 0046 (rate-limit counters) and 0047 (retention and the audit partitions) run on start.
- **Each script attempt runs in a process of its own,** ended at its time limit or when canceled, whatever it is doing, and limited to the script's `memoryMb` (512 MB by default). It never holds the worker's credential.
- **Managed workers run as a user of their own,** `vxrun` (uid 10001), where the container may switch users; Docker's defaults allow it. Where it may not, a tenant whose code is written outside the operators gets no managed worker. Set `MANAGED_WORKER_USER=same` on a development machine. See "Workers the instance starts" in the self-hosting guide.
- **Standalone workers can read their credential from standard input,** with `--token-stdin`, which keeps it out of reach of the scripts they run.
- **Rate limits are shared across replicas,** counted in the database, and each tenant has at most one managed worker however many replicas run.
- **Runs update live.** The console keeps one stream of run events open per tab (`GET /api/v1/tenants/<id>/stream`, server-sent events), and each replica one more database connection to listen for them. A proxy must not buffer that path; see the self-hosting guide. Migration 0048 adds the triggers that announce changes.
- **Runs, flow runs and steps have a `state`** beside their `status`: `queued`, `running`, `waiting_approval`, `waiting_time`, `succeeded`, `failed`, `canceled` or `skipped`. A flow waiting for a person is no longer shown as running. `status` is unchanged.
- **A run has a page of its own,** at `/t/<tenant>/workspaces/<workspace>/runs/<id>`, for script runs and flow runs alike. The old `/flow-runs/<id>` addresses send the browser there. The runs list opens a run beside it with `?run=<id>`.
- **Runs are run again from their page.** A script run, with the same input or another, on the version it ran or the active one (`POST …/runs/<id>/rerun`). A flow run, from the start, or from its failed step (`POST …/flow-runs/<id>/retry`), which keeps what already succeeded, granted approvals included, and runs the rest; `GET …/flow-runs/<id>/retry-plan` says which steps are which.
- **Runs can be searched and tagged.** `/activity` takes `q` (a path's start, a run ID, a tag, or words of the error) and `tag`, and pages with `cursor`. A script tags its run with `ctx.run.tag(...)`; a webhook, event or schedule trigger with `tags`, CEL expressions over what it was given. Migration 0049 adds the columns, and `pg_trgm` where the database allows it.
- **Moving between workspaces is no longer audited.** It is remembered, and the console opens where the member last was.
- **The control plane no longer runs a tenant's code, and reaches a tenant's chosen addresses only behind a guard** (decision 0001). Two changes need you before upgrading:
  - **Apps written as code need `APPS_URL`.** Without it they are no longer served at `PUBLIC_URL`; their page says why, and the Apps page says so too. Set `APPS_URL` to a second hostname, or set `APPS_ON_CONSOLE_ADDRESS=true` to keep serving them at the console's address knowingly. Apps made in the App Builder are served as before.
  - **Managed workers move to a worker host.** `deploy/compose` now runs a `worker-host` service on a network of its own, and needs `WORKER_HOST_TOKEN` in `.env` (`openssl rand -hex 32`). `MANAGED_WORKERS` takes `host`, `process` or `false`; `true` means `process`. In `process` mode, workers beside the control plane serve only tenants whose code only the operators write.
- **The instance refuses internal addresses a tenant chose:** an identity provider, a Git remote, a data source or a registered hostname at a loopback, private or link-local address answers 400 `egress_refused`. List the ones it may reach in `EGRESS_ALLOW` (networks and host names) before upgrading, if you use any.
- **Tasks on the worker protocol.** A worker that says it takes them is given `describe`, `deliver` and `test-connection` tasks before runs; one that says nothing gets runs only. Failure alerts through a connection are now posted by a worker, so `alert.notified` is set a moment after the run fails. Migration 0050 adds the tasks table; finished tasks are kept 7 days. See "Tasks" in `docs/contracts/worker-protocol.md`.
- **A connection can be tested** from its row on the Connections page (`POST …/connection-tests`), by one of the workspace's workers.
- **A console script's schema is read from its code.** Saving a script that exports `input` or `output`, made with `z`, has a worker read them as JSON Schema onto the draft. The schema is then shown, not edited by hand.

- **More metrics.** `/api/v1/metrics` adds the queue by workspace and pool, flow runs and tasks by state, and, counted by each replica, histograms of run duration and queue wait, runs and flow runs finished, refused webhooks and alerts. Workspaces are labeled by slug; `METRICS_WORKSPACE_LABELS=false` leaves them out. Existing series are unchanged. See "Metrics" in the self-hosting guide.
- **Database change.** Migration 0051 adds an index for finding resources by name and the table of what each member opened last.

### For tenant developers

- **Input is asked for as fields everywhere a schema is known:** running a script, starting a flow, the flow editor's Run by hand (it no longer sends `{}`), running again with other input, a schedule's input, and an action's. Nested objects, lists, choices, dates and unions are drawn as fields; a part the form cannot draw is asked for as JSON on its own, and the whole form can be switched to JSON and back.
- **A new console script exports its input with zod.** The starter now declares `export const input = z.object(...)`, and Try it draws its form from it.
- **A schedule can start a flow**, from its manual trigger: `flow:` in place of `script:` in the `schedule` kind. A flow with no manual trigger is refused at deploy. **`overlap: skip`** passes over a time while the run it started last is still going; the Triggers page says when it last skipped. Both are additions to schema version 1, and need this core.
- **Triggers are made from the Triggers page.** **New trigger** opens a schedule form with the next five times as the scheduler works them out, a time zone list, and its input drawn from what it starts; webhooks, forms and events open their editors. **Fire now** starts one run of a schedule, marked `manual: true`, without moving its next time (`POST …/schedule-firings`). `GET …/schedule-preview?cron=&timezone=` gives the next times.
- **Interfaces have actions.** An `action` widget is a button, and a table can have up to five row actions. Each starts a script, or a flow from its manual trigger, as whoever presses it, with input mapped from the page (`row.<column>`, `selection.<widget>.<column>`, `filters.<filter>.value`) or constants; what is required and not mapped is asked for, and a confirmation can show the row's values. An action is hidden from anyone who may not start its target, and the builder names the audiences who would not see it. Interfaces without actions are unchanged.
- **Failure alerts are set and read in the console**, under Configure → Alerts: the workspace's default handler script and connection, a test alert, the scripts that set their own, and the alerts sent. **A script or flow that keeps failing alerts once per ten minutes**: the failures in between are counted on that alert (`repeats`), and the next alert says how many there were. A run whose alert was counted says so on its page.
- **The palette (⌘K) finds things, not only screens:** scripts, flows, apps, tables, triggers, connections and events by name, runs by ID or tag (`>`), people (`@`), and actions (`/`): run a script, start a flow, pause or resume a trigger, switch workspace. ⌘↵ runs, starts or re-runs what is chosen. What you opened last comes first. `?` lists the shortcuts. `GET /tenants/:t/search` is the same search.
- **The Workers page shows the queue:** what waits in each workspace and pool and for how long, and what each worker is running, with workers too old to take tasks marked.
- **Resources apply flows before schedules**, so that a schedule can name a flow in the same bundle.

## 0.5.0, not yet released

Authoring in the console (phase 7).

### For operators

- **Database change.** Migrations 0019 to 0032 run on start.
- **The console is sent compressed.** The image carries Brotli and gzip copies of the console's files and sends them itself. A proxy in front no longer needs to compress them.
- **Old try-out bundles are removed.** A bundle made only to try a draft out is removed a week later, with the test runs that ran on it.
- **A pull from a repository has a size limit:** 2000 files and 8 MB in the repository's folder.
- **Provisioning over SCIM.** An identity provider can push people and groups to `/api/v1/scim/v2/<provider>` with a token made under the provider's Provisioning tab. The provider must be able to reach the instance. It was tested against the request shapes Entra ID and Okta send, not against a live tenant of either. See "Provisioning (SCIM)" in the self-hosting guide.
- **Members can be suspended in a tenant, and accounts disabled.** A suspended member holds nothing in that tenant until resumed. A disabled account can sign in nowhere, and its API keys are refused. A provider does both by push; an admin and an operator can by hand.
- **Removing a member from a tenant, or an end user,** now also removes their ties to the tenant's identity providers.
- **Tenants can send mail through their own mail server,** with an `smtp` connection. Workers make the outbound connection to it. The instance's `SMTP_URL` stays for the platform's own invitations and is not lent to tenants.
- **Forms are served under a tenant's portal,** at `/portal/<tenant>/forms/<token>`, to anyone given the address unless the form asks for a sign-in. They are held to the portal's rate limit for forms.
- **A webhook can be held open for up to 25 seconds** while a flow answers it. A proxy in front of the instance must allow a request that long. The answer is the tenant's own, and is sent with a sandboxing content security policy.
- **Workers run connectors and trigger sources of a tenant's own.** They are code from the tenant's bundle, like scripts, and need `code:write` to be written in the console.
- **Apps can be made in the console,** with no code, over a workspace's tables. The image carries the app that draws them, under `SCREENS_DIR`. An instance run from source needs `pnpm build`, which builds it.
- **Three new built-in roles' worth of access:** `app_maintainer` builds and deploys apps made in the console and no code; `portal_reader` opens apps and reads rows; `developer`, `workspace_admin` and `app_maintainer` may keep dashboards.
- **Sharing an app with `viewer` shows every row.** That role reads everything, a table's every row included. Share with `portal_reader` or `portal_user`, which the Share button does.
- **Single sign-on.** A tenant can connect an identity provider over OIDC or SAML, for its members or its end users, and operators can connect one for themselves under Instance. The control plane makes outbound requests to the provider. Nothing new has to run. See "Single sign-on" in the self-hosting guide.
- **The console's sign-in asks for the email first,** then for a password or the organization's sign-in.
- **A tenant can require single sign-on.** Passwords are then refused for the people a provider covers. Members bound at the instance keep theirs: keep one such account.
- **An imported tenant's identity providers arrive paused,** with their domains to be proved again.
- **End users have groups and attributes,** and a table's rows can be ruled by them. New permissions: `end_user_group` and `sso`, both held by `tenant_admin`.
- **Code can be written in the console.** Whoever holds `code:write` in a dev workspace can write a script there and deploy it, and workers run it as it is. `tenant_admin` and `developer` hold it. Set `console_code` to false on a tenant to turn it off there.
- **The control plane compiles TypeScript.** It never runs what it compiles. The image now carries esbuild.
- **A tenant can connect a git repository** over HTTPS with an access token. The control plane makes outbound requests to it.
- **Exporting a tenant** is now the permission `export:write`. Roles that held `tenant:*` are given it.
- The console is a React application. Nothing changes for an operator.

### For tenant developers

- **Apps are built with React.** Replace `preact` with `react` and `react-dom`, `@preact/preset-vite` with `@vitejs/plugin-react`, `preact/hooks` imports with `react`, and `class=` with `className=`. The kit's text, number and date fields report through `onChange`.
- **A `platform/` folder in the repository** holds resources managed in the console, one `<path>.<kind>.yaml` each, with source beside it as `<path>.<kind>.ts`. `platform build` includes them. A path defined in the code and in a file is an error.
- Code written in the console may import `@vynxlabs/sdk` and `node:` modules only.
- A bundle from an older CLI still deploys, and keeps the workspace's console-managed resources.
- `defineWebhook`, and `trigger.webhook()` in a flow, take `input: "request"` to be given headers, query, method and the raw body, and `verify` to check an HMAC signature against a workspace secret. A webhook's address also takes forms and text.
- A sub-flow step may choose its flow when it runs: `flowFrom` with `allow`.
- `@vynxlabs/app` gains `startFlow`, `flowRun` and `runFlow`. `flow_run:write` can be bound at one flow.
- **Totals.** `table().aggregate({ group, measures, filter })` in apps and `ctx.table().aggregate(...)` in scripts give counts, sums, averages, the least and the most, over rows or groups of them, under the table's row policy. `GET …/aggregate/{table}` over HTTP.
- **Settings can be made in the console.** Connections, connection groups, variables, events, schedules and triggers are made and changed under Resources in a dev workspace, and deployed like any draft.
- **A repository that uses a core node builds as bundle format 3.** Deploying it keeps what was made in the console, as a bundle of an older format does.
- **Build with the 0.5.0 SDK** to deploy to a 0.5.0 instance with new features. A bundle built with an earlier SDK, back to 0.2.0, keeps deploying.
- **Connectors.** `defineConnector({ path, configSchema, create })` says how a kind of connection reaches an outside system, and a connection names it with `connector`. `smtp` is built in beside `http`: a script is given `send({ to, subject, text })`.
- **Trigger sources.** `defineTriggerSource({ mode: "webhook" | "poll", run })` decides what a webhook's request or a schedule's tick starts. `defineWebhook`, `defineSchedule` and a flow's triggers take `source`.
- **Nodes.** `defineScript({ node: { label, category, takes } })` puts a script in the flow editor's palette, with a form made from its input schema. A step can hand it a connection, a table or an event with `with`, and give an expression per field with `inputs`.
- **Core nodes.** `core/http-request`, `core/send-email`, `core/table-read`, `core/table-write` and `core/publish-event` can be named in any flow. The build adds them. Paths under `core/` are the platform's.
- **A flow can answer its webhook.** `trigger.webhook({ respond: "flow" })` and `step.respond({ status, headers, body })`.
- **Forms.** `trigger.form({ title, fields })` in a flow, or `defineForm` for a script, makes a page the platform serves. What is sent is the input.
- `defineInterface` declares pages of widgets over tables, and `defineApp({ interface })` serves one as an app with no code. Most are made in the console instead.
- The widget interface grew: a widget can be handed the chosen row, more rows to ask for, and ways to edit and delete. `card` and `cards` are new, and `chart` takes `mark`, `x` and `y` in place of a spec. An app's own widgets keep working.
- `defineTable` takes `policy: { rules: [...] }`: a rule allows `read`, `write` or `all` when a column holds the person's ID, names a group they are in, or equals one of their attributes. `{ owner }` works as before.
- `defineBinding` can name a group of end users: `{ type: "end_user_group", name }`.
- An app that draws its own sign-in screen can list the tenant's identity providers at `GET /tenants/{id}/end-user-auth/providers` and send the browser to each one's path under the tenant's sign-in pages.
- `defineConnectionGroup` declares a set of connections of one kind. Members are added per workspace in the console with no deploy, and a script that lists the group in `connectionGroups` picks one when it runs: `await ctx.connections("shops").get(input.shop)`.

### Changed

- Bundle format 3: a manifest's `ownership` may be `ui`. A script's body may carry `source` and `node`.
- `GET /permissions` lists every permission. The audit routes take `area`, `actorId`, `target`, `from` and `to`, and entries carry `actorLabel`.
- A flow run's steps carry `pickedUpAt`.
- The worker protocol gains two routes for connection groups. A tenant's own worker must be upgraded before it runs a script that uses one.
- `POST /tenants/:t/workspaces/:w/mcp` is a Model Context Protocol server over the API: the scripts and flows a caller may start, as tools.

## 0.4.0, not yet released

Apps (phase 6): interfaces built from a tenant's repository and served by the instance, end users, the addresses apps are served at, and branding.

### For operators

- **Database change.** Migration 0018 runs on start. Upgrading from any earlier version is supported and tested.
- **Where apps are served.** By path at `PUBLIC_URL`, with nothing to set. Set `APPS_URL` to a second hostname to serve them there and keep them away from the console's address: do this on an instance with more than one tenant. A tenant can register hostnames of its own, each for one app. Your proxy holds the certificates. See the self-hosting guide.
- **Mail is optional.** `SMTP_URL` and `MAIL_FROM` let the instance send end users' invitations and password resets. Without them nothing is sent and staff pass the links on.
- **Workers.** A 0.3.0 worker keeps working. It does not tell scripts who started a run, so upgrade tenants' own workers before they deploy a script that uses `ctx.run.startedBy`.
- The proxy in front must pass the `Host` header through and set `X-Forwarded-Proto`.

### For tenant developers

- `defineApp` declares an app from a directory with an `index.html`. `platform build` compiles it with the repository's own Vite: add `vite` and `@preact/preset-vite` to `devDependencies`. `platform dev` serves it with reload against a workspace.
- `@vynxlabs/app` is the browser client: `table`, `runScript`, `useQuery`, `useSession`. `@vynxlabs/ui` is the component kit, with forms from a JSON Schema and charts from a Vega-Lite spec.
- `defineBinding` and `defineRole` say who may open an app and read a table. Principals now include `{ type: "end_users" }`, every signed-in end user of the tenant, and `{ type: "end_user", email }`. The built-in `portal_user` role opens apps and reads and writes rows under each table's policy.
- `defineTheme` sets a workspace's colors where they differ from the tenant's.
- `ctx.run.startedBy` says who started a run. `ctx.table(t).as(ctx.run.startedBy.id)` reads and writes as that person.
- A script can be started, and its run read, by someone who holds `run:write` at that script alone.
- **Rebuild to deploy apps.** A bundle with an app is format 2 and needs the 0.4.0 SDK and CLI. A repository without apps still builds as format 1, and bundles built with 0.2.0 and 0.3.0 keep deploying.

### Changed

- The claim answer of the worker protocol gained `startedBy`. A data request's `as` must now be a member or an end user of the tenant.
- A binding's `principalType` may be `end_user` or `end_users`.
- A tenant export also carries end users, the files of apps, and branding. Hostnames and sign-ins are not carried.
- `POST …/runs` and `GET …/runs/{id}` check the permission at the script as well as at the workspace.
- A request that arrives with a session cookie and changes something is refused when its `Origin` is another site.

## 0.3.0, not yet released

Environments and portability (phase 5), on top of data (phase 4) and events and flows (phase 3).

### For operators

- **Database change.** Migrations 0010 to 0017 run on start. Upgrading from any earlier version is supported and tested.
- **A new database role.** The platform now creates one sign-in per database for requests for tenants' rows. The Postgres user must be allowed to create roles. Custom tables made by an earlier version are handed over to it on start.
- **Dedicated databases.** A tenant's custom tables can live in a database registered under Instance, Database locations.
- **Tenant export and import**, and deleting a tenant.
- **Bundles keep working across the upgrade.** A bundle built with the 0.2.0 SDK still deploys, promotes and rolls back.
- A standalone worker can be run from `deploy/worker`.
- **A stop under load is fixed.** An export, a deploy or a worker asking for work could hold a database connection while waiting for another. With enough of them at once, every connection was held and the instance stopped answering. Each now uses the connection it has. A request that finds every connection busy fails after five seconds instead of waiting without limit. The queue keeps two connections of its own, so an instance opens up to two more than before.

### For tenant developers

- Tables, external data sources and files: `defineTable`, `defineDataSource`, `ctx.table`, `ctx.source`, `ctx.files`.
- Events and flows: `defineEvent`, `defineFlow`.
- `platform promote` activates a dev workspace's bundle in the workspace it is linked to. `--preview` shows what would change.
- A script can name the worker pool it runs on: `worker: "plant"`.
- A deploy lists what it changed, including what it did to the data. A deploy or a rollback never drops data.

### Changed

- The deploy summary gained `data` and `changes`.
- A workspace has `triggersPaused`. A tenant has `dataLocation` and `managedWorkers`.
- A run has `pool` and `waitingFor`.

## 0.2.0

Execution (phase 2): the SDK, bundles, deploys, workers, the queue, schedules, webhooks and the run log.

## 0.1.0

The kernel (phase 1): tenants, workspaces, members, roles, secrets, the audit log and the console.
