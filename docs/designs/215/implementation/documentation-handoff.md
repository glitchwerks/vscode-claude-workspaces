# Reply Capture documentation index (#215)

Reply Capture shipped in 0.13.0 through 0.13.3 ([decision](https://github.com/glitchwerks/vscode-claude-workspaces/issues/215#issuecomment-7009882768)). This file indexes the current and historical design inputs. Open work: [#289](https://github.com/glitchwerks/vscode-claude-workspaces/issues/289) keyboard and command access, [#291](https://github.com/glitchwerks/vscode-claude-workspaces/issues/291) installed qualification, [#215](https://github.com/glitchwerks/vscode-claude-workspaces/issues/215) tracker.

## Current

- [Package overview](../README.md): what shipped, deferred scope, file map.
- [Design](design_draft.md): capture path, snapshot, Copy and import behavior.
- [Technical choices](technical_choices.md): tradeoffs and unverified items.
- [Literal path contract](path-copy-contract.md): extraction and Review rules.
- [Path vectors](evidence/path-copy-cases.json): authored expectations P01-P29, not run results.
- [Installed verification procedure](../../../manual-verification/215-companion.md): every case NOT YET RUN.

## Historical (private-file capture, removed in PR #295, issue #292)

- Contracts: [capture channel](capture-channel-contract.md), [capture provenance](capture-provenance-contract.md), [companion view](companion-view-contract.md). Each carries a supersession notice.
- Evidence: [C4 native evidence](evidence/c4-native-evidence.md), `evidence/c4-adapter-cases.json`, `evidence/capture-channel-cases.json`, `evidence/companion-view-cases.json`.
- Manifest: [implementation-inputs.json](implementation-inputs.json) records the earlier 13-input overlay and phase counts. Do not restore that package. The [pinned copy at c6c07c9](https://github.com/glitchwerks/vscode-claude-workspaces/blob/c6c07c9d59d954290b36f371e78f5ab12a2284de/docs/designs/215/implementation/implementation-inputs.json) preserves it.
