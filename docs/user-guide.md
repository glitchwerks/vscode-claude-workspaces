# Claude Workspaces user guide

Stable **0.14.0** is published from the validated 0.13.4 prerelease.
This guide covers its shipped session, prompt-composer and diagnostic features.
The **0.15.x** line (#308) is now the active development line; it has no published
build yet. The latest testing prerelease remains 0.13.4 (0.13.x).
Remaining physical and reliability acceptance is tracked in
[#215](https://github.com/glitchwerks/vscode-claude-workspaces/issues/215);
the previous stable 0.12.0 publication receipt remains in [#217](https://github.com/glitchwerks/vscode-claude-workspaces/issues/217#issuecomment-6673727185).

[Back to the feature overview](../README.md)

## Contents

- [Getting started](#getting-started)
- [Workspace configuration and settings](#configuration)
- [Activity and notifications](#waiting-session-notifications)
- [Commands and sessions](#commands-and-sessions)
- [Prompt composer](#prompt-composer)
- [Limitations](#v1-limitations)
- [Troubleshooting](#troubleshooting)
- [Diagnostic logging](#diagnostic-logging)

## Getting started

1. Install the extension using the [README instructions](../README.md#install).
2. Open a saved multi-root `.code-workspace` file. Folder windows and untitled
   workspaces do not activate the extension.
3. Run **Claude Workspaces: Show Claude Workspaces** in the Command Palette.
4. Use **Configure Workspace…** to choose a default folder and cross-folder imports.
5. Choose **New Session** for the default folder or **New in Folder** for another root.

Requirements: Windows x64, VS Code 1.128.0 or later, and Claude Code available on
the extension host’s PATH or configured with `claudeWorkspaces.claudeExecutable`.

## Configuration

Claude Workspaces stores its configuration in VS Code's workspace-local extension
state, separate from the `.code-workspace` file. The setup dialog opens on first
use. If you cancel initial setup, sessions use the first available workspace
folder by default and cross-folder imports are disabled.

After setup, Claude Workspaces uses the current folder list as folders are added,
removed, or reordered. These folder changes never reopen setup on their own
(this is intentional). Open **Configure Workspace…** to review or change saved
rules. **Cancel** discards edits to an existing configuration. An interrupted
setup from an earlier version may prompt you to confirm its suggested automatic
default-folder import. If you dismiss that confirmation it is asked again after the
window reloads.

Hiding the Claude Workspaces panel keeps an open configuration editor
and its unsaved draft; the editor is restored when the panel is shown again. A
session launch requested while the editor is open waits (queued) until you save or
cancel the editor, then proceeds.

For Claude Code installations that support UUID-backed sessions, the same
workspace-local extension state stores resumable-session metadata: the Claude
session UUID, display name, original root identity, root label and path, creation
time, and last-launch time. Claude Workspaces does not copy or store Claude's
transcript contents.

`claudeWorkspaces.claudeExecutable` is an optional string setting for a Claude
executable path or command. Leave it unset to use `claude` from the extension
host's `PATH`.

Use VS Code's Panel Position controls to move the Sessions view between the
bottom and either side. Live tabs share a row with the header actions.
**Sessions** appears when the live tabs cannot all fit and lists every live
session. The active tab stays in the header when there is room for it.
**Launch details** opens a popup with the active session's startup directory
and exact `--add-dir` paths. The former sidebar preferences and launch-details startup
expansion preference are deprecated.

### Waiting-session notifications

Native waiting-session notifications are available only from a local Windows x64
extension host; remote extension hosts are an explicit no-op. A notification is
raised only when an unfocused VS Code window receives a `permission_prompt`,
`agent_needs_input`, or `elicitation_dialog` hook event. `idle_prompt` moves a
session to idle when no subagent remains active. Confirmed response completion
moves it to waiting once background subagents have finished; neither event
notifies. A stage
opened while its window is focused is already seen, so losing focus later does
not fire a notification.

In the live session tabs, a blue-ring working indicator means Claude is working;
it remains visible while background subagents run after the parent response ends.
It clears after the last subagent finishes unless the parent is still working.
A genuine permission or input request takes precedence over background activity.
A green dot means a completed response has not been viewed. Selecting that live
tab in the visible panel clears the unread response dot but leaves the session
waiting. Selected, starting, and closing styles remain independent from both
activity indicators.

Attention hooks attempt delivery up to three times on transient file I/O
failures. In stable 0.10.0, a lost completion signal can leave the working
indicator visible until the session closes.

**Completion recovery.** The admitted completion reporter
also retries a confirmed subagent completion after five seconds. If that retry's
writer fails, it permits two
further attempts after 15 and 30 seconds. These are scheduling intervals;
delivery can take longer. A delayed retry cannot finish a newer tracked run of
the same agent. Parent completions are not retried, preserving unread-response
behavior.

Recovery retains at most 256 active or pending child records and publishes one
retry at a time. Additional concurrent agents use ordinary paired completion
tracking. Retries run independently of the original completion hook; they do
not infer completion from elapsed time or agent inventory. Worker exit/reload,
missed hook dispatch, unavailable timers, or continued channel failure can
still leave the working indicator visible until the session closes. Delivery
errors remain visible in Claude.

If the reporter's timer API fails, that worker stops scheduling recovery
retries until it reloads. Ordinary completion delivery continues; a failed
cancellation cannot accumulate replacement timers.

Background-agent activity tracking requires **Claude Code 2.1.287 or later** and
an admitted completion reporter. Claude Workspaces adds its bundled reporter
with `--plugin-dir`, preserving existing plugins and settings. It tracks starts
and confirmed `turn.complete` events together; a blocking `SubagentStop` or
`Stop` hook does not confirm completion.

Older CLIs can still run ordinary sessions and supported input notifications.
When the reporter is unavailable, the extension warns and disables background
tracking. Safe mode, `disableAllHooks`, organization policy, or Anthropic's
remote rollout can prevent reporter loading even on a newer CLI. If all hooks
are disabled, no activity metadata is available. Anthropic documents that a
remote rollout refusal cannot be enabled by a local setting in its
[mod availability troubleshooting guide](https://code.claude.com/docs/en/plugins/mods/troubleshoot#check-whether-mods-can-load).

**Managed Claude Code.** Claude Code can load `workspaces-attention` as an
inline plugin while its built-in guard skips `classic.SessionStart` and
`classic.SubagentStart`. Check the plugin’s Details in `/plugin` for the
skipped events and `/status` for the settings sources in the affected session.
[Skipped hooks](https://code.claude.com/docs/en/plugins/mods/admin#know-which-hooks-of-a-users-mod-dont-run) ·
[Managed settings sources](https://code.claude.com/docs/en/managed-settings#read-the-source-in-status)

- When `classic.SubagentStart` is skipped, the panel lacks the start signal
  needed to count those background agents or match their completions. The
  input-wait notification can still work if Claude Code admits its separate
  notification hook.
- A fresh process can start the Prompt Editor’s native bridge through
  `session.start`. Within a running Claude process, refreshing the bridge for
  the same conversation ID depends on `classic.SessionStart`. If `/clear` or
  `/resume` changes the ID, use the terminal or start a fresh managed process by
  launching or resuming from Claude Workspaces.
  [Claude Code session hooks](https://code.claude.com/docs/en/plugins/mods/reference#session)

If your organization needs these hooks, ask its Claude Code administrator
whether they can review the plugin for an organization-owned deployment.
[Organization-owned mods](https://code.claude.com/docs/en/plugins/mods/admin#install-your-organizations-mods-and-set-the-order)

Session tabs show the number of active Claude subagents alongside the working marker.
A parent waiting for input can still show active agents; its waiting state does not
mean those agents have finished. Background shell jobs remain separate.

The Claude Workspaces panel tab badge counts every live session waiting for input,
including responses that have already been viewed. It disappears when no live
session is waiting.

The toast names the workspace and managed session. Selecting it reveals the
Claude Workspaces panel in the existing owner window and activates the
correlated live session and requests focus for its terminal input without
opening another VS Code window. On Windows, the
extension also asks VS Code to focus that existing window. The owning VS Code
taskbar entry may highlight or flash; native notifications cannot
guarantee programmatic foreground activation. Selecting a stale toast after its
session or owner window closes is a no-op and does not open an empty window.
Enhanced foreground and keyboard activation is tracked separately in
[#176](https://github.com/glitchwerks/vscode-claude-workspaces/issues/176).

The extension keeps native callback handlers running while selectable
notifications remain, including after the banner fades. Closing or exiting a
managed session cancels its pending callbacks and immediately stops owned
helpers if no live callbacks remain. Other live-session callbacks retain their
seven-day expiry, and extension shutdown also stops owned helpers.

`claudeWorkspaces.waitingSessionNotifications` defaults to `true` and controls
native Windows notifications. Its value is read for each newly opened waiting
stage, so a setting change applies without reloading VS Code. Disabling it does
not disable hook ingestion or session activity tracking. Waiting detection also
requires a Claude Code version that supports `--settings` and preserves the
extension's routing variables in hook processes. On validated Claude Code
2.1.307, `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` retained those variables and
notifications continued working. Enabling credential scrubbing alone does not
establish a missing-routing failure. If a wrapper or policy removes the routing
variables, `UserPromptSubmit` reports a non-blocking hook error containing
`Claude Workspaces attention hook failed: Attention channel environment is
unavailable.` No Claude Workspaces Output diagnostic is expected for that
failure; `Notification` ignores hook stderr. See the
[env-scrub runbook](https://github.com/glitchwerks/vscode-claude-workspaces/blob/2b03d562b13eb6fa572f9b8f76d6de1d400573b0/docs/manual-verification/waiting-session-notifications.md#env-scrub-diagnostic).

## Commands and sessions

Use **New Session** or open **Actions** for New in Folder, Rename Session,
Close Session, Restart Fresh, Previous Session, Next Session, and Resume Session.
**Configure** opens the workspace configuration flow. The corresponding
commands are available from the Command Palette.

Closing a managed session terminates its Claude process. Conversations appear
in the resume list once their process closes. Opening and closing a session
without sending a prompt does not create a saved conversation. Retry and
Restart Fresh resolve the current workspace configuration before launching.

Run **Claude Workspaces: Show Claude Workspaces** from the Command Palette to
reveal the panel and focus its Sessions view. The command has no default
shortcut. To assign one, open **Preferences: Open Keyboard Shortcuts**, search
for **Show Claude Workspaces**, and choose your preferred key combination.

Right-click a session tab and choose **Rename Session…** to give that live
session a custom display name. Choose **Close Session** to close that specific live
session. The menu is also available with `Shift+F10` or the Menu key while the tab
is focused. Renames are saved for UUID-backed sessions and reused when those
sessions resume. Restart Fresh creates a separate new session with the normal
generated name.

Open **Actions → Resume Session…** to reopen a saved conversation in its original
workspace root. Search by session name, folder label, or full launch path. The
search stays visible while the results scroll. Rows show the session name, full
launch path, and **Last opened** time, with the most recently opened session
first. Hover over the time to see its exact timestamp in your local timezone.

Select a row to resume. Claude Workspaces checks the recorded root and resolves
the current executable, imports, and filesystem availability. The list hides
conversations that already have a live session.

Click the row’s **×** and confirm **Forget and Delete** to permanently delete
its local Claude transcript and remove the saved entry, editor draft, and recent
prompts. Close the session in any other window or terminal before confirming.
An interrupted cleanup stays in the list as **Finish forgetting** so you can retry.
A transcript stored in a previous Claude profile can still be forgotten from
the list. If Claude Workspaces asks you to locate the transcript, choose the
Claude configuration folder that contains it. Verify the folder shown in the
confirmation before choosing **Forget and Delete**. If the folder is temporarily
unavailable, reconnect it and retry.

**Forget Session** is also available from failed-resume notifications. If the
saved root is missing or has changed, the notification also offers **Start New**
and **Configure Workspace…**. If Claude rejects a stale session, it instead
offers **Start New** and **Open Logs**. Dismissing either notification keeps the
saved metadata.

HTTP and HTTPS links in session output can be opened through VS Code with
Ctrl+click on Windows/Linux or Cmd+click on macOS. A regular click remains
available for terminal text selection.

Open **Configure Workspace…** from the Claude Workspaces panel or the Command
Palette. The dialog shows your saved default folder and imports in one place.

- **Default folder** selects a specific folder or uses the first available
  workspace folder. **Automatically include the default folder** shares that
  folder with sessions started in the other folders. When the configured default
  is unavailable, the rule follows the first available folder.
- **Include in every other folder** is a searchable checklist. If you check
  `docs`, sessions started in any other workspace folder import `docs`
  automatically, including folders you add later.
- **Session imports** shows each session folder's automatic and manual import
  counts. Expand a folder and toggle individual imports to edit its manual
  selections. An import that is both automatic and manual stays selected if you
  turn off the automatic rule.
- **Clear imports** clears the expanded folder's manual selections. Automatic
  imports follow the settings above. **Clear all folders’ imports** clears every
  manual selection, every shared-folder selection, and the automatic default
  rule. Your default folder selection is preserved.

Choose **Save changes** to apply the draft or **Cancel** to discard it. Existing
saved configurations retain their defaults and manual selections. Each launch
adds one `--add-dir` argument per available import, skipping the session folder
itself and combining duplicate selections.

## Prompt composer

The 0.12.0 candidate includes the embedded prompt editor below the active terminal
and the fixes published in 0.11.3 (PR #213).
Physical keyboard, layout, and native queue-display acceptance remain open under
[#145](https://github.com/glitchwerks/vscode-claude-workspaces/issues/145).
Open **Prompt editor** on the left of the bottom bar. **Reply capture** on the
right uses the same pane. Select the active control again to close it. Drag the
divider to resize the pane. Both dock positions use the workspace's saved size.
**Expand** temporarily gives the prompt editor more room. **Hide** returns focus
to the terminal.

Showing or expanding an
empty editor moves the current Claude prompt into it on supported sessions:
the editor saves the captured text before clearing the matching native source.
Moving the caret or selecting the imported text keeps the transfer valid; changing
the text still cancels pending clear preparation.
Existing editor drafts are preserved. If native text changes or clearing is
unavailable, the editor keeps the imported copy and asks you to review the terminal.
A failed save keeps Claude’s source intact. This transfer never submits a prompt.
If Claude exposes a paste marker such as `[Pasted text #1 +3 lines]`, the
transfer keeps the original in Claude. Paste the original text directly into
Prompt Editor when you need to edit it there.

The divider follows pointer movement continuously and saves its final position
when released. Late save replies cannot move a newer drag backward. Arrow keys
resize by five percentage points; Home and End select the split limits.

Enter inserts a new line. The default composer bindings are Ctrl+Enter to send
and Ctrl+G to hide/show in the Sessions view. Find, Replace, Undo and Redo use
Ctrl+F, Ctrl+H, Ctrl+Z and Ctrl+Y while the composer has focus. **Shortcuts** opens
VS Code's Keyboard Shortcuts editor filtered to composer commands; bindings can
be changed there, including chords. Picker input and IME composition must finish
before sending. Direct terminal input remains available.

Typing restarts a one-second autosave timer, so ordinary draft persistence waits
for an idle pause. Switching sessions, hiding the editor, closing or sending
flushes pending changes; importing native input still saves before clearing it.

Each UUID-backed Claude session keeps its unsent text and selection in
workspace-local extension storage, separately from Claude's transcripts. Tab
switches, normal closes and restart/resume restore the last successfully saved
draft. **Saved** means storage acknowledged the write. Failed or oversized drafts
remain visible, but are not promised after restarting VS Code; the durable limit
is 1 MiB of UTF-8 text. Closing retains drafts. **Forget Session** removes the
session's saved metadata, draft and recent prompts. Saved drafts without an
eligible conversation appear under **Actions → Restore Draft…**.
**Restore draft** opens a fresh session at the original, still-valid root and
transfers the draft into the prompt editor for review. A changed or missing root leaves the source text intact.

When `/clear` starts a new conversation in the same tab, the editor copies
unsent text and selection into the new draft if it is untouched. The earlier
conversation keeps its original draft as a backup. Use
**Actions → Restore Draft…** if that conversation is no longer eligible to resume.

Automatic sending requires a local Windows host, UUID-backed session, admitted
native hooks, and Claude CLI **2.1.299 or later**. Existing terminal/activity support
keeps its 2.1.287 minimum. Older identified sessions can still edit and save;
sessions without a UUID show an unavailable composer. Sending uses Claude's native
queue and its existing queue display. Existing terminal draft text or an active
dialog blocks automatic sending. The editor clears only the unchanged revision
that Claude accepts. Unconfirmed delivery retains the draft and never retries
automatically: inspect the native queue before explicitly clicking Send again or
editing the text.

**Skills / commands** searches the live session's effective catalog. Selecting an
item inserts its exact invocation without running it; stars are workspace
favorites. **@ File** offers at most 100 results from the session's launch root and
added directories, honoring workspace file exclusions and rejecting paths that
escape those roots. It inserts a quoted reference and does not upload file bytes.
**Recent** keeps only accepted composer prompts (up to 20 prompts and 256 KiB per
session), with explicit Replace/Append recall. **Preview** renders basic Markdown
from the unchanged draft; raw HTML, executable links and image loading are disabled.

Typing a slash at a word boundary anywhere outside Markdown code offers matching
native invocations, including later lines. Highlighting and suggestions do not
change Claude’s native command-execution rules.
Typing `@` at a file-reference position opens an inline workspace-file search
that accepts typing while results load. The **@ File** button opens the VS Code
file picker. Choosing a file replaces the marker or selected draft text.
Tab or Enter accepts a selected suggestion; Enter otherwise inserts a newline.
Tab without a selected suggestion indents the draft; Shift+Tab removes indentation.
Press Escape, then Tab to move focus out of the editor. Sending is
suppressed during suggestion selection or IME composition. The searchable browser
remains available as a reference. Long results show ellipsis; hover or focus to
read the full text. Expand changes to Collapse while expanded.

Command discovery retries automatically while Claude starts, with at most six
attempts and increasing delays. If commands remain unavailable, use **Refresh**
in **Skills / commands**. These retries only read the command catalog; prompt
submission is never retried automatically.

Recognized invocations are colored; explicit @file references use a distinct theme
color and semibold emphasis. Wavy underlines
flag confirmed unknown commands or missing files without blocking save or send.
Checks are limited to 100 references and the session's permitted roots. Quoted
paths with spaces are supported; unavailable catalogs, inaccessible paths and
unfinished tokens are not presented as confirmed invalid references.

Shortcut scope follows focus into and out of the Sessions view. Its terminal
forwards the default Ctrl+G gesture to VS Code for hide/show; Ctrl+Enter sends
when the prompt editor has focus and suggestions are closed.
Shortcuts remain owned by VS Code, including custom bindings and chords. To
inspect a conflict, open **Shortcuts**, right-click a binding and choose **Show
Same Keybindings**. **Developer: Toggle Keyboard Shortcuts Troubleshooting** logs
which command VS Code invokes. Automatic winning-binding detection and forced
capture of arbitrary customized shortcuts remain unavailable; no separate local
keymap is installed (#204, #205).

## V1 limitations

V1 is session-oriented rather than a general terminal or a Claude conversation
client. It does not reconnect to a still-running process, adopt externally
launched Claude sessions, run outside a saved workspace, or provide
general-purpose terminal features. Resumption is available only when the
configured Claude executable advertises both `--session-id` and `--resume`;
if either flag is unavailable, or if the capability probe errors or times out,
new sessions still launch normally but do not create resumable metadata.

Claude owns transcript storage and automatic retention, so saved metadata can
outlive the transcript it identifies. Claude Workspaces checks transcripts for
resumability and deletes the selected transcript after you confirm
**Forget and Delete**. See Claude Code's
[session documentation](https://code.claude.com/docs/en/sessions) for the
transcript lifecycle.

Workspace-level `CLAUDE.md` configuration remains future scope. The
composer can browse the live session’s effective skills and command catalog; it
does not configure workspace-level shared skill discovery.

### Copy from a Claude reply

In eligible new and resumed managed sessions, the existing Stop command hook
relays the last assistant message to the copy panel. Choose **Reply capture**
on the right of the bottom bar. The panel labels the reply **Last captured reply**.
New text arrives in the selected session's reply pane.

1. Choose **Copy** beside a command or a clear path.
2. For **Review**, edit the candidate and choose **Copy** to use your edited text.
   **Cancel** leaves the clipboard as it was. After Copy is submitted, **Close**
   dismisses Review while the write finishes.
3. Choose **Raw** or **Respond in terminal** to close the reply pane and focus
   the same native terminal for questions, permissions, and Escape.

Select an HTTP or HTTPS link to open it through VS Code. Reply Capture recognizes
plain URLs and Markdown links in captured and imported replies.

Copy uses the original text, including line breaks and quoting. A path Copy
contains just the path. The panel keeps the last captured reply for each eligible
launch in memory and stops accepting updates when that launch closes or changes.
A gap in hook delivery can leave an earlier reply available to copy. The label
identifies the last text captured by the extension.

Automatic capture targets local Windows VS Code sessions. It requires the
extension’s existing attention hook settings and an observed Claude Code version
of 2.1.47 or later. The relay connects directly to the extension on `127.0.0.1`.
Claude Code uses its configured provider and proxy for its own traffic.
See [the installed smoke receipt in #225](https://github.com/glitchwerks/vscode-claude-workspaces/issues/225)
for the tested extension and CLI versions.
[Claude Code 2.1.47 release notes](https://github.com/anthropics/claude-code/releases/tag/v2.1.47)

If capture is unavailable, copy one completed reply and choose **Import copied
reply**. The panel labels it **Imported reply — unverified**. A manual import
clears when you switch sessions or reload the view. Run remains deferred.
[#215 design](https://github.com/glitchwerks/vscode-claude-workspaces/issues/215) ·
[#225 acceptance plan](https://github.com/glitchwerks/vscode-claude-workspaces/issues/225)

### Claude Code IDE integration can switch panels

When a Claude Workspaces session is connected to the official Claude Code IDE
integration in VS Code, editing an existing file can open a diff and switch the
active panel to the integrated Terminal. The upstream IDE integration reveals
the Terminal after opening the diff; this is not caused by Claude Workspaces'
notification hooks. See the [confirmed reproduction](https://github.com/glitchwerks/vscode-claude-workspaces/issues/28#issuecomment-5787168418).

This is a known limitation when keeping the Claude IDE integration enabled.
Claude Workspaces has no supported way to prevent that upstream panel switch
while preserving the IDE connection. Disabling the connection also removes its
IDE features, so it is not a fix that preserves the integration.

To return, select the **Claude Workspaces** panel or run **Claude Workspaces:
Show Claude Workspaces** from the Command Palette. Intentional navigation to
the Terminal remains available.

## Runtime requirements

- Windows x64
- VS Code 1.128.0 or later
- Claude Code installed and available on the VS Code extension host `PATH`, or
  configured with `claudeWorkspaces.claudeExecutable`

## Troubleshooting

- Save the workspace as a `.code-workspace` file before using the commands or
  panel.
- Verify that `claude` is available on the VS Code extension host `PATH`, or
  set `claudeWorkspaces.claudeExecutable` to the executable path or command.
  Paths containing spaces are supported.
- Use **Configure Workspace…** after workspace roots change or when a launch
  skips unavailable local or network import roots.
- If a saved root was removed, renamed, or moved, choose **Start New** to launch
  from the current default configuration, **Forget Session** to delete its
  local transcript and saved entry, or **Configure Workspace…** to review roots
  and imports.
- If Claude rejects a saved UUID after its transcript was cleaned up, choose
  **Start New**, **Forget Session**, or **Open Logs**. Closing the notification
  leaves the saved metadata unchanged.
- If no **Resume sessions** entries appear, run `claude --help` using the same
  executable configured for the extension and confirm that it lists both
  `--session-id` and `--resume`. A failed or timed-out help probe also skips
  resumable metadata, but it does not block normal new-session launches.
- If Claude exits immediately or fails to start, use the notification's
  **Retry** or **Open Logs** action to inspect the Claude Workspaces output.

### Diagnostic logging

To inspect extension diagnostics, open **View: Output** and select the
**Claude Workspaces** Output channel. Set `claudeWorkspaces.logLevel` to one of
`off`, `error`, `warn`, `info`, `debug`, or `trace`; it defaults to `info`.
`error` shows failures, `warn` adds recoverable conditions, and `info` adds the
normal extension lifecycle. Use `debug` or `trace` to gather more detailed
diagnostics, then return to `info` when finished. Changes apply immediately;
you do not need to reload VS Code or recreate a session.

For a Prompt Editor draft that stays in Claude’s input, set the level to
`trace` before reproducing it with an empty Prompt Editor. Look for the
`composer-draft-import` event. The `save` field shows the save result and
`reason` explains why the
native input was kept or whether the clear was confirmed. For example,
`save: "saved"` with `reason: "dialog-open"` means the draft was saved
and a Claude dialog prevented clearing. This event contains no draft text.
After a successful save, `composer-draft-shortcuts` reports any Claude
Backspace overrides and the default VS Code bindings that this extension
contributes for opening Prompt Editor or for Backspace. Both events include a
session ID. To see which binding VS Code actually dispatches, turn on
[Keyboard Shortcuts Troubleshooting](https://code.visualstudio.com/docs/configure/keybindings#troubleshooting-keyboard-shortcuts)
and press the shortcut with the same pane focused.

The channel never logs Claude prompts, responses, terminal traffic, environment
values, or sensitive carrier arguments.

For an activity indicator problem, run **Claude Workspaces: Capture Activity
Diagnostics** from the Command Palette before reproducing it. The command opens
the Output channel and temporarily records activity events, hashed correlation
IDs, agent counts, and state changes, even when regular logging is off. Run it
again to stop. Capture stops automatically after five minutes or 256 events,
and on extension shutdown; it does not change your settings. Share only lines
marked `"diagnostic":"activity"` from that capture.

For slow typing or display stalls, run **Claude Workspaces: Capture Terminal
Diagnostics**, reproduce the stall, and run the command again to stop. The
Output channel records numeric timing histograms, character counts, queue
pressure and hashed session IDs in one-second windows, even when regular
logging is off. Share lines marked `"diagnostic":"terminal"`; terminal/key
contents, paths and raw session IDs are excluded. Capture is off by default
and ends after 256 aggregate windows or five minutes, on extension shutdown,
or when its renderer document is replaced. No settings are changed.
Manual stop flushes the frontend's final partial window before ending capture.
If the frontend does not acknowledge within one second, capture ends with a
`frontendDrainTimeout` counter; terminal input and output continue while waiting.

Host and frontend clocks stay separate: acknowledgements measure local round
trips, while PTY writes, host action-queue residence, frontend parsing and
render/fit spans have their own metrics. `outputHandlingMs` includes synchronous
host output logging, replay-buffer preparation and posting to the frontend.
Parsing completion does not prove
that a character was painted. Live correlations sample at most ten per second
per direction, retain at most 128 pending records, and expire after 30 seconds.
Background output reserves half the sampling budget for the active session.
At most 16 session aggregates plus global counters are retained per window;
omitted, sampled-out and expired observations are counted. Historical replay
is counted separately and never receives a fresh live-output correlation.
`pendingMessages` observes at most 128 host delivery promises at once; excess
observations increment `dropped` while terminal messages continue normally.
Session removal counts retired frontend samples as omitted. The host recognizes
up to 128 recently retired owned IDs for 30 seconds within the same capture,
so an in-flight window can retain its remaining active-session measurements;
windows naming unknown IDs are rejected.

With `claudeWorkspaces.logLevel` set to `debug`, notification diagnostics also
record launch requests, callback actions and whether they match a pending
notification, panel-focus completion, session activation, window-focus
requests/completion and terminal-focus requests. These records contain no
notification text, workspace path or callback payload. Focus completion records
the VS Code command result; it
does not prove Windows brought that window to the foreground. A terminal-focus
request does not establish that the webview received keyboard focus.
Focus-result diagnostics report only whether the embedded document has focus
and whether its active element is inside the target terminal, immediately and
500 ms after the request. They record no keys or prompt text and do not prove
that terminal input was delivered.
