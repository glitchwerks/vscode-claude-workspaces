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
| 1. Active / waiting state markers legible in each theme | B | ✅ | `sessionControls.test.ts` — "working and unread tab markers meet 3:1 non-text contrast" × 3 themes; active tab text in the contrast check |
| 1. Keyboard tab and menu navigation; focus returns after resize | B | ✅ | "Tab moves across session tabs…", "Shift+F10 / ContextMenu open it; arrows, Home and End move…", "a focused tab hidden by a resize hands focus to Sessions…" |
| 1. Rename / close from the tab context action | B | ✅ | "right-click Rename posts requestRenameSession…" × 3 themes; keyboard Close posts `closeSession`; Close disabled for a closing session; menu stays in view at the edge |
| 2. Resume: 250 records, duplicate names, search by name / root / path | B | ✅ | "finds records by name, root label and full path" |
| 2. Scroll to oldest row; search stays at the top | B | ✅ | "keeps the search field in view" |
| 2. Change docking during open search keeps query and focus | B / C | ✅ / — | "a panel resize (docking change) while searching keeps the query…"; real dock move is C |
| 3. × on filtered row; focus moves to next result | B | ✅ | "on a filtered row posts forgetSession…", "forgetting the only match returns focus to the search field" |
| 3. Restore Draft… for a draft-only session, including when all live tabs fit; hidden with no drafts | B | ✅ | `savedDrafts.test.ts` |
| Shared pane 1. Per-session draft / reply when switching | A | ◐ | `test/integration/composer.test.ts` covers drafts |
| Shared pane 2. Divider drag, arrow keys, Expand / Collapse | B | ◐ | drag and arrow keys in `composer.test.ts`; Expand / Collapse ☐ |
| Shared pane 2. Constrained: Launch details wraps paths, fits, Escape returns focus | B | ✅ | "Launch details at the constrained size…" |
| Shared pane 3. Reply capture states before / after a reply | B | ✅ | `replyCapture.test.ts` |
| Shared pane 4. Raw / Respond in terminal; native keyboard input | C | — | |
| High-contrast repeat of all of the above | B | ◐ | only rows marked "× 3 themes" (layout, contrast, context menu, tab markers, Restore Draft popup) run in high contrast; the rest are dark-only, so repeat them by hand |

## prompt-composer.md

