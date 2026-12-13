---
title: The script editor
topic: build-scripts-editor
description: "Every control, state and permission of the script editor: its header, code, Test, Settings, Problems and Runs, and what makes it read only."
subjects: [scripts, editor]
moved_from:
  - build/script-editor
---

The script editor is where a script is written and tried. Saving makes a draft; nothing that runs changes until the draft is deployed. The same editor, with other settings and no Test tab, writes [connectors and trigger sources](extension-editor).

The editor is reached from **New script** on the [Scripts list](scripts), from a script's **Open editor** or **Open the code**, and from a run's **Edit with this input**. The address is `scripts/new` or `scripts/edit/{path}`. F1 (**Help for this page**) opens the help topic `build-scripts-editor`.

::screenshot{name=console/script-editor alt="The script editor: the path as the title with the Deployed pill, the ⋯ and Run draft buttons, the code at full height on the left, and on the right the Test tab with its input form, beside the Settings, Problems and Runs tabs."}

## The header

The title is the script's path, with its folder first, or "New script". Beside it is where the script stands.

| State | Meaning |
| --- | --- |
| **Deployed** | A version of the script is deployed. |
| **Draft · N changes** | The script has a draft. N counts the places in the code and the settings that differ from what is deployed. "Draft · no changes" when the draft is the same. |
| **Draft, never deployed** | The script has a draft and was never deployed. |
| **From the repository** | The repository holds the script. |
| **Removing** | A draft removes the script. |
| **Saving…**, **Unsaved changes**, **Saved 4m ago** | Whether what is on the screen is saved to the draft. |

| Button | What it does | Shown |
| --- | --- | --- |
| **⋯** | A menu: **Rename or move…** opens the script's **Key**, **Path** and **Title** (disabled with "Save the draft first." while changes are unsaved). **Offer to an agent…** opens the [offer dialog](../../../how-to/scripts/offer-a-script); for a script that is not deployed it says "Deploy it first. An agent runs what is deployed." **Delete draft** asks "Delete this draft?": the script goes back to how it was last deployed, and one never deployed is gone. **Delete…** asks "Delete this script?", names what uses it, and on **Delete** saves a draft that removes it. | An existing script the editor can change. **Delete draft** only when there is a draft, **Delete…** only when the script is deployed. |
| **Run draft** | Runs the draft on a worker, as the Test tab's **Run draft** does. :kbd[Ctrl+↵] or :kbd[⌘↵] does the same. | The editor can change the script. |
| **Save draft** | Saves the first draft. After that, the draft saves itself. | A new script. |
| **Deploy** | A menu: **This change only** deploys this script's draft alone; **Review all drafts** opens the release screen. A deploy shows "Deployed {path} as version N." with **Promote to {workspace}** when the workspace promotes to another. A deploy the other drafts forbid says "{path} cannot be deployed alone" and offers **Review all drafts**. | A script with a draft and nothing unsaved. |

A read-only editor shows **Offer to an agent…** as a button, for a script that is deployed.

A script drafted for removal opens read only with "This script is removed in your drafts. Nothing changes until that draft is deployed. The code shown is what is deployed now. Keep this script to take the removal back." **Keep this script** asks "Keep this script?" and throws the removal away. It is never saved from here, so an autosave cannot undo a removal.

## A new script

A new script has a **Path** field and **Start from**.

| Control | What it does |
| --- | --- |
| **Path** | The script's name in the workspace: lowercase letters, digits, hyphens and underscores, in folders, such as `orders/sync`. It can be renamed later and stays the same resource. A path already in use is refused on the field: "Something already exists at this path…". |
| **Start from** | **Greet someone**, **Total some numbers** and **A job on a schedule**. Each fills in code and input that run as they are, with nothing to bind. Once the code has been changed, the others are off: "The code has been changed, so starting again from another is off." |

A new script waits for the first **Save draft**, so that a path half typed never becomes a draft. Until then a copy is kept in this browser, and the next time the editor opens on a new script it offers it: "A new script that was not saved is kept in this browser." with **Restore it** and **Discard changes**.

## Settings

The **Settings** tab holds everything the script runs with, in six sections: **What it does**, **Input**, **What it can reach**, **How it runs**, **If it fails** and **In flows**. Each section reads as a sentence until its pencil opens it, and **Done** closes it. Changes go to the draft as you make them. The fields are listed in [Script settings](script-settings).

## The code

The code editor has the SDK's types. It also knows `node:` modules, `process` and `Buffer`. If the code editor cannot load, a plain text box takes its place.

A script written in the console has a default export that runs, `export default async function (given, ctx)`, and may export `input` and `output` as zod schemas. It may import `@volvel/sdk` and `node:` modules only, and is at most 256 K characters. See [Scripts in code](../../../../develop/reference/scripts/define-script) for what a script may do. Saving refuses a script with no default export ("needs a default export. That is what runs.") and one that imports anything else: "Code written in the console may import only @volvel/sdk and node: modules, not "x". Put shared code and packages in the repository."

Types are not checked when the script is built; the **Problems** tab shows what the editor's own check finds as you type.

### Input and output schemas

