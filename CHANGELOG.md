# Changelog

## [Unreleased]

## [0.15.0] - Unreleased

Development package for the registered 0.15.x line; **not published** (#311).

### Changed

- Registered `prerelease/0.15.x` as the active development line after stable 0.14.0 (#308).
- Initialize version 0.15.0 and the `prerelease/0.15.x` packaging source branch (#311).

### Fixed

- Keep the last Claude reply captured across `/clear` regardless of internal update order, so the reply panel no longer drops the session after a clear (#298).
- Close the Prompt Editor's Find / Replace panel with Escape. Focus returns to the draft and the Prompt Editor stays open.

## [0.14.0] - 2026-12-13

Prepared stable candidate; **not published** (#300). Full promotion of the exact
published 0.13.4 product snapshot at `7888e90236e82eeb8ace92d46fbea7356c4b2710`
to the Marketplace stable channel for Windows x64. Stable 0.12.0 remains the
published stable version until approved publication. This release combines the
0.13.0 through 0.13.4 testing prerelease changes below; the 0.13.x sections that
follow retain their original prerelease notes (#215, #220).

### Added

- Show the last captured Claude reply in eligible local Windows sessions. Copy
  commands and paths directly, review uncertain matches before copying, or
  import a reply manually when capture is unavailable (#243, #245).
- Open plain and Markdown HTTP(S) links in Reply Capture through VS Code (#260).
- Trace Prompt Editor draft saves, why Claude keeps the native input, and Claude
  Backspace overrides alongside the extension's default VS Code shortcuts (#258).

### Changed

- Give the raw terminal more room in both dock positions. The bottom bar
  switches between Prompt Editor and Reply Capture, with one pane open at a
  time (#248, #249).
- Share the header between live session tabs and the actions. Show **Sessions**
  only when tabs overflow, and keep the active tab visible whenever it fits.
  Recover draft-only sessions through **Actions → Restore Draft…** (#253, #254).
- Open **Resume Session…** from **Actions**. Search by name or folder, see the
  full launch path, or forget a saved session using the row's **×** (#248, #249).
- **Forget Session** can permanently delete the saved Claude transcript after
  confirmation and offers a retry if cleanup is interrupted (#274).
- Configure Workspace now opens a single dialog with saved selections, searchable
  automatic imports, and controls to clear imports for one folder or the entire
  workspace (#278).
- Document which activity hooks Claude Code skips in managed sessions (#262).

### Fixed

- Right-align New Session, Actions, and Configure. Open Launch Details in a
  popup on the left below the terminal header and hide its trigger when there
  is no active session (#250, #251, #252).
- Keep Editor drafts responsive while typing and autosave after one idle second;
  preserve session, hide, close and send flushes (#228).
- Complete native-prompt transfers when Editor first opens during session startup,
  without requiring a hide/reopen. Preserve transfers across same-session
  metadata refreshes and retain newer Editor or terminal edits (#227).
- Open terminal hyperlinks emitted as OSC 8 with Ctrl+Click through VS Code
  (#259).
- Preserve native Claude drafts when Claude exposes a paste marker in place of
  the original text (#258).
- Keep the full file search together when typing an `@` reference in Prompt
  Editor while workspace results are loading (#261).
- Clear the matching Claude draft after Prompt Editor saves it, even when
  Backspace is remapped or the Claude keybindings file is unreadable (#258).
- Resume the current Claude conversation after running `/clear` in a managed session (#272).
- Keep terminal text aligned during partial redraws in classic and fullscreen
  mode (#56).
- After `/clear`, automatic reply capture follows the new conversation instead
  of reporting it unavailable (refs #288).

Known open items remain open and are not waived by this preparation: physical
keyboard/layout/native queue acceptance (#145), original typing and rendering
failures (#180, #56), broader activity/notification qualification and the
recurring macOS watcher concern (#158, #183), and the `/clear` reply-capture
follow-up (#288). Dispositions are recorded in #215.

## [0.13.4] - 2026-12-12

### Changed

- Configure Workspace now opens a single dialog with saved selections, searchable
  automatic imports, and controls to clear imports for one folder or the entire
  workspace (#278).

### Fixed

- After `/clear`, automatic reply capture follows the new conversation instead
  of reporting it unavailable (refs #288).

## [0.13.3] - 2026-12-04

### Added

- Trace Claude Backspace overrides alongside the extension's default VS Code
  shortcuts for opening Prompt Editor (#258).

### Changed

- **Forget Session** can permanently delete the saved Claude transcript after
  confirmation and offers a retry if cleanup is interrupted (#274).

### Fixed

- Clear the matching Claude draft after Prompt Editor saves it, even when
  Backspace is remapped or the Claude keybindings file is unreadable (#258).
- Resume the current Claude conversation after running `/clear` in a managed session (#272).
- Keep terminal text aligned during partial redraws in classic and fullscreen
  mode (#56).

## [0.13.2] - 2026-11-26

### Added

- Trace Prompt Editor draft saves and why Claude keeps the native input (#258).
- Open plain and Markdown HTTP(S) links in Reply Capture through VS Code (#260).

### Changed

- Document which activity hooks Claude Code skips in managed sessions (#262).

### Fixed

- Open terminal hyperlinks emitted as OSC 8 with Ctrl+Click through VS Code
  (#259).
- Preserve native Claude drafts when Claude exposes a paste marker in place of
  the original text (#258).
- Keep the full file search together when typing an `@` reference in Prompt
  Editor while workspace results are loading (#261).

## [0.13.1] - 2026-11-22

### Changed

- Give the raw terminal more room in both dock positions. The bottom bar
  switches between Prompt Editor and Reply Capture, with one pane open at a
  time (#248, #249).
- Share the header between live session tabs and the actions. Show **Sessions**
  only when tabs overflow, and keep the active tab visible whenever it fits.
  Recover draft-only sessions through **Actions → Restore Draft…** (#253, #254).
- Open **Resume Session…** from **Actions**. Search by name or folder, see the
  full launch path, or forget a saved session using the row's **×** (#248, #249).

### Fixed

- Right-align New Session, Actions, and Configure. Open Launch Details in a
  popup on the left below the terminal header and hide its trigger when there
  is no active session (#250, #251, #252).

## [0.13.0] - 2026-11-21

First [testing prerelease](https://github.com/glitchwerks/vscode-claude-workspaces/releases/tag/v0.13.0)
on the registered 0.13.x line (#220).
The copying companion (#215) is the primary feature. Run, Run again, C2 and direct
companion answers remain deferred.

### Added

- Show the last captured Claude reply in eligible local Windows sessions. Copy
  commands and paths directly, review uncertain matches before copying, or
  import a reply manually when capture is unavailable (#243, #245).

### Changed

- Initialize version 0.13.0 and the `prerelease/0.13.x` packaging source branch
  from the reviewed main release authority (#220).

### Fixed

- Keep Editor drafts responsive while typing and autosave after one idle second;
  preserve session, hide, close and send flushes (#228).
- Complete native-prompt transfers when Editor first opens during session startup,
  without requiring a hide/reopen. Preserve transfers across same-session
  metadata refreshes and retain newer Editor or terminal edits (#227).

## [0.12.0] - 2026-11-05

> Published as stable 0.12.0; the [publication receipt](https://github.com/glitchwerks/vscode-claude-workspaces/issues/217#issuecomment-6673727185)
> supersedes the historical preparation wording below. These notes retain the
> original preparation and acceptance record; they do not describe current publication status.

Prepared stable candidate; **not published** (#217). Full promotion of the exact
published 0.11.3 product snapshot at `ef5fd48f4b676881a8730afbf8e583e70565ca11`
to the Marketplace stable channel for Windows x64 and VS Code 1.128.0 or later.
Stable 0.10.0 remains the published stable version until approved publication.
Automatic composer sending requires Claude Code 2.1.299+; ordinary terminal and
activity support retains its existing 2.1.287 floor (#145, #183).

### Added

- Embedded prompt composer with multiline editing, per-session drafts, file
  references, skills/commands, favorites, recent prompts and Markdown preview (#145).
- Inline slash suggestions, reference highlighting and validation, theme-aware
  popups, configurable shortcuts and persisted terminal/editor divider sizing
  (#199, #200, #201, #202, #203, #204, #205, #210).
- Bounded terminal diagnostics and confirmed completion recovery, plus active
  subagent counts alongside parent activity (#180, #158).

### Fixed

- Preserve the mounted terminal and external focus during activity updates;
  switch session tabs without waiting for an earlier draft storage write (#180, #145).
- Restore native prompt focus when hiding the editor; preserve readable selection,
  file-picker insertion, Tab/Shift+Tab editing and suggestion acceptance (#145).
- Reject stale send replies and preserve unconfirmed drafts without automatic
  retry. Move a native draft into an empty editor only after saving a recoverable
  copy and validating text, session and request ownership (#145).
- Recognize skill references throughout prose and later lines, excluding code and
  URL/link destinations; make explicit file references visible (#145).

### Documentation

- Promote the concise feature overview, screenshots and detailed user guide
  prepared in PR #214 (#212). Pin README screenshots to the published source;
  describe the stable candidate and CLI requirements without claiming publication.

### Known limitations

- The original intermittent typing freeze and terminal corruption are **not
  verified fixed** (#180, #56). Physical keyboard/layout/native queue acceptance
  (#145), broader activity/notification qualification and the recurring macOS
  atomic-file-watcher concern remain open (#158, #183). Stable release requires
  an explicit maintainer disposition; candidate preparation does not close them (#217).

## [0.11.3] - 2026-11-03

Published testing prerelease from PR #213, including the embedded prompt
composer and background-activity fixes from 0.11.2 usage (#145, #158, #180, #183),
plus PR #214 documentation. Automatic composer sending requires Claude CLI
2.1.299+. [Publication receipt](https://github.com/glitchwerks/vscode-claude-workspaces/issues/183#issuecomment-6605352605)
supersedes the original prepared-candidate wording; stable 0.10.0 was unchanged.

### Fixed

- Restore focus to Claude's prompt when Ctrl+G hides the editor, and keep selected
  editor text readable in light, dark and high-contrast themes (#145).
- Open the file picker through either @ or the File button and insert the chosen
  reference at the intended selection (#145).
- Keep Tab in the editor for indentation; Shift+Tab removes indentation. Escape
  followed by Tab leaves the editor, and Tab still accepts a selected suggestion
  (#145).
- Reject stale native replies so an earlier send cannot poison confirmation of a
  later send. Preserve drafts when delivery is unconfirmed; never retry a prompt
  automatically (#145).
- Move Claude's native draft into an empty editor when showing or expanding it,
  saving a recoverable copy before clearing the matching native source. Caret-only
  edits keep the move valid; changed text or session ownership prevents stale
  clearing (#145).
- Bind native draft clearing to its request so a cancelled transfer cannot turn
  ordinary terminal Backspace into full-prompt deletion (#145).
- Recognize skill references and offer suggestions throughout prose and later
  lines, excluding Markdown code, URL bodies and link destinations. Claude's
  native command-execution rules remain unchanged (#145).
- Make explicit file references visible with the theme link color and semibold
  emphasis (#145).
- Switch session tabs without waiting for the previous draft's storage write
  (#145).
- Preserve the mounted terminal and external focus during activity updates,
  avoiding input disruption caused by terminal recreation (#180).
- Show active Claude subagent counts alongside the parent activity state,
  including when the parent is waiting for input (#158).

### Documentation

- Resolve packaged README images and guide links against the active prerelease
  branch, and keep developer-only documentation links usable in the VSIX (#183).

- Shorten the README to a feature overview, screenshot tour and development
  quickstart. Ship a detailed user guide and label the 0.11.2 composer screenshots
  as prerelease features (#212; PR #214).

### Known limitations

- The original intermittent typing freeze and terminal corruption are not verified
  fixed. Broader physical keyboard, layout, native activity and notification
  acceptance remain open (#145, #158, #180, #56, #183).

## [0.11.2] - 2026-11-02

Published testing prerelease for the embedded prompt composer under #145 and
the 0.11.x reliability work in #183, following the maintainer's
[publication approval](https://github.com/glitchwerks/vscode-claude-workspaces/issues/183#issuecomment-6578383285).
Automatic composer sending requires Claude CLI 2.1.299+; stable 0.10.0 is
unchanged. Physical keyboard, layout, and native queue-display acceptance remain
open. See the [0.11.2 release](https://github.com/glitchwerks/vscode-claude-workspaces/releases/tag/v0.11.2).

### Added

- Color native skill/command invocations and explicit @file references, with
  advisory warnings for confirmed unknown commands and missing files. Scope
  validation to the active session and discard stale results (#201).
- Suggest effective slash invocations while typing, preserving arguments and
  undo, alongside the searchable Skills / commands reference browser. Selecting
  a suggestion never sends the prompt (#202).

### Fixed

- Smooth the internal terminal/composer divider, save its settled position and
  prevent delayed layout replies from pulling a newer drag backward (#210).
- Theme the slash suggestion list and description popup with VS Code's widget
  colors, including readable selected rows and live theme changes (#202).
- Track Sessions webview focus for native composer shortcuts and forward the
  terminal's default Ctrl+G toggle gesture to VS Code's keybinding resolver (#145).
- Accept a selected slash suggestion with Tab while preserving normal Tab and
  Shift+Tab focus navigation outside completion (#202).
- Recover command discovery after a cold-start timeout with bounded read-only
  retries, so inline suggestions and command coloring can become available
  without manually refreshing the browser (#201, #202).
- Truncate long skill results with ellipsis and expose complete text on hover
  and keyboard focus in a bounded, scrollable tooltip (#199).
- Change Expand to Collapse while expanded and preserve the normal split (#200).
- Align composer buttons with the extension's existing dimensions and theme
  colors, including more prominent neutral Send and saved-draft Forget buttons
  in dark themes, plus disabled, toggled and high-contrast states (#203).

### Pending

- Reliable automatic shortcut-conflict detection and forced interception of
  arbitrary custom bindings remain constrained by VS Code's supported API.
  The maintainer chose to keep customization solely in VS Code; a separate
  local keymap is not included (#204, #205).

## [0.11.1] - 2026-10-31

Testing prerelease for the 0.11.x cycle, approved for hands-on testing before
physical keyboard, layout, native queue display and screenshot acceptance.
The earlier typing/rendering and broader activity validation remain open too
(#145, #180, #56, #158, #183).

### Added

- Add the embedded prompt composer below the terminal, with remembered split,
  per-session drafts, live skill/command selection, bounded file references,
  favorites, recent prompts and restricted Markdown preview (#145). Automatic
  native-queue sending requires Claude CLI 2.1.299+; ordinary terminal/activity
  support keeps its existing minimum. Physical keyboard and layout acceptance
  remain pending for this testing candidate.

### Fixed

- Avoid rebuilding saved-draft recovery pages during routine live-session draft
  autosaves; retain refreshes for recovery-visible and ownership changes (#145).
- Keep Send responsive when preflight rejects a changed or oversized draft,
  refresh Recent after acceptance while preserving newer typing, and clear an
  accepted draft after a failed save recovers (#145).
- Retry composer channel setup after transient filesystem failures, preserve
  saved-draft row focus during refresh, and remove composer data when Forget
  Session is chosen from a resume-failure notification (#145).

## [0.11.0] - 2026-10-30

Testing prerelease for the 0.11.x reliability investigation. Includes bounded
terminal diagnostics and confirmed-subagent-completion recovery. The reported
typing stalls and visual corruption are not verified fixed; real-keyboard,
rendering and full application acceptance remain open
(#180, #56, #158, #183).

### Added

- Add opt-in Capture Terminal Diagnostics with bounded, payload-free timing
  histograms across the webview, extension host and PTY, plus a reproducible
  Windows echo workload for investigating typing stalls (#180).

### Changed

- Establish the 0.11.x development baseline from stable 0.10.0 for the rendering,
  input responsiveness and activity reliability milestone (#183). Investigation
  and validation cover typing stalls (#180), terminal corruption (#56) and
  native status/mod integration (#158).

### Fixed

- Retry confirmed background-subagent completions through the retained mod so
  a lost publication can recover the working indicator. Correlate each tracked
  start and completion so a delayed retry cannot finish a newer run of the
  same agent. Keep parent completion, unread and input-wait behavior unchanged
  (#158).

## [0.10.0] - 2026-10-26

Claude Workspaces 0.10.0 promotes the exact published 0.9.0 product snapshot
to the Marketplace stable channel for Windows x64 and VS Code 1.128.0 or later.
Source: `v0.9.0` at `61925e9c04408c8b3b5b5ef6e245c0786d0609e3`.

### Added

- Automatically include the effective default workspace root in sessions started
  from other folders, with an opt-out in Configure Workspace. New configurations
  default to enabled; existing configurations migrate with the option disabled
  and directed imports preserved (#26).
- Choose a left or right session action sidebar, with actions at the top and
  an independently scrolling resumable-session list below. Collapsed buttons
  show action names on hover; a preference controls whether new Sessions views
  start expanded or collapsed. Defaults remain right and expanded (#114).

### Changed

- Require VS Code 1.128.0 or later so notification selection can request focus
  for its existing owner window through VS Code's native per-window command
  (#174).

### Fixed

- Request terminal input focus when a notification selects an already-active
  Claude session, including when focus was elsewhere in its VS Code window
  (#174).
- Keep native notification activation available after the banner fades by
  maintaining owned callback handlers while selectable notifications remain.
  Renew the signed helper before its native timeout and stop owned handlers
  during extension shutdown. Request native window focus after selecting the
  live session, without opening another window (#174).
- Cancel pending notification registrations when their managed session closes
  or exits, stopping unnecessary helper renewal while preserving delayed clicks
  for other live sessions (#174).
- Share each launch's capability probe result, including failures, instead of
  probing again during the same launch. Report malformed hook JSON accurately
  and refresh native notification shortcut identity transactionally across
  concurrent VS Code windows (#152).
- Release the Windows PTY input socket and output worker after natural process
  exit, allowing the host to exit without another kill signal. Handle expected
  output-pipe disconnections during cleanup (#171).

### Known limitations

- Selecting a waiting-session toast can flash its owning VS Code taskbar entry
  without bringing the window forward or giving Claude keyboard focus. Click
  the owning window to activate it; enhanced Windows activation remains a
  separate follow-up (#176).
- The official Claude Code IDE integration can focus the native Terminal panel
  when opening a diff, even with the managed Claude Workspaces panel active.
  Preserving the IDE integration also preserves this focus behavior (#28).

### Installation

After the `v0.10.0` publication workflow succeeds, install or switch to the
Marketplace stable channel, then reload VS Code.

## [0.9.0] - 2026-10-22

Claude Workspaces 0.9.0 brings the changes below to the Marketplace pre-release
channel for Windows x64 and VS Code 1.128.0 or later. Stable 0.8.1 remains on the
stable channel. This pre-release includes feature work preserved separately
during the stable recovery (#155).

### Added

- Automatically include the effective default workspace root in sessions started
  from other folders, with an opt-out in Configure Workspace. New configurations
  default to enabled; existing configurations migrate with the option disabled
  and directed imports preserved (#26).
- Choose a left or right session action sidebar, with actions at the top and
  an independently scrolling resumable-session list below. Collapsed buttons
  show action names on hover; a preference controls whether new Sessions views
  start expanded or collapsed. Defaults remain right and expanded (#114).

### Changed

- Require VS Code 1.128.0 or later so notification selection can request focus
  for its existing owner window through VS Code's native per-window command
  (#174).

### Fixed

- Request terminal input focus when a notification selects an already-active
  Claude session, including when focus was elsewhere in its VS Code window
  (#174).
- Keep native notification activation available after the banner fades by
  maintaining owned callback handlers while selectable notifications remain.
  Renew the signed helper before its native timeout and stop owned handlers
  during extension shutdown. Request native window focus after selecting the
  live session, without opening another window (#174).
- Cancel pending notification registrations when their managed session closes
  or exits, stopping unnecessary helper renewal while preserving delayed clicks
  for other live sessions (#174).
- Share each launch's capability probe result, including failures, instead of
  probing again during the same launch. Report malformed hook JSON accurately
  and refresh native notification shortcut identity transactionally across
  concurrent VS Code windows (#152).
- Release the Windows PTY input socket and output worker after natural process
  exit, allowing the host to exit without another kill signal. Handle expected
  output-pipe disconnections during cleanup (#171).

### Known limitations

- Selecting a waiting-session toast can flash its owning VS Code taskbar entry
  without bringing the window forward or giving Claude keyboard focus. Click
  the owning window to activate it; enhanced Windows activation remains a
  separate follow-up (#176).
- The official Claude Code IDE integration can focus the native Terminal panel
  when opening a diff, even with the managed Claude Workspaces panel active.
  Preserving the IDE integration also preserves this focus behavior (#28).

### Installation

After the 0.9.0 publication workflow succeeds, install or switch to the
Marketplace pre-release channel with
`code --install-extension cbeaulieu-gt.vscode-claude-workspaces --pre-release`,
then reload VS Code. Stable 0.8.1 remains available on the stable channel.

## [0.8.1] - 2026-10-10

Claude Workspaces 0.8.1 promotes the published 0.7.2 product snapshot to the
Marketplace stable channel for Windows x64 and VS Code 1.120.0 or later.
This corrects the scope of the withdrawn GitHub 0.8.0 release (#155).
Development after that snapshot is preserved on the 0.9.x pre-release line.
The recovery includes a compatibility exception that preserves workspace
settings saved by Marketplace 0.8.0 without retaining its prerelease features.

### Added

- Emit one native Windows notification when an unfocused managed session enters
  a waiting-for-input stage, then route notification selection back to the
  correct workspace session while highlighting its VS Code window (#51).
- Show each live session's working indicator and green unread-response marker,
  clearing the unread marker after the response is viewed while preserving its
  waiting state (#109).
- Show a waiting-session badge on the Claude Workspaces panel tab that counts
  every live session waiting for input (#113).
- Choose **Close Session** from a live tab's context menu without first
  activating that session (#107).
- Add an assignable **Show Claude Workspaces** command for the Command Palette
  and Keyboard Shortcuts editor without reserving a default shortcut (#108).
- Provide **Capture Activity Diagnostics**, default off, for activity indicator
  reports. Capture records only event metadata and hashed IDs, stops after 256
  events or five minutes, and changes no settings. Run the command again to stop,
  including after the workspace becomes ineligible (#143).

### Fixed

- Preserve saved default-root selections and directed imports when upgrading
  from Marketplace 0.8.0, convert schema-v2 settings to schema v1, and discard
  the removed automatic-import preference (#155).
- Clear a session's waiting state and the aggregate panel badge immediately
  after its next prompt is submitted, without waiting for a later hook signal
  (#133).
- Clear stale waiting-session badge state as soon as work resumes, while
  ignoring background-agent stop signals that do not mean the parent session
  is waiting for input (#138).
- Route native Windows toast selections through the existing owning VS Code
  window without opening a new empty window, and ignore stale selections after
  their session or owner window closes (#137).
- Keep the session working indicator visible while background subagents remain
  active after the parent response ends. Track concurrent agents independently,
  preserve genuine input waits, and clear the indicator when work finishes (#143).
- Retry transient attention-signal file I/O failures before reporting a delivery
  error, reducing lost background-agent stop signals (#143).
- Confirm completion through a bundled reporter so blocking stop hooks keep
  their agents working. Background tracking requires Claude Code 2.1.287 or later
  and an admitted mod; unavailable reporters produce an explicit warning (#143).

### Installation

After the `v0.8.1` publication workflow succeeds, install or switch to the
Marketplace stable channel, then reload VS Code so the running extension host
loads the update. New feature development continues on `prerelease/0.9.x`.

## [0.8.0] - 2026-10-08

The GitHub release and tag were withdrawn under the maintainer's one-time
exception (#155). These notes record the withdrawn release's original contents.

Claude Workspaces 0.8.0 promotes the completed 0.7.x development line to the
Marketplace stable channel for Windows x64 and VS Code 1.120.0 or later.

### Added

- Automatically include the effective default workspace root in sessions started
  from other folders, with an opt-out in Configure Workspace. New configurations
  default to enabled; existing configurations migrate with the option disabled
  and directed imports preserved (#26).

- Choose a left or right session action sidebar, with actions at the top and
  an independently scrolling resumable-session list below. Collapsed buttons
  show action names on hover; a preference controls whether new Sessions views
  start expanded or collapsed (#114).

- Emit one native Windows notification when an unfocused managed session enters
  a waiting-for-input stage, then route notification selection back to the
  correct workspace session while highlighting its VS Code window (#51).
- Show each live session's working indicator and green unread-response marker,
  clearing the unread marker after the response is viewed while preserving its
  waiting state (#109).
- Show a waiting-session badge on the Claude Workspaces panel tab that counts
  every live session waiting for input (#113).
- Choose **Close Session** from a live tab's context menu without first
  activating that session (#107).
- Add an assignable **Show Claude Workspaces** command for the Command Palette
  and Keyboard Shortcuts editor without reserving a default shortcut (#108).
- Provide **Capture Activity Diagnostics**, default off, for activity indicator
  reports. Capture records only event metadata and hashed IDs, stops after 256
  events or five minutes, and changes no settings. Run the command again to stop,
  including after the workspace becomes ineligible (#143).

### Fixed

- Reuse one capability result per executable throughout each new, resumed, or
  restarted launch, including failed checks, while allowing the next launch to
  retry (#152).
- Classify malformed hook JSON as invalid payload without writing signals,
  leaking input content, or incorrectly reporting a file-write failure (#152).
- Refresh Windows notification identity to the current extension helper through
  a staged shortcut installation. Commit the shared shortcut only after success;
  preserve working shortcuts on installation failure and avoid removing another
  window's replacement during cleanup (#152).

- Clear a session's waiting state and the aggregate panel badge immediately
  after its next prompt is submitted, without waiting for a later hook signal
  (#133).
- Clear stale waiting-session badge state as soon as work resumes, while
  ignoring background-agent stop signals that do not mean the parent session
  is waiting for input (#138).
- Route native Windows toast selections through the existing owning VS Code
  window without opening a new empty window, and ignore stale selections after
  their session or owner window closes (#137).
- Keep the session working indicator visible while background subagents remain
  active after the parent response ends. Track concurrent agents independently,
  preserve genuine input waits, and clear the indicator when work finishes (#143).
- Retry transient attention-signal file I/O failures before reporting a delivery
  error, reducing lost background-agent stop signals (#143).
- Confirm completion through a bundled reporter so blocking stop hooks keep
  their agents working. Background tracking requires Claude Code 2.1.287 or later
  and an admitted mod; unavailable reporters produce an explicit warning (#143).

### Changed

- Document the upstream Claude Code IDE integration's Terminal panel-switch
  limitation and the loss of IDE features when disconnecting that integration
  (#28).

### Installation

After the `v0.8.0` publication workflow succeeds, install or switch to the
Marketplace stable channel, then reload VS Code so the running extension host
loads the update. New feature development continues in the 0.9.x pre-release
line after stable publication.

### Known limitations

- Claude Code's IDE integration can switch to the Terminal panel during a diff
  request. Disabling the integration avoids that behavior but removes its IDE
  features; retaining the integration retains this upstream limitation (#28).
- Notification selection highlights the owning window's taskbar entry; Windows
  does not reliably permit the extension to force that window to the foreground
  (#51).

## [0.7.2] - 2026-10-04

Claude Workspaces 0.7.2 targets the Marketplace pre-release channel for Windows
x64. Version 0.6.0 remains on the stable channel.

### Added

- Retain **Capture Activity Diagnostics**, default off, for activity indicator
  reports. Capture records only event metadata and hashed IDs, stops after 256
  events or five minutes, and changes no settings. Run the command again to stop,
  including after the workspace becomes ineligible (#143).

### Fixed

- Keep the session working indicator visible while background subagents remain
  active after the parent response ends. Track concurrent agents independently,
  preserve genuine input waits, and clear the indicator when work finishes (#143).
- Retry transient attention-signal file I/O failures before reporting a delivery
  error, reducing lost background-agent stop signals (#143).
- Confirm completion through a bundled reporter so blocking stop hooks keep
  their agents working. Background tracking requires Claude Code 2.1.287 or
  later and an admitted mod; unavailable reporters produce an explicit warning.

### Installation

After the `v0.7.2` publication workflow succeeds, install or switch to the
Marketplace pre-release on Windows x64 with VS Code 1.120.0 or later, then reload VS Code
so the running extension host loads the update.

### Validation note

The user could no longer reproduce a reported indicator drop. A stale extension
host remains an unconfirmed explanation; diagnostic capture is available if
the symptom returns.

## [0.7.1] - 2026-09-26

Claude Workspaces 0.7.1 targets the Marketplace pre-release channel for
Windows x64. Version 0.6.0 remains available on the stable channel for VS Code
1.120.0 or later.

### Fixed

- Clear stale waiting-session badge state as soon as work resumes, while
  ignoring background-agent stop signals that do not mean the parent session
  is waiting for input (#138).
- Route native Windows toast selections through the existing owning VS Code
  window without opening a new empty window, and ignore stale selections after
  their session or owner window closes (#137).

### Installation

After the `v0.7.1` publication workflow succeeds, install or switch to the
Marketplace pre-release on Windows x64 with VS Code 1.120.0 or later. Version
0.6.0 remains available on the stable channel.

## [0.7.0] - 2026-09-23

Claude Workspaces 0.7.0 targets the Marketplace pre-release channel for
Windows x64. Version 0.6.0 remains available on the stable channel for VS Code
1.120.0 or later.

### Added

- Emit one native Windows notification when an unfocused managed session enters
  a waiting-for-input stage, then route notification selection back to the
  correct workspace session while highlighting its VS Code window (#51).
- Show each live session's working indicator and green unread-response marker,
  clearing the unread marker after the response is viewed while preserving its
  waiting state (#109).
- Show a waiting-session badge on the Claude Workspaces panel tab that counts
  every live session waiting for input (#113).
- Choose **Close Session** from a live tab's context menu without first
  activating that session (#107).
- Add an assignable **Show Claude Workspaces** command for the Command Palette
  and Keyboard Shortcuts editor without reserving a default shortcut (#108).

### Fixed

- Clear a session's waiting state and the aggregate panel badge immediately
  after its next prompt is submitted, without waiting for a later hook signal
  (#133).

### Installation

After the `v0.7.0` publication workflow succeeds, install or switch to the
Marketplace pre-release on Windows x64 with VS Code 1.120.0 or later. Version
0.6.0 remains available on the stable channel.

## [0.6.0] - 2026-09-17

Claude Workspaces 0.6.0 targets the Marketplace stable channel for Windows x64.
This release promotes the validated 0.5.2 pre-release without adding product
behavior during the promotion.

### Added

- Add configurable `off`, `error`, `warn`, `info`, `debug`, and `trace`
  diagnostic verbosity levels that apply immediately in the Claude Workspaces
  Output channel, with privacy-safe redaction boundaries (#84).
- Show each live session's immutable launch-root label and starting path
  separately from its added directories, while clarifying that later `cd`
  commands do not change this launch detail (#86).
- Show a relative **Last opened** time for every resumable session, refresh it
  in place, and expose the precise local timestamp in hover and accessible text
  (#87).

### Changed

- Preselect the saved default root and check the saved directed imports when
  reopening workspace configuration, while preserving cancellation and
  first-run behavior (#85).
- Replace the ambiguous “New in Folder…” square glyph with a distinct
  directory icon (#92).

### Fixed

- Preserve terminal input submitted while a new session's PTY is starting and
  add privacy-safe trace diagnostics across input and output delivery (#93).
- Prevent hidden zero-area terminal fits from reflowing scrollback into a
  permanently compressed grid (#94).

### Known Issues

- Issue #56 remains unresolved: intermittent terminal grid artifacts can still
  occur. The 0.5.1 default-renderer experiment produced minimal improvement,
  so 0.5.2 restored the WebGL renderer.

### Installation

After the `v0.6.0` publication workflow succeeds, install or switch to the
Marketplace stable channel on Windows x64 with VS Code 1.120.0 or later.

## [0.5.2] - 2026-09-16

Claude Workspaces 0.5.2 targets the Marketplace pre-release channel for Windows
x64. Version 0.4.0 remains available on the stable channel for VS Code 1.120.0
or later.

### Changed

- 0.5.2 restores the WebGL renderer because the 0.5.1 experiment showed minimal
  benefit. Issue #56 remains unresolved and is not marked fixed by this
  corrective release.

### Installation

After the `v0.5.2` publication workflow succeeds, install or switch to the
Marketplace pre-release on Windows x64 with VS Code 1.120.0 or later. Version
0.4.0 remains available on the stable channel.

## [0.5.1] - 2026-09-14

Claude Workspaces 0.5.1 targets the Marketplace pre-release channel for Windows
x64. Version 0.4.0 remains available on the stable channel for VS Code 1.120.0
or later.

### Fixed

- Use xterm's default renderer for session terminals to avoid intermittent
  glyph corruption during concurrent command output (#56).

### Installation

After the `v0.5.1` publication workflow succeeds, install or switch to the
Marketplace pre-release on Windows x64 with VS Code 1.120.0 or later. Version
0.4.0 remains available on the stable channel.

## [0.5.0] - 2026-09-12

Claude Workspaces 0.5.0 targets the Marketplace pre-release channel for Windows
x64. Version 0.4.0 remains available on the stable channel for VS Code 1.120.0
or later.

### Added

- Add configurable `off`, `error`, `warn`, `info`, `debug`, and `trace`
  diagnostic verbosity levels that apply immediately in the Claude Workspaces
  Output channel, with privacy-safe redaction boundaries (#84).
- Show each live session's immutable launch-root label and starting path
  separately from its added directories, while clarifying that later `cd`
  commands do not change this launch detail (#86).
- Show a relative **Last opened** time for every resumable session, refresh it
  in place, and expose the precise local timestamp in hover and accessible text
  (#87).

### Changed

- Preselect the saved default root and check the saved directed imports when
  reopening workspace configuration, while preserving cancellation and
  first-run behavior (#85).
- Replace the ambiguous “New in Folder…” square glyph with a distinct
  directory icon (#92).

### Fixed

- Preserve terminal input submitted while a new session's PTY is starting and
  add privacy-safe trace diagnostics across input and output delivery (#93).
- Prevent hidden zero-area terminal fits from reflowing scrollback into a
  permanently compressed grid (#94).

### Installation

After the `v0.5.0` publication workflow succeeds, install or switch to the
Marketplace pre-release on Windows x64 with VS Code 1.120.0 or later. Version
0.4.0 remains available on the stable channel.

## [0.4.0] - 2026-09-10

Claude Workspaces 0.4.0 targets the Marketplace stable channel for Windows x64.
This release promotes the validated 0.3.1 pre-release without adding product
behavior during the promotion.

### Added

- Resume supported Claude sessions and recover from unexpected session exits.
  (#27)
- Propagate live workspace-root renames to active session labels (#37).
- Show richer session details, including the exact `--add-dir` paths used at
  launch (#38).
- Open HTTP and HTTPS links in session output through VS Code (#52).
- Reuse available root-local terminal ordinals after sessions close (#53).
- Provide New Session and related actions from the collapsible session sidebar
  (#54).
- Restore reliable multiline paste behavior in the embedded terminal (#55).
- Forget individual saved sessions directly from the resume-list context menu
  without attempting a resume first (#73).
- Show the full Claude session ID in each resume entry to distinguish duplicate
  default names (#77).

### Fixed

- Hide resume entries with no saved conversation, including sessions closed
  without a prompt, while preserving their metadata (#77).
- Match the embedded terminal background to the VS Code theme when no explicit
  terminal background is provided (#70).
- Use neutral session-action controls in dark themes while retaining primary
  controls in light themes (#71).
- Keep the workspace area filling the panel when no live sessions are open
  (#72).
- Keep the Claude Workspaces panel mounted while another bottom-panel tab is
  selected, and restore state if VS Code recreates the renderer document (#81).

### Installation

After the `v0.4.0` publication workflow succeeds, install or switch to the
Marketplace stable channel on Windows x64 with VS Code 1.120.0 or later.

## [0.3.1] - 2026-09-09

Claude Workspaces 0.3.1 targets the Marketplace pre-release channel for Windows x64.
Version 0.2.1 targets the stable channel for VS Code 1.120.0 or later.

### Fixed

- Keep the Claude Workspaces panel mounted while another bottom-panel tab is
  selected, and restore state if VS Code recreates the renderer document (#81).

### Installation

After the `v0.3.1` publication workflow succeeds, install or switch to the
Marketplace pre-release on Windows x64 with VS Code 1.120.0 or later. Version
0.2.1 targets the stable channel in its maintenance release.

## [0.3.0] - 2026-09-07

Claude Workspaces 0.3.0 targets the Marketplace pre-release channel for Windows x64.
Version 0.2.0 remains the stable channel for VS Code 1.120.0 or later.

### Added

- Resume supported Claude sessions and recover from unexpected session exits.
  (#27)
- Propagate live workspace-root renames to active session labels (#37).
- Show richer session details, including the exact `--add-dir` paths used at
  launch (#38).
- Open HTTP and HTTPS links in session output through VS Code (#52).
- Reuse available root-local terminal ordinals after sessions close (#53).
- Provide New Session and related actions from the collapsible session sidebar
  (#54).
- Restore reliable multiline paste behavior in the embedded terminal (#55).
- Forget individual saved sessions directly from the resume-list context menu
  without attempting a resume first (#73).

- Show the full Claude session ID in each resume entry to distinguish duplicate
  default names (#77).

### Fixed

- Hide resume entries with no saved conversation, including sessions closed
  without a prompt, while preserving their metadata (#77).
- Match the embedded terminal background to the VS Code theme when no explicit
  terminal background is provided (#70).
- Use neutral session-action controls in dark themes while retaining primary
  controls in light themes (#71).
- Keep the workspace area filling the panel when no live sessions are open
  (#72).

### Installation

After the `v0.3.0` publication workflow succeeds, install or switch to the
Marketplace pre-release on Windows x64 with VS Code 1.120.0 or later. Version
0.2.0 remains available on the stable channel.

## [0.2.0] - 2026-09-05

Claude Workspaces 0.2.0 is the first stable release.

### Added

- Manage separate Claude Code sessions for each root in a saved VS Code
  multi-root workspace.
- Configure an optional default root and directed cross-root imports, with
  each available import passed to Claude as a separate `--add-dir` argument.
- Start, switch, close, retry, and restart managed sessions in the Claude
  Workspaces panel and its embedded terminal.
- Validate launch roots with bounded availability checks and preserve session
  ownership through extension shutdown.
- Add a Marketplace icon and a README feature tour with sanitized product
  screenshots (#46).
- Publish tag-driven stable and pre-release packages with matching GitHub
  releases and SHA-256 checksums (#44).

### Fixed

- Prevent a streamed-output cursor artifact from obscuring terminal text
  (#32).
- Restart a session from its original selected workspace root (#30).
- Prevent repeated Claude intro messages when the session view is re-resolved
  or replaced (#29).
- Prevent non-cooperative availability probes from starving later reachable
  roots while preserving bounded launch planning (#19).

### Installation

This is the first regular Windows x64 release for VS Code 1.120.0 or later.

## [0.1.3] - 2026-09-05

### Fixed

- Prevent repeated Claude intro messages when the session view is re-resolved
  or replaced (#29).
- Prevent non-cooperative availability probes from starving later reachable
  roots while preserving bounded launch planning (#19).

### Installation

This remains a Windows x64 pre-release for VS Code 1.120.0 or later.
