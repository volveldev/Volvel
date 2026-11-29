# Accessibility

## Written (issue #42, 2026-11-29)

Owner's decision, 2026-11-29: aim for WCAG 2.2 AA and say so as a goal. Every claim of "What was measured" and "Known not to meet it" is from the #42 sweep (run, not read): 267 page checks with `@axe-core/playwright` and the tags wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22a and wcag22aa, no impact filter, on a Fernhill instance at 1440 light and dark and 390 light; seven rules fired, all serious (color-contrast, nested-interactive, label-content-name-mismatch, target-size, scrollable-region-focusable, frame-focusable-content, link-in-text-block); keyboard walks of five flows; scripted checks of 2.5.8, 2.4.11, 1.4.10 and 1.4.12. Filed as #123 to #129. "What is checked on every change": `e2e/visual.ts` (axe, serious and critical fail), `packages/ui`'s contrast test, and the polish gate in CONTRIBUTING (read in code).
