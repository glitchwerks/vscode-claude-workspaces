# Claude Workspaces

Run Claude Code across the projects in your VS Code workspace. Keep sessions,
workspace context, and saved conversations together in one panel.

## Features

- **Work across projects.** Start a session in any workspace folder and choose
  which other folders Claude can access.
- **Keep sessions organized.** Switch between named sessions without juggling
  terminal windows. See each session's launch folder and imported paths.
- **Pick up where you left off.** Resume saved conversations in their original
  workspace folder.
- **Know when you're needed.** Activity indicators and native Windows
  notifications help you follow background sessions.
- **Compose before sending.** Write multiline prompts, insert file
  references and skills, and preview Markdown in the embedded prompt composer.

## Install

Requires **Windows x64**, **VS Code 1.128.0 or later**, and **Claude Code** on
your `PATH` (or set `claudeWorkspaces.claudeExecutable`).

Install from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=cbeaulieu-gt.vscode-claude-workspaces), or use:

```bash
code --install-extension cbeaulieu-gt.vscode-claude-workspaces
```

For the **0.13.x testing prerelease**:

```bash
code --install-extension cbeaulieu-gt.vscode-claude-workspaces --pre-release
```

Stable **0.14.0** is published from the validated 0.13.4 prerelease; see the
[GitHub Release](https://github.com/glitchwerks/vscode-claude-workspaces/releases/tag/v0.14.0).
The previous stable 0.12.0 [publication receipt](https://github.com/glitchwerks/vscode-claude-workspaces/issues/217#issuecomment-6673727185) is retained.
The **0.13.x** testing prereleases include the copying companion (#215). See
[GitHub Releases](https://github.com/glitchwerks/vscode-claude-workspaces/releases)
for the published builds. The composer screenshots were captured on
0.11.2 and illustrate features available in published stable 0.14.0.
Physical keyboard/layout, activity/notification and original typing/rendering
acceptance remain open under [release planning #215](https://github.com/glitchwerks/vscode-claude-workspaces/issues/215).
After changing versions, run **Developer: Reload Window**.

Open a saved **`.code-workspace`** file, run **Claude Workspaces: Show Claude
Workspaces** from the Command Palette, and choose **New Session**. Single-folder
windows and untitled workspaces are not supported.

## Feature tour

### Give each session the right context

Choose a default folder and directed imports so Claude can work across your
frontend, backend, and documentation.

Open **Configure Workspace…** in the Claude Workspaces panel to edit saved
imports and choose folders to include automatically in every other folder.

![Configure Workspace dialog with automatic and per-session folder imports](https://raw.githubusercontent.com/glitchwerks/vscode-claude-workspaces/e0c2e4e11ca5e0758568b15bd058228467621289/media/screenshots/configure-workspace-dialog.png)

### Switch sessions and resume conversations

Switch between live sessions from the tab strip or **Sessions** picker. Open
**Actions → Resume Session…** to search saved conversations by name or launch
folder. Use the row’s **Forget Session** action to delete its local Claude
transcript after confirmation. **Configure** opens workspace settings from the
top bar.

![Earlier stable layout showing named live sessions and saved conversations](https://raw.githubusercontent.com/glitchwerks/vscode-claude-workspaces/ef5fd48f4b676881a8730afbf8e583e70565ca11/media/screenshots/session-tabs.png)

*The screenshot shows the sidebar in the earlier stable layout.*

### Work with Claude in one panel

Use Claude Code in the embedded terminal in either a bottom or side dock.
**Prompt editor** and **Reply capture** open the same resizable pane below the
raw terminal.

![Claude Code running in the embedded terminal with workspace context visible](https://raw.githubusercontent.com/glitchwerks/vscode-claude-workspaces/ef5fd48f4b676881a8730afbf8e583e70565ca11/media/screenshots/running-session.png)

### Write richer prompts

Draft multiline prompts below the terminal, insert **@ File** references, browse
**Skills / commands**, and keep separate drafts for each session.

Drafts autosave after one second without edits. Switching sessions, hiding the
editor or sending a prompt flushes pending changes.

![PRERELEASE 0.11.2: multiline prompt composer with file references and writing tools](https://raw.githubusercontent.com/glitchwerks/vscode-claude-workspaces/ef5fd48f4b676881a8730afbf8e583e70565ca11/media/screenshots/prompt-composer-prerelease.png)

*Screenshot captured on prerelease 0.11.2; this feature is available in published 0.12.0.*

### Preview before sending

Check Markdown formatting without submitting the prompt. Resize or expand the
editor when you need more writing space.

![PRERELEASE 0.11.2: Markdown preview of an unsent prompt in the embedded composer](https://raw.githubusercontent.com/glitchwerks/vscode-claude-workspaces/ef5fd48f4b676881a8730afbf8e583e70565ca11/media/screenshots/prompt-preview-prerelease.png)

*Screenshot captured on prerelease 0.11.2; Markdown preview is available in published 0.12.0.*

See the [user guide](https://github.com/glitchwerks/vscode-claude-workspaces/blob/main/docs/user-guide.md) for configuration, shortcuts, session
management, Claude CLI requirements, and troubleshooting.

## Development quickstart

Use **Windows x64**, **Node.js 24** (recommended), **npm**, and **VS Code 1.128.0+**.

```bash
git clone https://github.com/glitchwerks/vscode-claude-workspaces.git
```

Open the cloned repository in VS Code, then run:

```bash
npm ci
npm run check:types
npm run lint
npm run test:unit
```

Press **F5** to build and launch an Extension Development Host. Open a saved
multi-root workspace in that host and start a session. Manual session testing
also needs Claude Code installed.

The versioned pre-release branch **`prerelease/0.15.x`** is the registered
feature integration line (#308), initialized with development package 0.15.0.
Main retains the published 0.14.0 stable package; publishing requires separate
approval. Run `npm run test:integration` for extension-host checks.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full developer workflow and
[versioning policy](https://github.com/glitchwerks/vscode-claude-workspaces/blob/main/docs/versioning-policy.md) for packaging and releases.
README screenshots use immutable source URLs; the user guide and versioning
policy link to stable `main`. The source package configuration is preserved
for exact snapshot promotion.

### Copy from a Claude reply

In an eligible local Windows VS Code session with Claude Code 2.1.47 or later,
the copy panel can show the last assistant reply received through the existing
Stop hook.
Choose **Copy** to preserve a command’s original quoting and line breaks or to
copy just a file or folder path. **Review** lets you edit an uncertain candidate
before copying it.

Choose **Raw** to return to the same terminal for questions, permissions, and
Escape. If automatic capture is unavailable, copy one completed reply and use
**Import copied reply**. Run remains deferred.
[#215 design](https://github.com/glitchwerks/vscode-claude-workspaces/issues/215) ·
[#225 acceptance plan](https://github.com/glitchwerks/vscode-claude-workspaces/issues/225)
