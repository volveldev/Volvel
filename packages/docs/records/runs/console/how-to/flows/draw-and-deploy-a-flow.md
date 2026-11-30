# Run log: console/how-to/flows/draw-and-deploy-a-flow (0.8)

- Instance `http://localhost:8271`, a throwaway instance on its own database, seeded by `examples/fernhill/setup/setup.mjs` from the branch `docs/flows-0-8` (main at `339944c6` plus this issue's changes), 2026-11-30. Playwright, Chromium.
- Maya Brooks, Fernhill Sandbox, 1440 x 900 light, new flows `howto/draw` and `howto/draw2`.
- This log replaces the phase 31 log.

## Seen

1. **New flow**: **Top to bottom** is pressed.
2. Path `howto/draw2`, **Started by hand**.
3. `start` chosen, :kbd[A]: "Goes after start."; `Set values`, :kbd[Enter]: a `set` step connected after `start`, chosen; its value `value` is `trigger` ("Gives an object.").
4. Its **Worked out from** changed to `1.0 + 'a'`: "1.0 is a number; text cannot be added to it" under it; header "1 problem to fix".
5. A `+` "Add a step between start and set" is on the connection.
6. **Left to right**, **Tidy up**: the steps laid out left to right.
7. **Save draft**, then **Deploy**, **This change only**: the toast "Not deployed: 1 error." with **Go to the first**. **Problems** lists `set: 1.0 is a number; text cannot be added to it` and the server's `set, value "value": is not a valid expression: no such overload: double + string`.

## What the page got wrong, and was corrected

- The toast says "1 error." rather than "1 type error." when the server also refuses the expression as one that does not compile; the page names both forms.
- The phase 31 page's **Find a step**, red dot for connecting, and "N to fix" are rewritten to the picker, the points and "N problems to fix".

## Findings for the owner (in the pull request)

- For `1.0 + 'a'` the problems list shows two lines for one mistake: the checker's sentence and the server's compile error ("no such overload: double + string").

## Not run

A deploy that succeeds (unchanged from phase 31), 768 and 390 px.
