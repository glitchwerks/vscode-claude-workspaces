# Reply Capture design (#215)

**Status.** Shipped in 0.13.0 through 0.13.3. Installed qualification is pending in [#291](https://github.com/glitchwerks/vscode-claude-workspaces/issues/291); keyboard and command access is pending in [#289](https://github.com/glitchwerks/vscode-claude-workspaces/issues/289). Selection: [maintainer decision](https://github.com/glitchwerks/vscode-claude-workspaces/issues/215#issuecomment-7009882768). Code citations below were checked against the tree at the time of writing; the [package overview](../README.md) lists them per behavior.

## Overview

Keep the existing subscription-backed Claude Code CLI and native terminal. A read-only panel shows the last assistant message the extension received at a `Stop` event, with readable Markdown, separate command/code blocks and Copy buttons beside paths. Success means copying the intended literal text without selecting wrapped terminal lines.

The panel is a record of captured replies, not a terminal replacement, transcript or tool-execution ledger. Streaming text, intermediate tool activity and interrupted partial replies stay in Raw.

## Goals

| Need | Behavior |
|---|---|
| Subscription CLI | Same native session and login; no separate API key or client. |
| Command copying | Explicit shell commands in blocks with Copy, preserving literal bodies, newlines, indentation, quoting and Unicode. |
| Path copying | Copy just a file/folder path from prose, quotes or inline code. |
| Context | The whole captured message stays visible. |
| Uncertainty | Editable Review for uncertain path boundaries; never silently guess, trim or normalize. |
| Truthful labels | "Command in reply" or "Code in reply". Reply wording never establishes execution. |
| Native access | Raw returns to the same session for questions, permissions and Escape; capture failure leaves the CLI usable. |

## Non-goals

Run, Run again, C2, direct panel answers and permission controls, a live executed-command feed, transcript tailing, partial-reply streaming, model-assisted extraction, automatic execution of copied text, and capture outside local Windows VS Code. No separate Claude process or SDK client replaces the CLI.

## Capture path

1. Claude Code runs the existing attention command hook on `Stop`. `media/attention/report-activity.ps1` reads `last_assistant_message` (`Publish-StopReply`). The script is PowerShell, so capture is Windows-only; `src/attention/attentionChannel.ts` disables the channel for non-win32 platforms and remote windows.
2. The script POSTs a bounded JSON body to `http://127.0.0.1:<port>/stop` with a bearer token, without proxy, redirect or cookies, with a 750 ms deadline. Its failures never change hook output.
3. `src/companion/stopReplyCapture.ts` listens on an ephemeral loopback port. It requires the per-launch 64-hex token, `application/json`, a body of at most 896 KiB and a 2 s timeout. It checks `hook_event_name == "Stop"`, that `session_id` equals the launch's Claude session id, and that `agent_id` is absent. A missing, empty or oversize message records a `gap`.
4. `src/companion/stopReplyPreparation.ts` injects `CLAUDE_WORKSPACES_STOP_REPLY_PORT` and `CLAUDE_WORKSPACES_STOP_REPLY_TOKEN` only for an owned `--settings` launch with an observed stable Claude Code version of 2.1.47 or later. Otherwise inherited bindings are stripped and the launch is unchanged.
5. The store holds one in-memory reply per launch (at most 16 bindings) and retires it when the launch closes or changes. Reply text and token are never written to disk.
6. If automatic capture is unavailable, Raw stays available and the user can import a copied reply.

## Snapshot, Copy and import behavior

- `SavedReplyController` (`src/companion/savedReply.ts`) owns display and copy for the selected launch. Switching selection drops the display; a retired launch clears its captured reply but not a manual import. Older or duplicate capture sequence numbers are ignored.
- Copy uses the original source slice, not rendered text. A Review target copies only the explicitly edited value. Limits (`savedReplyLimits` in `src/panel/savedReplyProtocol.ts`): 128 KiB source, 2 MiB display payload, 32 KiB Review value. Over-limit input is rejected, not truncated.
- Extraction is in `src/companion/companionContent.ts`. Paths follow the [path contract](path-copy-contract.md): clear paths get **Copy path**, uncertain ones **Review path**. No filesystem lookup, expansion or normalization.
- Captured content is titled "Last captured reply"; it identifies the last text the extension received and does not prove the turn is complete. A missing notification may go undetected.
- Manual import reads the clipboard once, is scoped to the selected launch, and is titled "Imported reply — unverified". The user supplies one reply from `/copy` or a selected part of `/export`; the panel does not parse a whole export.
- UI: `src/panel/webview/companion/savedReplyView.ts`, `replyContent.ts`, `copyPreview.ts`. Wire protocol: `src/panel/savedReplyProtocol.ts`, decoder `src/panel/replyDisplayDecoder.ts`. Untrusted text renders inertly; HTTP(S) links open through VS Code ([#260](https://github.com/glitchwerks/vscode-claude-workspaces/issues/260)).
- Gap: whether Copy and Review are reachable by keyboard and command is tracked in #289 and is not claimed here.

## Native controls

The xterm terminal and CLI stay available through the Raw toggle. Questions, permissions and interruption remain native; the panel never answers or approves anything and `SavedReplyController` never sends terminal input.

## Alternatives

The earlier private-file live companion offered richer event and provenance coverage, but its write lifetime, cleanup and admission qualification became the critical path. It was replaced and its code removed in PR #295 (issue #292). Streaming and executed-tool coverage were given up to concentrate on copying. Its record: [capture-channel-contract.md](capture-channel-contract.md), [previous design at c6c07c9](https://github.com/glitchwerks/vscode-claude-workspaces/blob/c6c07c9d59d954290b36f371e78f5ab12a2284de/docs/designs/215/implementation/design_draft.md).

## Verification

The acceptance authority is the [installed verification procedure](../../../manual-verification/215-companion.md). None of its cases has been run (#291).
