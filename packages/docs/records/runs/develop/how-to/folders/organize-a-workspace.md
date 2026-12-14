# Run log: develop/how-to/folders/organize-a-workspace.md

- Instance: the throwaway one at http://localhost:8768 of [the move's log](move-a-folder-with-code.md), after that run. 2026-12-13.
- The console was driven as Maya Brooks by a Playwright script at 1440 px. The repository side was run with `volvel build` only, in a scratch copy of `examples/fernhill`, nothing deployed from it.

## Console, as followed

1. **All resources** › **New**: the menu was **Folder**, **Flow**, **Script**, **Page**, **Connection**, **Connection group**, **Variable**, **Event**, **Schedule**, **Trigger**, **Data source**.
2. **Folder**: "New folder", "Saved as a draft of the folder's folder.yaml. A folder is deployed once something is in it.", **Name** ("The last part of its path. Lowercase letters, digits, - and _."), **Title** ("What people read in place of the name. Optional."). Wrote `money` and `Money`. **Create folder**: "Created the folder money as a draft. Empty. Add something to it before you deploy it."
3. `resources/f/money`: "Folder", "Money", "Draft, never deployed", "money", "Its folder.yaml is kept in the console.", "Nothing is in this folder", "Empty. Add something to it before you deploy it."
4. **⋯**: **Edit details…**, **Edit icon…**, **Remove title and description**, **Delete folder and everything in it…** (no **Move…** for an empty folder). **Edit details…**: "Edit the details of money", wrote the description, **Select icon…**, searched `credit`, picked **credit-card**, **Save**; "Nothing is in the folder yet." under **Order**. **Save**: "Saved the details of money as a draft."
5. **All resources** › **⋯** of **Payments** › **Move…**: **Put it in** listed "Money (money)". Picked it; **Name** starts empty, so wrote `payments`. "New path: money/payments", "2 resources move: 1 folder and 1 trigger.", "2 drafts are saved. One move saves at most 500." **Move 2 resources**: "Moved 2 resources from payments to money/payments in drafts. Deploy the drafts to make the move."
6. **Deploy**: **Deploy 3 changes**, version 7. `resources/f/money` then showed the credit card, the description, "money", "Its folder.yaml is kept in the console.", "1 trigger", and **Payments** under **Folders**. **Triggers** showed **Money**, **Payments**, `money/payments/payfern`.

An earlier try moved `registrations` into a new `front-office`. Its deploy was refused, because Fernhill's flow `registrations/new-client` names its event by the old path in a `tell` step: "front-office/registrations/new-client (flow) tell, with events 0: refers to "registrations/received", which is not an event in this repository." Those drafts were deleted, and the page uses `payments`, which nothing names.

## Repository, as followed (build only)

1. `mkdir platform/money`, `git mv platform/payments platform/money/payments`, wrote `platform/money/folder.yaml` as the page shows it, and `key: payments/payfern` at the top of the moved trigger.
2. `volvel build`: the list had `folder     money/folder`, `folder     money/payments/folder`, `trigger    money/payments/payfern`, and wrote the bundle.
3. In the move's log run, a `git mv` of `platform/registrations` without changing the flow's reference was refused by `volvel build`: `/body/nodes/tell/with/events/0 refers to "registrations/received", which is not an event in this repository.`

## Found, and not written around

- Kind screens draw a folder whose icon is a site icon, such as `credit-card`, as a plain folder: filed as #826. The page says only that **All resources** shows the icon.
- The console's move of `registrations` saves no draft for the flow's `tell` step that names `registrations/received`, so its deploy is refused. Filed as #828.

## Not run

- `volvel deploy` of the repository side: the console side made the same change in the sandbox.
- The order step: its words were read from `kit/FolderActions.tsx:420`.

## Run again for #828 (2026-12-14)

- On a throwaway instance (http://localhost:8828) seeded by `examples/fernhill/setup/setup.mjs`, with the folder `front-office` drafted, **⋯** of **Registrations** › **Move…**, **Put it in** "Front office (front-office)", **Name** `registrations`: "3 resources move: 1 event, 1 flow and 1 folder." **Move 3 resources** saved the flow's draft with `tell` naming `front-office/registrations/received`. **Deploy 6 changes** was not grayed, and the deploy made version 5.
- The dialog lists the fields it changes only for resources outside the folder. The page says so.

