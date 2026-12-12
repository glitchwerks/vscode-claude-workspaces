# Technical choices: Reply Capture (#215)

Shipped in 0.13.0 through 0.13.3. [Maintainer decision](https://github.com/glitchwerks/vscode-claude-workspaces/issues/215#issuecomment-7009882768). Source paths were verified on disk when this was written.

| Choice | Rationale and source |
|---|---|
| Keep the subscription-backed native CLI | Required by #215; no separate API key or client. |
| Final assistant message only | Targets command/path copying with the full reply as context. Streaming and tool chatter stay in Raw. |
| Stop hook plus loopback HTTP | Reuses the existing attention hook (`media/attention/report-activity.ps1`) and a per-launch-token server (`src/companion/stopReplyCapture.ts`). The hook field `last_assistant_message` exists from Claude Code 2.1.47 ([Stop input](https://code.claude.com/docs/en/hooks#stop), fetched 2026-11-19). |
| Windows only | The hook reporter is PowerShell and `src/attention/attentionChannel.ts` disables non-win32 and remote windows. A non-Windows transport is not designed. |
| Version gate | `supportsStopReplyVersion` in `src/companion/stopReplyPreparation.ts` requires a stable `x.y.z` of at least 2.1.47. Pre-release or unobservable versions are not injected. |
| Owned `--settings` launches only | Injection requires `args[0] == "--settings"` equal to the extension's own settings path, so user-global hooks are not touched. |
| Bounded in-memory snapshots | No reply spool. One reply per launch, at most 16 bindings, 128 KiB source, 896 KiB request, 32 KiB Review value (`stopReplyCapture.ts`, `savedReplyProtocol.ts`). |
| "Last captured reply" heading | A missed notification may be undetectable and receipt order does not prove chronology. |
| Source-backed Copy and editable Review | Exact command bodies and path-only values; deterministic rules in the [path contract](path-copy-contract.md). |
| Neutral command provenance | A reply is not execution evidence. Executed-tool capture is not built. |
| Raw and native ownership | Questions, permissions and Escape stay native. |
| Manual import fallback | `/copy` or a selected part of `/export`, labelled "Imported reply — unverified". Availability of `/copy` and `/export` on a given CLI build is unverified here ([cheatsheet](https://support.claude.com/en/articles/14553413-claude-code-cheatsheet), fetched 2026-11-19). |

## Unverified

- Installed behavior on real Claude Code builds, the physical clipboard, and subscription use: not yet run; tracked in [#291](https://github.com/glitchwerks/vscode-claude-workspaces/issues/291), procedure in [215-companion.md](../../../manual-verification/215-companion.md).
- Keyboard and command access: [#289](https://github.com/glitchwerks/vscode-claude-workspaces/issues/289).

## Superseded choices

The private-file live publisher, admission and acknowledgements, cross-process write reservations and SDK-worker cleanup qualification are no longer used, and their code was removed in PR #295 (issue #292). Rationale and limits remain in the [previous choices at c6c07c9](https://github.com/glitchwerks/vscode-claude-workspaces/blob/c6c07c9d59d954290b36f371e78f5ab12a2284de/docs/designs/215/implementation/technical_choices.md). Earlier passing observations do not qualify the current panel.