| Step | Tier | Status | Automated by |
| --- | --- | --- | --- |
| 1. Ctrl+G toggle vs CLI action, rebinding, chords, focus following views | C | — | |
| 1. Enter inserts a newline and never submits | B | ✅ | `composer.test.ts` — "Enter inserts a newline" |
| 1. Send fires once; no resend while pending or after an unconfirmed result; draft retained | B | ✅ | "sends once per explicit send…" (send driven as the host `composerAction`, as VS Code's keybinding does) |
| 1. Physical Ctrl+Enter keybinding routing and IME composition | C | — | |
| 2. Drafts and selections per session across switch / hide / reopen | A | ◐ | `test/integration/composer.test.ts` |
| 2. Drafts survive VS Code restart and resume | C | — | |
| 2. In-flight send does not erase newer text; rejected / unconfirmed keep draft | A + B | ◐ | unit tests; unconfirmed case ✅ above |
| 3. Saved drafts paged past 100; every draft listed and the oldest reachable | B | ✅ | `savedDrafts.test.ts` — "pages past 100 drafts…" (250 rows, three pages) |
| 3. No saved row for a live UUID; a resumable conversation has exactly one Resume row | B | ✅ | "lists no saved row for a live UUID…" |
| 3. Restore sends the row's UUID and revision and no prompt; Forget sends only that row | B | ✅ | "Restore sends…", "Forget sends…" |
| 3. Stale recovery pages are ignored | B | ✅ | "ignores a recovery page for a stale revision or request" |
| 3. Restore opens a fresh UUID at the exact original root; a changed root or failed storage keeps the source | A | ✅ | unit: `composerController` "restores only a nonlive expected revision…", "keeps the restore source when destination storage fails"; `composerRuntime` "restores a retained draft…", "rechecks the restore root…"; `sessionResumeController` "restores draft-only metadata into a fresh identified session…", "refuses draft restore when the exact root changed…" |
| 3. Restore Draft popup fits with long names and paths in each theme | B | ✅ | "the popup, long names and buttons fit" × 2 sizes × 3 themes |
| 4. Divider follows the pointer with no lag, backward jumps or snapping | B | ✅ | "follows the pointer without lag…" (±2 px every frame) |
| 4. Divider clamps at the maximum and saves once on release | B | ✅ | same |
| 4. Arrow-key 5% steps, Home / End clamp to 15% / 75% | B | ✅ | "steps 5% with arrow keys…" |
| 4. Narrow / wide widths; light / dark / high-contrast themes; screenshots | B | ✅ | "toolbar, editor and Send fit" × 3 sizes × 3 themes; contrast per theme |
| 4. Expanded More tools fit at narrow widths | B | ✅ | "expanded More tools fit the panel" |
| 4. Rapid drag / release before the next frame / save pending during a new drag | B | ✅ | "divider races": release before the next frame, pointercancel, stale save result during a new drag. Leaving the real window and reload survival stay C |
| 4. Clipboard, undo / redo, Find / Replace, selection | B / C | ◐ / — | undo / redo and Find / Replace ✅ ("editor keys"); physical clipboard is C. Escape does not close Find (see Known gaps) |
| 5. Native skill / @file expansion and Claude queue display | C | — | |
| 5. Preview does not execute HTML, fetch images or alter the draft | B | ✅ | "Preview renders Markdown inertly" (network is blocked in the harness) |
| Native draft transfer (all bullets) | C | — | state races are unit-covered |
| 0.11.2: discovery retries stop after six; refresh stays available | A | ◐ | unit |
| 0.11.2: long skill names stay inside the panel; full-text search; every entry reachable | B | ✅ | "Skills / commands picker" at side and constrained sizes |
| 0.11.2: hover / keyboard detail tooltip readable; zoom | B / C | ✅ / — | "picker detail tooltip" × 2 sizes × 3 themes (fits, ≤ min(420, width − 16), 4.5:1, `aria-describedby`); VS Code zoom is C |
| /command suggestion list legible and inside the panel per theme | B | ✅ | "/command suggestions" × 3 themes |
| Tab accepts a suggestion, keeps editor focus, does not submit | B | ✅ | same |
| Theme change while suggestions are open; Shift+Tab outdent; undo / redo of acceptance | B | ✅ | "suggestions stay legible… across a live theme change", "Tab / Shift+Tab indent and outdent…", "Escape then Tab moves focus out…", "undo and redo step over an accepted suggestion" |
| Advisory underlines; stale validation results not applied | A + B | ◐ | unit |
| Shortcut customization via VS Code | C | — | |

## 215-companion.md (Reply Capture)

Replies are built with the production `SavedReplyController`, so the rendered
nodes and copy targets match what the host sends.

| Case | Tier | Status | Automated by |
| --- | --- | --- | --- |
| C01 heading and full reply rendered as Markdown | B | ✅ | `replyCapture.test.ts` — "C01" |
| C02–C08 copy values | A | ✅ | unit (injected clipboard) |
| C02–C08, C16 physical clipboard read-back | C | — | |
| C03 wide command: panel layout, and display wrapping adds nothing to Copy | B | ✅ | "reply, toolbar and copy buttons fit" × 3 sizes × 3 themes; "C03: wrapping…" |
| C05 "Code in reply"; no "executed" label even when the reply says "I ran" | B | ✅ | "C05 / C09" |
| C08 Review opens the exact candidate; Copy sends the edit; Cancel sends nothing and restores focus | B | ✅ | "C08" |
| C09 no path button for URLs or plain words | B | ✅ | "C05 / C09" |
| C10 each Copy targets its own value, including repeated identical commands | B | ✅ | "C10" |
| C11 Raw toggle with native questions and permissions | C | — | |
| C12 import title "unverified"; empty / oversize keep the previous reply | B | ✅ | "C12" |
| C13 unavailable notice; Raw and manual import stay usable | B | ✅ | "C13" |
| C14 stale-copy message; a switched-away session never shows another session's reply | A + B | ✅ | "C14" plus unit |
| C15 links open with query and fragment intact; HTML-like text renders inertly | B | ✅ | "C15" |
| C17 keyboard and command access | — | — | blocked on #289 |

## waiting-session-notifications.md

Native by design: Windows toasts, two-window click-through, focus / minimize,
callback renewal beyond 65 seconds, remote-host no-op and the env-scrub
diagnostics. Toggle and stage-dedup logic is tier A and unit-covered; the rest
stays tier C.

## Known gaps found by automation

- Escape does not close the composer's Find / Replace panel: the editor keymap
  leaves out CodeMirror's search keymap and no VS Code keybinding covers it. The
  close button works. The test uses the button and is marked where to tighten.

## Next candidates, by time saved

1. Shared pane Expand / Collapse (bottom-bar shared pane 2).
2. Selection handling in the composer (tier B; the clipboard itself stays C).
