# Manual verification: automation triage

Every step in the active manual checklists is tagged with the cheapest tier that
can prove it. The goal is to make the per-release manual pass consist only of
tier C.

| Tier | What it proves | Where it runs |
| --- | --- | --- |
| **A. Logic / state** | Host-side state, persistence, message routing, stale-result rejection | `test/unit`, `test/integration` (`@vscode/test-cli`, 1.128.0 + 1.136.1) |
| **B. Renderer** | Layout, wrapping, overflow, focus, theme legibility, webview interactions driven by synthetic host messages | `test/visual` (Playwright + Chromium against the real `dist/panel/webview` bundle) — `npm run test:visual` |
| **C. Native** | Physical keyboard/IME, real Claude CLI, native docking, Windows toasts, physical clipboard, multi-window | Manual, Windows x64 |

Status: ✅ automated · ◐ partly automated · ☐ candidate (not yet automated) · — stays manual

## How the tier B harness works

`test/visual/webviewPage.ts` serves the same HTML shell as
`SessionPanelProvider.renderHtml`, swaps `acquireVsCodeApi` for a stub that
records outgoing messages, applies one of three theme presets
(`test/visual/themes.ts`: dark, light, high contrast) as `--vscode-*`
variables plus the body theme class, and delivers host messages with
`window.postMessage` so they pass through the production `decodeHostMessage`.
Screenshots go to `test-results/visual/` at device scale 2 (≥ 1200 px wide for
the bottom size).

Limits: the theme presets approximate the built-in themes and are not read from
VS Code, so an exact production colour is still a tier C check. Docking is
simulated by viewport size, not by moving the real panel.

## bottom-bar-layout.md

| Step | Tier | Status | Automated by |
| --- | --- | --- | --- |
| Size table: bottom 960×420, side 360×640, constrained 320×320 fit | B | ✅ | `bottomBarLayout.test.ts` — "header, actions and bottom bar fit" × 3 themes |
| 1. Tabs left; New Session / Actions / Configure on one row at the right | B | ✅ | same |
| 1. Sessions appears only when tabs overflow | B | ✅ | same (2 vs 12 sessions) |
| 1. Picker lists every live session | B | ✅ | "Sessions picker lists every live session" |
| 1. Active / waiting state markers legible in each theme | B | ◐ | contrast check covers controls; marker colours ☐ |
| 1. Keyboard tab and menu navigation; focus returns after resize | B | ☐ | |
| 1. Rename / close from the tab context action | B | ☐ | assert posted `requestRenameSession` / `closeSession` |
| 2. Resume: 250 records, duplicate names, search by name / root / path | B | ✅ | "finds records by name, root label and full path" |
| 2. Scroll to oldest row; search stays at the top | B | ✅ | "keeps the search field in view" |
| 2. Change docking during open search keeps query and focus | B / C | ☐ / — | resize while open is B; real dock move is C |
| 3. × on filtered row; focus moves to next result | B | ☐ | |
| 3. Restore Draft… for a draft-only session | B | ☐ | |
| Shared pane 1. Per-session draft / reply when switching | A | ◐ | `test/integration/composer.test.ts` covers drafts |
| Shared pane 2. Divider drag, arrow keys, Expand / Collapse | B | ☐ | |
| Shared pane 2. Constrained: Launch details wraps paths, fits, Escape returns focus | B | ✅ | "Launch details at the constrained size…" |
| Shared pane 3. Reply capture states before / after a reply | B | ☐ | synthetic `SavedReplyHostMessage` |
| Shared pane 4. Raw / Respond in terminal; native keyboard input | C | — | |
| High-contrast repeat of all of the above | B | ◐ | every ✅ row runs in high contrast |

## prompt-composer.md

| Step | Tier | Status |
| --- | --- | --- |
| 1. Ctrl+G toggle vs CLI action, rebinding, chords, focus following views | C | — |
| 1. Enter inserts newline; Ctrl+Enter sends once; no resend while unconfirmed | B | ☐ |
| 1. IME composition before send | C | — |
| 2. Drafts and selections per session across switch / hide / reopen | A | ◐ (integration) |
| 2. Drafts survive VS Code restart and resume | C | — |
| 2. In-flight send does not erase newer text; rejected / unconfirmed keep draft | A | ◐ (unit) |
| 3. Saved drafts: Restore / Forget, fresh UUID at the original root, > 100 drafts paging | A + B | ☐ |
| 4. Divider: steady / rapid drag, no snapping, keyboard steps, Home / End | B | ☐ |
| 4. Narrow / wide widths, light / dark themes, 16:9 screenshots ≥ 1200 px | B | ☐ (harness ready) |
| 4. Clipboard, undo / redo, Find / Replace, selection | B / C | ☐ / — (physical clipboard is C) |
| 5. Native skill / @file expansion and Claude queue display | C | — |
| 5. Preview does not execute HTML or fetch images | B | ☐ |
| Native draft transfer (all bullets) | C | — (state races are unit-covered) |
| 0.11.2: discovery retries stop after six; refresh stays available | A | ◐ (unit) |
| 0.11.2: long names / ellipsis / tooltips / zoom / button styling per theme | B | ☐ |
| /command suggestion list legible per theme, theme change while open | B | ☐ |
| Tab / Enter accept, undo / redo, Shift+Tab outdent | B | ☐ |
| Advisory underlines; stale validation results not applied | A + B | ◐ (unit) |
| Shortcut customization via VS Code | C | — |

## 215-companion.md (Reply Capture)

| Case | Tier | Status |
| --- | --- | --- |
| C01 heading and full reply rendered | B | ☐ |
| C02–C08 copy values | A | ✅ unit (injected clipboard) |
| C02–C08, C16 physical clipboard read-back | C | — |
| C05, C09, C10 labels / no path button on URLs / per-target actions | B | ☐ |
| C11 Raw toggle with native questions and permissions | C | — |
| C12 manual import messages | B | ☐ |
| C13 unavailable notice | B | ☐ |
| C14 stale-session rejection | A | ◐ (unit) |
| C15 links open intact; HTML renders inert | A + B | ☐ |

## waiting-session-notifications.md

Native by design: Windows toasts, two-window click-through, focus / minimize,
callback renewal beyond 65 seconds, remote-host no-op and the env-scrub
diagnostics. Toggle and stage-dedup logic is tier A and unit-covered; the rest
stays tier C.

## Next candidates, by time saved

1. Composer layout and theme matrix (prompt-composer 4, 0.11.2, /command list) — tier B, uses the existing harness.
2. Reply Capture rendering (C01, C05, C09, C10, C12, C13) — tier B, synthetic saved-reply messages.
3. Divider drag and keyboard resizing (bottom-bar shared pane 2, prompt-composer 4) — tier B.
4. Saved drafts paging and Restore / Forget (prompt-composer 3) — tier A in `test/integration`.
