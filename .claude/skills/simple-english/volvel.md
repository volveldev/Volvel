# Simple English in Volvel

Volvel adopted this skill on 2026-12-11 for these texts:

- the documentation in `packages/docs/content`, as it is rewritten;
- the console's paragraphs, which are made shorter or removed;
- changesets in `.changeset/`, and so the CHANGELOG and the release notes.

Read this file before you write. Where it disagrees with `SKILL.md`, this file wins.

## The house rules that win

1. Use the product's words exactly as the screen shows them. Copy a label from `apps/console/src`. The terminology table in `packages/docs/records/style-guide.md` (section 2) decides a term. Rule 8 of the skill does not rename a product term. For example, "deploy" stays "deploy" and "workspace" stays "workspace".
2. Write a control's label in bold, as the style guide says: **Deploy this version**. Bold for a label is structure, not emphasis, so rule 11 allows it.
3. In a changeset, each entry starts with one bold sentence that says the change. One to three plain sentences follow it. Keep the headings `### For operators` and `### For tenant developers`. The format is in `.changeset/README.md`.
4. Do not promise. Do not write "cannot", "never", "always" or "only" unless the code enforces it. The skill's "must" is for what the reader must do, not for what the product does.
5. Do not describe anything that is not released or not built (style guide, section 6).
6. Do not add `pnpm docs:check` words. `packages/docs/words.mjs` lists the avoided words and the British spellings.
7. Leave code, identifiers, paths, commands, quoted errors and product names as they are (rule 2 of the skill).

## Console copy

The console's paragraphs follow "UI copy and empty states" in `references/use-cases.md`. Labels keep their names. Buttons follow "Buttons and actions" below. A paragraph says what the screen shows and what the person can do. Delete a paragraph that repeats the title or the labels. Before you remove a paragraph, make sure that the fact it holds is in a label, a tooltip or the documentation. Change copy only in the screens that a task touches. Do not rewrite the whole console at once.

## Buttons and actions

These rules are for a button, a menu item, a row action, a command in the command palette, a toast's action and the action button of a confirmation. They apply in the console, in `packages/ui` and in `packages/widgets-core`. `references/use-cases.md` calls labels "technical names" and leaves them as they are. In Volvel, this section wins for the words of an act.

1. A button says a verb and its object: **Delete draft**, **Deploy 6 changes**, **Open the model**. In a row, in a ⋯ menu or in an editor, the thing is already named. There the verb alone is enough: **Rename**, **Delete**.
2. The verb says what happens. Do not use a phrasal verb, such as "set aside", "bring back", "take over", "take out", "throw away", "go back" or "look again". Some are product words and stay: **Sign in**, **Sign out**, **Set up**, **Roll back**, and **Turn on** or **Turn off** for a setting.
3. Use one verb for one act, from this list. Do not use the words in the last column for that act.

   | Verb | The act | Not |
   | --- | --- | --- |
   | **Create** | Makes a new thing. | Make |
   | **Add** | Puts a thing into another: a step into a flow, a member into a group, a filter. | Insert |
   | **Save** | Keeps the changes, as a draft or as settings. | |
   | **Delete** | A saved thing is gone. A copy can stay in a history. | Discard (for a draft), Set aside, Throw away, Remove (for a whole resource) |
   | **Remove** | Takes a thing out of a list or out of what holds it. The thing still exists, or it was only a part: a member from a group, a field from a form, a widget from a page. | Take out |
   | **Discard changes** | Changes that are not saved are gone. Nothing is kept. | Discard alone |
   | **Restore** | An earlier version becomes the current one again. | Bring back, Go back |
   | **Roll back** | A workspace, or its access, runs an earlier version again. | Go back |
   | **Cancel** | Closes a dialog or a form, and nothing changes. | |
   | **Close** | Closes a panel or a sheet. Nothing is lost. | |
   | **Select** | Picks one thing, or many, in a list or with a check box. A box that picks every row says **Select all**, or **Select all** and the category: **Select all models**. A row's box says **Select** and the row: "Select reports/visits". The count says "3 selected". | Choose, Check, Pick |
   | **Clear** | Clears the selection. Use it only for a selection. | Select none, Choose none |
   | **History** | Opens the earlier versions of a draft. | Earlier |
   | **Open** | Shows a thing on its own screen. | View, See |
   | **Edit** | Opens a thing to change it. | |
   | **Try again** | Asks again for what could not be loaded, found or sent. | Look again |
   | **Retry** | Runs a run, or a step of a run, that failed, again. | |
   | **Stop** | Ends what runs, or what goes on: a step, sharing, following a branch. | |
   | **Copy** | Puts a thing on the clipboard: a link, an ID, steps. | |
   | **Duplicate** | Makes a second thing from one, beside it. | |

4. A confirmation's action button repeats the button that opened it, without "…". **Delete draft** opens "Delete the draft of boards/clinic-visits?", and its action is **Delete draft**.
5. A destructive button names what is lost: **Delete 3 drafts**, **Delete tenant**. Its confirmation says what is lost, and what stays, such as "A copy of the draft stays in its history."

`apps/console/src/enforce.test.ts` refuses the replaced words in the strings of `apps/console/src` and `packages/*/src`.

## Measure it

`scripts/ste_lint.py` counts the mechanical faults: long sentences, contractions, "should" and "may", perfect tenses, semicolons, em-dashes and slop words. A regex cannot find passive voice. The counts compare two versions of one text. They are not a pass or a fail.

```sh
python3 -I .claude/skills/simple-english/scripts/ste_lint.py --type descriptive .changeset/<file>.md
python3 -I .claude/skills/simple-english/scripts/ste_lint.py --type procedural packages/docs/content/<page>.md
```

Use `--type procedural` for a how-to or a tutorial. Use `--type descriptive` for a changeset, a reference page or an explanation.

## Where it came from

The skill is from https://github.com/AminBlg/SimpleEnglish (MIT, `LICENSE`), at commit `300432a9`, version 2.1.2. Only the skill and its linter are here. The plugin's hooks are not used, because they would change every session and every edit, code included. To update the skill, copy `skills/simple-english/` and `evals/ste_lint.py` with `evals/slop.tsv` from a newer commit. Then keep this file and the pointer at the top of `SKILL.md`.
