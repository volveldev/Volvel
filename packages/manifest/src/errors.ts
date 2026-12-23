/**
 * Every error code the API answers with, in one place. A code is stable: it
 * keeps its meaning for as long as it is here, and one that is retired is
 * never given another. The control plane can throw only a code that is listed,
 * and the documentation's page of errors, with the help behind an error in the
 * console, is drawn from this list.
 *
 * `title` says what happened in a few words. `help` says what to do about it,
 * in a sentence or two, as Markdown.
 */

export interface ErrorCodeEntry {
  /** The HTTP status it is sent with. A code sent with more than one lists the usual one. */
  status: number;
  title: string;
  help: string;
}

const code = (status: number, title: string, help: string): ErrorCodeEntry => ({
  status,
  title,
  help,
});

export const ERROR_CODES = {
  // What any request can meet.
  bad_request: code(
    400,
    "The request could not be understood",
    "The response says what was wrong with it. Nothing was changed.",
  ),
  validation_failed: code(
    400,
    "Something sent does not fit",
    "The response lists each value that is wrong and why, under `errors`. Fix them and send it again.",
  ),
  unauthenticated: code(
    401,
    "Not signed in",
    "Sign in, or send an API key. A key that was deleted, or a session that ran out, answers the same way.",
  ),
  forbidden: code(
    403,
    "Not allowed",
    "The response names the permission this needs. Someone who manages access gives it by binding a role that holds it.",
  ),
  cross_site: code(
    403,
    "The request came from another site",
    "A change is accepted only from the instance's own pages, or with an API key. Make the request from the console, or send a key.",
  ),
  sso_required: code(
    403,
    "This tenant signs in through its own provider",
    "Sign in through the tenant's single sign-on. A password or an API key made before it was required no longer works here.",
  ),
  not_found: code(
    404,
    "Not found",
    "It is not there, or it is and you may not see it: the two answer the same way on purpose. Check the path and the workspace.",
  ),
  method_not_allowed: code(
    405,
    "The address does not take that method",
    "Check the API's description for the methods the route takes.",
  ),
  conflict: code(
    409,
    "It no longer fits what is there",
    "Something changed since it was read, or it clashes with something that exists. The response says which. Read it again and retry.",
  ),
  payload_too_large: code(413, "Too large", "The response says the limit. Send less, or in parts."),
  unsupported_media_type: code(
    415,
    "The body is of a type the route does not take",
    "Send JSON with `content-type: application/json`, unless the route's description says otherwise.",
  ),
  rate_limited: code(
    429,
    "Too many requests",
    "Wait for the time `retry-after` gives, then try again.",
  ),
  too_many_streams: code(
    429,
    "Too many live connections",
    "One person may keep a few live connections open at once. Close a tab that is no longer needed.",
  ),
  internal_error: code(
    500,
    "Something went wrong on the instance",
    "It is not something you sent. The response carries a `requestId` an operator can find in the logs.",
  ),
  unavailable: code(503, "Not available for the moment", "Try again shortly."),
  busy: code(
    503,
    "The database is busy",
    "The request waited too long for a connection. It is safe to try again after the time `retry-after` gives.",
  ),
  read_only: code(
    503,
    "The database is taking no changes",
    "Its disk may be full, or it is in maintenance. Reading still works. An operator needs to look.",
  ),
  derived_table: code(
    409,
    "A model builds this table",
    "Its rows are written only by the model's runs, never by people, scripts or apps. To change them, change the model. The response names it.",
  ),
  not_built: code(
    409,
    "The model has never been built",
    "Who sees which of a model's rows is checked on the rows its runs have built. Run the model once, deploying it first if it is new, and check again.",
  ),
  data_location_unavailable: code(
    503,
    "The tenant's database cannot be reached",
    "The tenant's data is kept in a database of its own, and that database is not answering. An operator needs to look.",
  ),
  egress_refused: code(
    400,
    "That address may not be reached",
    "The control plane does not reach private networks for a tenant (an OAuth token address, an identity provider, a Git remote, a data source) unless the operator allows them in `EGRESS_ALLOW`.",
  ),

  // Deploying, promoting and drafts.
  production_workspace: code(
    409,
    "A production workspace changes only by deploy",
    "Make the change in a dev workspace and promote it, or deploy from the repository.",
  ),
  draft_changed: code(
    409,
    "Someone else saved this draft since you opened it",
    "Nothing was overwritten. Reload to see their change, then make yours again.",
  ),
  row_changed: code(
    409,
    "Someone else changed the same value of this row",
    "Nothing was saved. `errors` names the columns. Read the row, choose the value to keep, and send the change again with the value the row holds now as `from`.",
  ),
  nothing_to_deploy: code(409, "There are no drafts to deploy", "Save a change first."),
  path_taken: code(
    409,
    "Something else is already at that path",
    "A path belongs to one resource in a workspace, of whatever kind. Choose another path.",
  ),
  kind_changed: code(
    409,
    "A resource cannot become another kind",
    "Remove it and make the new one, or give the new one another path.",
  ),
  rename_suspected: code(
    409,
    "This deploy looks like a rename, written as a delete and a create",
    "It would delete something that holds history or data and make something of the same kind. Give the new one the old one's `key` to keep them, or deploy again confirming the deletion.",
  ),
  console_changed: code(
    409,
    "The console changed what this deploy would overwrite",
    "A resource owned as files was changed in the console since the repository last had it, or was made there, and this deploy would replace or remove it. The response lists each path. Run `volvel pull`, review, commit, and deploy again, or deploy with `--force` to overwrite it on purpose, which is audited.",
  ),
  moved_back: code(
    409,
    "This deploy moves back what the console moved with its folder",
    "The console moved a folder that holds resources this repository defines, and the repository still says their old paths. The response lists each one with the `path:` and `key:` to write, or the file to move. Change the repository, or deploy with `--allow-move <path>` for each one to move it back.",
  ),
  incompatible_bundle: code(
    409,
    "The bundle was built for another version",
    "Upgrade the instance, or rebuild the bundle with an SDK this instance runs.",
  ),
  assets_missing: code(
    409,
    "Some of the apps' files were not uploaded",
    "Upload them, then upload the bundle again. `volvel deploy` does both.",
  ),
  bindings_missing: code(
    409,
    "The workspace is missing something the bundle needs",
    "The response lists each connection, secret or variable. Set each one in the workspace, then deploy or promote again. A deploy to a dev workspace goes ahead with a warning instead.",
  ),
  bindings_invalid: code(
    409,
    "Something set in the workspace does not fit what the bundle expects",
    "A connection is of another connector than the bundle uses it as. Set it again, then deploy again.",
  ),
  connector_missing: code(
    409,
    "The connector is not there",
    "A connection names a connector the workspace does not have. Deploy the connector first.",
  ),
  breaking_changes: code(
    409,
    "Promoting this changes a name something outside calls",
    "The response lists each one. Read them, then promote again confirming them.",
  ),
  staged_elsewhere: code(
    409,
    "The upload is no longer held",
    "It was kept by another replica, or was removed. Upload it again.",
  ),
  console_code_off: code(
    403,
    "Writing code in the console is turned off for this tenant",
    "Code is deployed from the tenant's repository. A tenant's administrator can turn the console's editor on.",
  ),
  limit_reached: code(
    409,
    "There are as many as there may be",
    "The response says the limit. Delete one first.",
  ),
  delete_not_allowed: code(
    409,
    "This access change would remove what the repository does not have",
    "If it was made in the console, pull it into the repository first. To remove it, ask again saying so.",
  ),
  principal_in_use: code(
    409,
    "It is still given to someone",
    "Take the role or the group away from everyone who holds it first.",
  ),

  // A tenant's access.
  not_an_approver: code(
    403,
    "You may not answer this",
    "An approval is answered by one of the people the step names, and a change to access by someone other than whoever asked for it.",
  ),
  decide_in_console: code(
    403,
    "Decide this in the console",
    "An app that is written as code could press the button for whoever has it open, so an approval is decided where only the console runs. Open the approval in the console.",
  ),
  own_release: code(
    409,
    "A change to access is approved by someone else",
    "Whoever made the change cannot approve it. Ask a second person who may change the tenant's access.",
  ),
  approval_needs_two: code(
    409,
    "Approval needs two people",
    "Give a second member a role with `access:write`, so that one can answer the other.",
  ),
  release_stale: code(
    409,
    "The tenant's access changed after this access change was asked for",
    "It is no longer the change that was shown. Withdraw it and ask again.",
  ),
  link_expired: code(
    410,
    "The link no longer works",
    "It was used, it expired or it was canceled. Ask for a new one.",
  ),

  // Sign-in and domains.
  email_unproved: code(
    403,
    "The account's email address is not proved yet",
    "Open the link that was mailed to the address when the account was made. Signing in again sends a new one.",
  ),
  secret_needed: code(
    409,
    "The provider has no client secret",
    "Give the client secret before turning the provider on.",
  ),
  domain_needed: code(
    409,
    "No email domain is proved",
    "Prove at least one domain before turning the provider on. Members are signed in only by an email in a domain the provider has proved.",
  ),
  domain_taken: code(
    409,
    "The domain belongs to another tenant",
    "A hostname or an email domain belongs to one tenant of the instance.",
  ),
  domain_not_verified: code(
    409,
    "The domain is not proved yet",
    "Add the DNS record the console shows, then check again.",
  ),

  // Git.
  no_repository: code(
    409,
    "The tenant has no repository",
    "Set one under the tenant's Repository.",
  ),
  no_branch: code(409, "The workspace follows no branch", "Choose one under Workspace settings."),
  repository_unreachable: code(
    409,
    "The repository could not be reached",
    "Check its address and the credentials the tenant keeps for it.",
  ),
  git_busy: code(
    409,
    "Another push or pull of this workspace is going on",
    "Try again in a moment.",
  ),
  git_paused: code(
    409,
    "Sync is paused for this tenant",
    "It was imported from another instance. Check the repository's settings, then turn sync on.",
  ),

  // Runs, triggers and data.
  workspace_paused: code(
    503,
    "The workspace's triggers are paused",
    "The webhook started nothing. Try again once they are resumed.",
  ),
  trigger_paused: code(
    503,
    "The webhook is paused",
    "It started nothing. Try again once it is resumed. It is paused on its own, or with every trigger in the instance.",
  ),
  signature_invalid: code(
    401,
    "The webhook's signature does not match",
    "The sender and the trigger must share the same secret, and sign the body exactly as it is sent.",
  ),
  too_slow: code(
    422,
    "It took too long and was stopped",
    "The response says the limit. Ask for less: narrow the filter, or add an index to the column it searches.",
  ),
  connection_unusable: code(
    422,
    "The connection cannot be used as it is",
    "The response says what is missing or wrong in its settings.",
  ),
  source_unreachable: code(
    502,
    "The data source could not be reached",
    "The outside database did not answer. Check its address and that the instance may reach it.",
  ),
  source_refused: code(
    502,
    "The data source refused",
    "The outside database answered and said no. The response carries what it said: often the credentials, or a table that is not there.",
  ),
  source_slow: code(
    504,
    "The data source took too long",
    "The outside database did not answer in time. Try again, or ask it for less.",
  ),
  source_set_up_again: code(
    409,
    "The data source must be set up again",
    "It was set up here for one kind of database, and is now declared as another. Nothing is sent to it until it is: set it up again under **Data sources**.",
  ),
  source_read_only: code(
    409,
    "This data source is read-only",
    "Its rows can be listed, filtered and read, and copied by an extract model, but not added, changed or deleted. Nothing was written. The response says why: a kind of database this version only reads, or a source reached only through a worker.",
  ),
  source_unsupported: code(
    409,
    "This version does not read this kind of data source",
    "The data source names a kind of database this version of Volvel cannot read. The response names it. Nothing was read: its setup is kept, and is used once the instance is updated to a version that reads that kind.",
  ),
  source_reached_by_workers: code(
    409,
    "This data source is reached only through a worker",
    "Its binding says only workers of a pool reach it, so Volvel does not connect to it itself. The response names the pool. Its tables, Test, health, rows and scripts' reads of its rows go through a worker of that pool.",
  ),
  source_changed: code(
    409,
    "The data source's table changed since its tables were read",
    "A table or a column it names is gone or changed since a worker last read the source's tables. Read them again (**Read the tables again** on the source's page), then ask again.",
  ),
  no_worker: code(
    503,
    "No worker is online to do this",
    "It is done by a worker of the pool the response names, and none is online, or none answered in time. Start one, or see the tenant's **Workers**, then try again.",
  ),

  // Widgets of your own.
  widget_version_changed: code(
    409,
    "A deployed version of a widget has other files",
    "A version's files never change, because pages are placed with it. Raise the widget's version, then deploy.",
  ),
  widget_version_missing: code(
    409,
    "A page places a version of a widget that is not deployed",
    "Deploy the widget with that version, or place the page with a version that is deployed.",
  ),
  widget_in_use: code(
    409,
    "A page still places this widget",
    "The response names each page. Move each to another version or take the widget off it, then remove it.",
  ),

  // The assistant.
  assistant_key_refused: code(
    400,
    "The provider refused the assistant's key",
    "The response carries the provider's words. Nothing was saved. Check the key, or make a new one at the provider, and send it again.",
  ),
  assistant_provider_unreachable: code(
    502,
    "The assistant's provider could not be reached",
    "The key could not be checked, so it was not saved. Try again; if it goes on, an operator can check that the instance may reach the provider.",
  ),
  assistant_off: code(
    409,
    "The assistant is turned off",
    "The response says by whom: an operator for the whole instance or for this tenant, or a tenant admin under Governance › AI assistant. Nothing was sent to a provider.",
  ),
  assistant_not_set_up: code(
    409,
    "The assistant is not set up",
    "A tenant admin chooses a provider, a model and a key under Governance › AI assistant. Nothing was sent to a provider.",
  ),
  cap_reached: code(
    429,
    "The tenant used its assistant allowance for this month",
    "It starts again when the month turns, in UTC. A tenant admin can raise it under Governance › AI assistant.",
  ),
  conversation_busy: code(
    409,
    "The assistant is still answering in this conversation",
    "One reply at a time per conversation. Wait for it to end, or stop it, then send again.",
  ),
  no_reply: code(
    404,
    "No reply to read again in this conversation",
    "Nothing was written in it since the reply's events were kept. Read the conversation's messages instead.",
  ),
  action_closed: code(
    409,
    "That change is no longer waiting",
    "It was already done, declined or failed, or it waited too long and expired. The response says which. Ask the assistant again if you still want it.",
  ),
  not_in_order: code(
    409,
    "An earlier change of the same reply still waits",
    "The changes the assistant proposed in one reply are decided in the order it proposed them. Decide the earlier one first, with **Do it** or **Don't**; this one still waits.",
  ),
  auto_off: code(
    409,
    "Auto is turned off for this tenant",
    "A tenant admin turned Auto off under Governance › AI assistant, so every change the assistant wants waits on a card for you. Chats go on in Ask first.",
  ),
  draft_open: code(
    409,
    "The draft is open in an editor",
    "Someone has the draft open, or you have it open in another tab, so the assistant's change is not saved behind them. Open the draft and press **Apply** on the change: it lands in the editor as one step to undo. The change still waits.",
  ),

  // Moving a tenant.
  import_refused: code(
    400,
    "The export file cannot be imported",
    "The response says why: the wrong passphrase, a file from a newer version, or a tenant that is already here.",
  ),
  import_incomplete: code(
    500,
    "The import was undone",
    "What arrived did not match what the file said it held. Nothing of it was kept. Export again and import the new file.",
  ),
} as const satisfies Record<string, ErrorCodeEntry>;

export type ErrorCode = keyof typeof ERROR_CODES;

/** Whether a string is a code the API answers with. */
export const isErrorCode = (value: string): value is ErrorCode => Object.hasOwn(ERROR_CODES, value);
