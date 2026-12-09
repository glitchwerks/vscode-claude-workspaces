# Configure Workspace Panel Implementation Plan

**Goal** Replace the sequence of pickers with the approved two-column configuration dialog. The requirements and acceptance criteria are tracked in #278.

**Architecture** Keep workspace-local persistence and launch planning separate from the webview. Render the editor in the existing Claude Workspaces webview to use the same view as the Configure Workspace action. See `src/extension.ts:L551-L578`, `src/panel/sessionPanelProvider.ts:L360-L396`, and #278.

- [ ] Write and run configuration and launch regression tests. Store folder-wide inclusion as an optional list of target root IDs alongside the existing automatic default policy. Reconcile it against workspace roots and merge those targets at launch while removing self-imports and duplicates. See `src/config/workspaceConfig.ts:L3-L14`, `src/launch/launchPlanner.ts:L114-L142`, and #278.
- [ ] Add a configuration editor boundary to the setup controller. Pass saved settings into the existing session webview, validate save messages against the active workspace, and close the dialog after save or cancel. Verify cancellation, invalid input, and one-folder edits in tests. See `src/config/setupController.ts:L56-L137`, `src/panel/sessionPanelProvider.ts:L397-L426`, and #278.
- [ ] Test the searchable checklist, expanded session row, import provenance, bulk clearing, and save/cancel. Clear one folder's manual imports while retaining automatic rules. Clear all manual imports and both automatic rules across the workspace. See #278 and `docs/user-guide.md:L222-L239`.
- [ ] Update the user guide and README with the new flow and commit the screenshot they reference. Run unit tests, lint, and integration tests, then check tracked assets before opening the PR. See `package.json:L38-L48`, `README.md:L53-L56`, and #278.
