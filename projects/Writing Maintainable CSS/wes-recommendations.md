# Wes — maintainable CSS checklist

Extracted from the *Writing Maintainable CSS* transcript. Heads-up: per-chunk
diarization in chunk 1 mislabeled some lines, so a few items here may actually
be Scott's. Trust the substance, not the attribution; re-run with
`--diarize-mode global` for clean speaker IDs.

## Do

- [ ] Provide an escape hatch when your design system gets too rigid — e.g. a utility class for one-off font sizes outside the main `clamp()` ladder.
- [ ] Re-implement base HTML elements (heading, table, section) as reusable components that accept arguments / variables.
- [ ] Embrace flex/grid features that auto-adapt: `minmax`, `auto-fit`, `auto-fill`, `clamp` — let CSS adapt instead of writing breakpoints.
- [ ] Put fonts, font sizes, colors, and shadows behind variables, *always*. Forbid raw values for these properties.
- [ ] When you derive shades (slightly brighter, slightly darker), put each derived value in its own variable too — don't compute inline.
- [ ] Use a normalize/reset in your global CSS (Josh Comeau's reset is fine).
- [ ] Use component-scoped CSS (Svelte, Vue, native `@scope`). CSS in the same file as the component is the goal.

## Don't

- [ ] Don't dump everything into one big `style.css` file.
- [ ] Don't let AI sprinkle one-off values — you'll end up with 40 shadow variants and zero cohesion.
- [ ] Don't reach for BEM anymore. It solved a problem we no longer have.
