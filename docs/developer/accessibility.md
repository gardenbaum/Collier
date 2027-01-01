# Accessibility

Collier aims at WCAG 2.2 level AA. Three layers check it:

| Layer           | What it checks                                                                        | Where                                                 |
| --------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Lint            | JSX patterns (labels, roles, keyboard handlers)                                       | `eslint-plugin-jsx-a11y-x` in `eslint.config.js`      |
| Component tests | Names, roles, ARIA use, structure in jsdom                                            | `axeViolations(document.body)` from `src/test/axe.ts` |
| App (E2E)       | Everything axe checks, including colour contrast and target size, in the real webview | `tests/e2e/v2-axe.spec.ts`                            |

## The app check

`v2-axe.spec.ts` runs axe-core with the tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa` and `wcag22aa` against all 21 views and against the issue detail, the command palette, the settings, the shortcuts overview and the new issue form, each in light and dark. Animations are switched off first, so a fading dialog is not measured half transparent. A failure lists the rule, the first five elements and, for contrast, the measured ratio.

The E2E build loads axe itself (`globalThis.__collierAxe__` in `src/main.tsx`): the app's content security policy forbids injecting its source from the test.

One exception is filtered in the spec: `label-content-name-mismatch` on tree items. A tree item is named by its title (WAI-ARIA tree pattern), while its visible text also holds the status, the id and, for an epic, the whole child group.

## Rules that came out of it

- **Label in name (2.5.3).** A control whose visible text is not part of its `aria-label` fails. Prefer the visible text as the name and add words with `sr-only` spans (workspace switcher, workspace rail, sidebar labels, status cards, «Add child»).
- **No controls inside controls (4.1.2).** A `role="tab"` must not hold a `<button>`. The issue tab's × is a mouse affordance (`aria-hidden` span); the keyboard closes a tab with Cmd/Ctrl+W.
- **Target size (2.5.8).** Icon buttons are at least 24 × 24 px, the dialog close button included.
- **Contrast on highlights (1.4.3).** Muted text on a selected row takes the row's text colour (`group-data-[selected=true]/command-item:` in the palette).