When the code exports `input`, the editor reads its schema from the code. The **Input** section of **Settings** says "From the code:" and the fields, and **Show schema** opens "Input schema, read from your code" read only, with "From the input export in the code. Change it there, and save." While a worker reads it, the editor says "Reading the schema from your code…", and after 20 seconds "Your schema will be read from the code once a worker is available." A failed read says "The schema could not be read from the code: …". Without an `input` export the schema is "Input schema, as JSON Schema", a text box that takes JSON. Removing the `input` export keeps the last schema for you to edit.

A script's `input` and `output` are checked when it runs: defaults, coercion and transforms apply, and a mismatch fails the run with "The script's input does not match its schema" or "The script's output does not match its schema", then the reasons.

## The panel beside the code

Beside the code (below it on a narrow window) is a panel with the tabs **Test**, **Settings**, **Problems** and **Runs**. The line between the code and the panel can be dragged. See [Test a script before you deploy it](../../../how-to/scripts/test-a-script) for how to use the **Test** tab.

| Part | What it does |
| --- | --- |
| **Input** | On the **Test** tab: a form drawn from the input schema, with **Fields** and **JSON** beside it. A line under it says where the fields come from. **Save as a test input** keeps the input under a name, in this browser, and **Test inputs (N)** puts a kept one back in the form. |
| **Run draft** | Starts a test run of the draft on a worker, without deploying anything. It saves first when something is not saved. :kbd[⌘↵] or :kbd[Ctrl+↵] does the same, with the input as the form holds it. |
| **With** | **its own drafts**: the test builds this script's draft and the drafts it names. **all drafts**: every draft of the workspace, so another draft that does not build stops the test, with its file and line in the result. |
| The result | The run's state, with when it ran, how long it took and its memory. **Returned** shows what the script returned, and **Log N** the lines it wrote. A failed run shows **Error** in place of **Returned**: **Why it failed**, the error, and **Go to line N** when the error points at a line of the script. Then the events it published, if any, and **Open the run**. Before the first test: "Run the draft to see what it returns, and its log, here." |
| **Problems** | What is wrong with the code. Each item is a line and column and the message; pressing it selects that place in the code. A refusal of the build carries the tag **Build**. The tab shows a count when there are problems, and "No problems found." when there are none. Only this script's own build errors are listed. Code that does not build opens this tab. |
| **Runs** | The latest runs of the script, tests and real ones: **Result**, **Version**, **Started by**, **When** and **Took**. A new script says "A script that is saved lists its runs here." |

The tab that was last open is kept for you. The **Test** tab does not run repository code, and a read-only editor says "This script is not run from here. Run it from its page, or edit it in the dev workspace."

A test run is a run of the script with trigger `manual` and no deploy. Its runs and the build behind it are deleted after seven days.

## Saving

- **Autosave.** A draft saves itself 3 seconds after the last change. It applies to drafts and deployed scripts, not to a new script (that waits for **Save draft**), and a save that failed is not tried again until something changes.
- :kbd[⌘S] saves from anywhere on the page, including text typed a moment ago. Text typed while a save is on its way is saved after it.
- A draft keeps its last 30 versions.
- If someone else saved the draft after you opened it, a notice says so, with **Copy what I wrote** and **Load their version**, which asks "Load their version?" first.
- Leaving with unsaved changes asks "Your changes to {path} are not saved. Leave anyway?"
- A failed save shows the refusal above the code: the build error with its file and line, or the field that is wrong.

## When the editor is read only

| Case | What you see |
| --- | --- |
| A production workspace | "This is a production workspace. Code is changed in {dev workspace} and reaches production by promotion.", with **Edit it in {dev workspace}**. |
| Repository code | The thin bar: "Read-only. The repository owns this script, and its code leans on the rest of the repository's; change it there, or make a new script here at the same path to replace it." The source is shown read only. Deployed, a new script at the same path takes the place with its history and what is bound to it. |
| A repository script with its source here | The thin bar, "Read-only. The repository owns this script; change it there, or take it over to change it here.", with **Take over…**. It is read only until taken over; see [Definitions in code](../../../../develop/explanation/cli/definitions-in-code). |
| A script that comes with Volvel (`core/…`) | "This step comes with Volvel, and is added to the workspace because a flow uses it. It can be read here and not changed." |
| A script drafted for removal | The notice above. |

Saving a draft of a deployed script the console manages is allowed. A repository script with its source here is changed once it is taken over: its next draft takes it over from the repository.

## Opened from a run

**Edit with this input**, or **Edit in {workspace}** from a production run, opens the editor with the run's input in the **Test** tab: "The input of the run in {workspace} is in the test pane. You are editing the draft here; {workspace} runs version N." with **See what would change**. A value the run masked is left empty: "(masked when shown, enter again: …)".

## Permissions

| Action | Needs |
| --- | --- |
| Save a draft, rename, remove, discard | `resource:write` and `code:write` |
| Run a test | `run:write` and `code:write` |
| Deploy a draft that holds code | `code:write`, and the permission a deploy needs |
| Offer to an agent | `binding:write` |

A tenant can turn writing and testing code in the console off. Saving and testing are then refused with `console_code_off`: "Writing code in the console is turned off for this tenant. Code is deployed from its repository. Someone who may change the tenant can turn it on under Repository." Code deployed from a repository is not affected.

## Related

- [Scripts](scripts)
- [Script settings](script-settings)
- [Test a script before you deploy it](../../../how-to/scripts/test-a-script)
- [Test scripts in code](../../../../develop/how-to/scripts/test-scripts-in-code)
