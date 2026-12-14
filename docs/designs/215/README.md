# #215 Reply Capture (completed-reply copy panel)

**Status: shipped in 0.13.0 through 0.13.3; installed qualification pending.** The panel shows the last assistant reply from a managed Claude Code session and copies commands, code and file/folder paths exactly. Selected direction: [maintainer decision, 2026-11-19](https://github.com/glitchwerks/vscode-claude-workspaces/issues/215#issuecomment-7009882768). Tracker: [#215](https://github.com/glitchwerks/vscode-claude-workspaces/issues/215). Open follow-up: [#289](https://github.com/glitchwerks/vscode-claude-workspaces/issues/289) (keyboard and command access), [#291](https://github.com/glitchwerks/vscode-claude-workspaces/issues/291) (installed qualification and results record), [#293](https://github.com/glitchwerks/vscode-claude-workspaces/issues/293) (this documentation update).

The user-facing description is in [Copy from a Claude reply](../../user-guide.md#copy-from-a-claude-reply). This directory holds the design record.

## What shipped

Each claim cites the code that implements it.

| Behavior | Source |
|---|---|
| Capture is the Claude Code `Stop` hook field `last_assistant_message`, relayed by the existing attention hook script to a loopback HTTP server. The script is PowerShell, so capture is Windows-only. | `media/attention/report-activity.ps1` (`Publish-StopReply`); `src/attention/attentionChannel.ts` (non-win32 returns `disabled`) |
| The server listens on an ephemeral `127.0.0.1` port, accepts `POST /stop` with a per-launch 64-hex bearer token, caps the body at 896 KiB and times out at 2 s. | `src/companion/stopReplyCapture.ts` |
| Port and token reach only the owning launch through two environment variables. Injection requires an owned `--settings` launch and an observed Claude Code version of 2.1.47 or later; otherwise the launch is unchanged. | `src/companion/stopReplyPreparation.ts` (`supportsStopReplyVersion`, `createStopReplyPreparation`) |
| One in-memory reply per launch (at most 16 bindings). Text is retired when the launch closes or changes. A hook call with no usable text records a `gap` and keeps any earlier reply. Sub-agent Stop events (`agent_id` present) are ignored. | `src/companion/stopReplyCapture.ts` (`bind`, `refresh`, `admit`) |
| `SavedReplyController` owns display and copy for the selected launch. Copy uses the original source slice, not rendered text. Import reads the clipboard once. Limits: 128 KiB source, 2 MiB display payload, 32 KiB Review value. | `src/companion/savedReply.ts`; `src/panel/savedReplyProtocol.ts` (`savedReplyLimits`) |
| Command, code and path extraction. Clear paths get **Copy path**; uncertain paths get **Review path**. | `src/companion/companionContent.ts`; [path contract](implementation/path-copy-contract.md) |
| Panel UI: captured reply is titled "Last captured reply"; manual import is titled "Imported reply — unverified". Review is an editable dialog whose Cancel leaves the clipboard unchanged. The Raw button (labelled "Respond in terminal" while a session is waiting) returns to the native terminal. | `src/panel/webview/companion/savedReplyView.ts`, `copyPreview.ts`, `replyContent.ts` |
| Host/webview messages and the display decoder. | `src/panel/savedReplyProtocol.ts`, `src/panel/replyDisplayDecoder.ts` |
| Manual import: the user copies one reply with `/copy` (or selects part of `/export`) and chooses **Import copied reply**. | `src/companion/savedReply.ts` (`import`); [user guide](../../user-guide.md#copy-from-a-claude-reply) |

## Deferred or not built

Run, Run again, C2, direct panel answers and permission controls, streaming, executed-tool capture, transcript history, and capture outside local Windows VS Code. Questions, permissions and Escape stay in the native CLI through Raw. [Decision](https://github.com/glitchwerks/vscode-claude-workspaces/issues/215#issuecomment-7009882768). Keyboard and command access to the panel is pending in #289. No installed results exist yet; #291 owns running the procedure below and recording results.

## File map

Current design record, under `docs/designs/215/`:

| File | Role |
|---|---|
| [implementation/design_draft.md](implementation/design_draft.md) | Design as shipped |
| [implementation/technical_choices.md](implementation/technical_choices.md) | Tradeoffs and what remains unverified |
| [implementation/path-copy-contract.md](implementation/path-copy-contract.md) | Literal path extraction and Review rules (still current) |
| [implementation/documentation-handoff.md](implementation/documentation-handoff.md) | Index of current and historical inputs |
| [implementation/evidence/path-copy-cases.json](implementation/evidence/path-copy-cases.json) | Authored path vectors P01-P29; current expectations, not run results |
| [../../manual-verification/215-companion.md](../../manual-verification/215-companion.md) | Installed verification procedure and results template |

Superseded and historical. They describe the removed private-file capture, C4 execution feed and view protocol, whose code was deleted in PR #295 (commit cdd3664, issue #292). The markdown files carry a supersession banner. They are kept as a record and do not govern the shipped design.

| File | Role |
|---|---|
| [implementation/capture-channel-contract.md](implementation/capture-channel-contract.md) | Private-file capture channel |
| [implementation/capture-provenance-contract.md](implementation/capture-provenance-contract.md) | C4 command-provenance contract |
| [implementation/companion-view-contract.md](implementation/companion-view-contract.md) | Old view/action protocol |
| [implementation/evidence/c4-native-evidence.md](implementation/evidence/c4-native-evidence.md) | Preserved native field evidence |
| `implementation/evidence/c4-adapter-cases.json` | Historical vectors (JSON, no banner possible) |
| `implementation/evidence/capture-channel-cases.json` | Historical vectors (JSON) |
| `implementation/evidence/companion-view-cases.json` | Historical vectors (JSON). `test/fixtures/companion/copy-cases.json` cites its path and commit as provenance text only; no test reads the file |
| `implementation/implementation-inputs.json` | Manifest of the earlier private-file input package |

The previous complete package is preserved at [c6c07c9](https://github.com/glitchwerks/vscode-claude-workspaces/blob/c6c07c9d59d954290b36f371e78f5ab12a2284de/docs/designs/215/README.md). Earlier concept and review history is on the [archive branch](https://github.com/glitchwerks/vscode-claude-workspaces/tree/codex/archive-215-design-history-20261108/docs/designs/215/history).
