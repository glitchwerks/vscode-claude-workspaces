# Reply Capture installed verification (#215)

**Status: NOT YET RUN.** Reply Capture shipped in 0.13.0 through 0.13.3. No installed result is recorded for any case below. Issue [#291](https://github.com/glitchwerks/vscode-claude-workspaces/issues/291) owns running this procedure and recording the results; do not mark a case passed here without a dated entry in that record. Design record: [docs/designs/215/README.md](../designs/215/README.md). Tracker: [#215](https://github.com/glitchwerks/vscode-claude-workspaces/issues/215).

> Cases marked ✅ in [AUTOMATION.md](AUTOMATION.md#215-companionmd-reply-capture)
> run in CI on Linux (`npm run test:visual`). Only the layout and contrast checks run
> in dark, light and high contrast; the other cases run in dark only.
> The physical clipboard read-back (C02–C08, C16) and C11 remain manual.

## Scope

Verify, on an installed build, that the panel captures the last assistant reply of a managed session and copies commands, code and file/folder paths exactly, with the full explanation visible. The native Claude Code CLI stays responsible for questions, permissions and interruption. Run, Run again, direct answers and permissions, streaming and executed-tool capture are not built and are not tested.

Offline coverage already exists in the unit suite (`test/unit/savedReply.test.ts`, `test/unit/companionContent.test.ts`). Those tests use an injected clipboard and establish the requested text, not the physical system clipboard. This procedure is the physical-clipboard and installed-hook check.

## Prerequisites

Record these in the results header; no secrets.

- Extension version installed from a VSIX or marketplace build (0.13.x), VS Code version, and `claude --version`.
- Local Windows VS Code only. Capture is disabled on non-Windows and in remote windows (`src/attention/attentionChannel.ts`), so a non-Windows or remote run should show the unavailable notice, not a reply.
- Claude Code 2.1.47 or later (`src/companion/stopReplyPreparation.ts`, `supportsStopReplyVersion`). With an older version the panel should show "Automatic capture is unavailable for this launch."
- An existing subscription login. Confirm no separate API key is needed.
- A managed session started by the extension (the hook is injected only for owned `--settings` launches).
- A synthetic prompt that makes the model reply with: a short fenced shell command, a command wider than the panel, a multiline command with continuations and quotes, a generic code block, a path with spaces or Unicode in backticks, a clear path in prose, and an ambiguous unquoted path with trailing punctuation.

Read back the clipboard after every Copy by pasting into a scratch editor and comparing code points and line breaks. Report any platform newline conversion explicitly; do not claim literal identity after normalizing.

## Cases

Open **Reply capture** on the right of the bottom bar after the model finishes a reply (see [user guide](../user-guide.md#copy-from-a-claude-reply)).

| ID | Case | Expected |
|---|---|---|
| C01 | Automatic capture after a completed reply | Heading "Last captured reply" with the full reply, Markdown readable. |
| C02 | Short fenced command, Copy | Clipboard equals the source slice of the command body: no fence markers, no appended newline. |
| C03 | Command wider than the panel, Copy | Display wrapping adds no characters to the clipboard value. |
| C04 | Multiline command with continuations, pipes, quotes, Unicode | Line breaks, indentation, quoting and escapes preserved. |
| C05 | Generic code block | A "Code in reply" Copy; no "executed" label anywhere. A reply saying "I ran" does not change labels. |
| C06 | Clear path in backticks or quotes, and in prose | **Copy path** puts exactly the path on the clipboard, without backticks, quotes or punctuation. |
| C07 | Path with spaces, Unicode or emoji, bounded by backticks | Complete value, not split at spaces or surrogate pairs. |
| C08 | Ambiguous path (unquoted with trailing punctuation, line suffix, unmatched quote) | **Review path** opens an editable dialog with the exact candidate. Edit then Copy puts the edited text on the clipboard. Cancel leaves the clipboard unchanged. |
| C09 | URLs, plain words, and paths inside a command/code block | No path button added. |
| C10 | Several commands or repeated identical text | Each action copies its own target. |
| C11 | Raw toggle | **Raw** (or **Respond in terminal**) returns to the same native session with input and output preserved. Questions, permission prompts and Escape work natively. |
| C12 | Manual import | Run `/copy` in the CLI, choose **Import copied reply**. The reply is titled "Imported reply — unverified". Empty or oversize clipboard shows a visible message and keeps the previous reply. |
| C13 | Capture gap or disabled capture | With capture unavailable (older CLI, non-Windows or remote), the panel shows the unavailable notice and Raw and manual import still work. |
| C14 | Stale-session rejection | Switch to a second session, then close or replace the first. The second session never shows the first session's reply. A request that is rejected before it starts (for example a Copy for a reply id that is no longer the current reply, while the panel is still addressed to the current session) shows "The selected reply changed. Use the current reply." and writes nothing. A request already in flight when the session switches has its result discarded: it installs no reply for the new session, and a deferred import never installs a reply after selection changed away and back. An in-flight clipboard write is not cancelled and may still land; no feedback is expected in the newly selected session. Requests addressed to a document or session that is no longer current are dropped without feedback. |
| C15 | Link handling | Select a bare HTTP(S) link and a Markdown link in the current reply. VS Code opens the intended URL with query and fragment intact. HTML-like text renders inertly. ([#260](https://github.com/glitchwerks/vscode-claude-workspaces/issues/260)) |
| C16 | Clipboard read-back summary | For C02 to C08, record actual pasted value versus expected, including newline convention. |
| C17 | Keyboard and command access | **Pending [#289](https://github.com/glitchwerks/vscode-claude-workspaces/issues/289).** Reply-panel open, Copy and Review reachability by keyboard and any command-palette entry are not specified until that issue lands. Do not run or pass this case before then. |

No command has to be executed to validate a Copy button.

Not tested because the code no longer exists (removed in PR #295, issue #292): private-file capture channel lifecycle, delayed-write, host-crash, capacity-saturation and worker-quiescence trials, and C4 executed-command provenance. Their history is in [the design record](../designs/215/README.md).

## Results (template)

Copy this table into the #291 record per run. Status values: NOT YET RUN, PASS, FAIL, N/A. Every row below is NOT YET RUN.

| Field | Value |
|---|---|
| Date and tester | NOT YET RUN |
| Extension / VS Code / Claude CLI versions | NOT YET RUN |
| Platform and window type | NOT YET RUN |
| Auth kind (subscription, no secrets) | NOT YET RUN |

| ID | Status | Expected clipboard | Actual clipboard | Notes |
|---|---|---|---|---|
| C01 | NOT YET RUN | | | |
| C02 | NOT YET RUN | | | |
| C03 | NOT YET RUN | | | |
| C04 | NOT YET RUN | | | |
| C05 | NOT YET RUN | | | |
| C06 | NOT YET RUN | | | |
| C07 | NOT YET RUN | | | |
| C08 | NOT YET RUN | | | |
| C09 | NOT YET RUN | | | |
| C10 | NOT YET RUN | | | |
| C11 | NOT YET RUN | | | |
| C12 | NOT YET RUN | | | |
| C13 | NOT YET RUN | | | |
| C14 | NOT YET RUN | | | |
| C15 | NOT YET RUN | | | |
| C16 | NOT YET RUN | | | |
| C17 | NOT YET RUN (blocked on #289) | | | |

## Evidence sources

- Claude Code 2.1.47 added `last_assistant_message` to Stop input: [release notes](https://github.com/anthropics/claude-code/releases/tag/v2.1.47), [Stop input](https://code.claude.com/docs/en/hooks#stop) (fetched 2026-11-19; not re-fetched for this revision).
- The user guide cites an installed smoke receipt in [#225](https://github.com/glitchwerks/vscode-claude-workspaces/issues/225). unverified: its contents were not re-read for this revision and it is not a #291 result.
- Path vectors P01-P29 in [path-copy-cases.json](../designs/215/implementation/evidence/path-copy-cases.json) are authored expectations and can seed C06 to C09.
- The old private-file qualification guide is preserved at [c6c07c9](https://github.com/glitchwerks/vscode-claude-workspaces/blob/c6c07c9d59d954290b36f371e78f5ab12a2284de/docs/manual-verification/215-companion.md). Its results do not qualify this build.
