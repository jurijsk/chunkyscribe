# Scott — maintainable CSS checklist

Extracted from the *Writing Maintainable CSS* transcript. Heads-up: per-chunk
diarization in chunk 1 mislabeled some lines, so a few items here may actually
be Wes's. Trust the substance, not the attribution; re-run with
`--diarize-mode global` for clean speaker IDs.

## Do

- [ ] Make every component portable — render it on a blank page and it should still look (mostly) the same. If it doesn't, the styles are leaking.
- [ ] Keep CSS reusable. Lift table CSS out of `page-admin-table` and into a generic reusable component or class.
- [ ] Build flexible breakpoints by updating *variables* (column count, font size scalar) — not by re-writing every selector per breakpoint.
- [ ] Prefer container queries over media queries.
- [ ] Use one canonical color per role (one yellow, one blue) and reference it everywhere — check with [projectwallace.com](https://projectwallace.com) if you suspect drift.
- [ ] Use *relative colors*: derive transparent/light/dark variants from the base, don't declare them independently (they'll go out of sync).
- [ ] Enforce the rule with Stylelint: error if a color property isn't a custom-property reference.
- [ ] Pick one CSS approach (utility / atomic / scoped / modules) and stick with it across the codebase.
- [ ] Lean on global CSS for typography, color tokens, color scheme, variable system — that's a feature, not a smell.

## Don't

- [ ] Don't make components such "tight units" that they ignore global changes — that kills the cascade.
- [ ] Don't build a design system so stringent that people start hacking around it.
- [ ] Don't re-implement CSS for every single breakpoint, and don't duplicate HTML across breakpoints.
- [ ] Don't accumulate eight different gray borders before you notice.
